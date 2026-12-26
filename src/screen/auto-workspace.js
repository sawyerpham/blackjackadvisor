import { placeWindow } from '../util/screen.js';

export function selectDisplay(screens, monitor) {
  return monitor === 'secondary' ? screens.find(s => !s.isPrimary)
    : monitor === 'primary' ? screens.find(s => s.isPrimary)
    : /^\d+$/.test(monitor) ? screens[Number(monitor)] : null;
}

/** Match Chromium's work area to a physical monitor and scale only offsets within that monitor. */
export function physicalController(screen, rect, monitors) {
  const { availWidth, availHeight, devicePixelRatio: scale } = screen;
  const candidates = monitors.filter(m => m.primary === screen.isPrimary &&
    Math.abs(m.scale - scale) < 0.01 && Math.abs(m.width - availWidth * scale) <= 3 &&
    Math.abs(m.height - availHeight * scale) <= 3);
  if (!candidates.length) return null;
  const distance = m => Math.hypot(m.x - screen.left, m.y - screen.top);
  const target = candidates.sort((a, b) => distance(a) - distance(b))[0];
  if (candidates.length > 1 && distance(target) === distance(candidates[1])) return null;
  const dx = Math.round((rect.left - screen.availLeft) * scale);
  const dy = Math.round((rect.top - screen.availTop) * scale);
  return { left: target.left + dx, top: target.top + dy, width: target.width - dx, height: target.height - dy };
}

/** Split a usable display into table and controller windows before calibration. */
export function autoLayout(screens, monitor) {
  const screen = selectDisplay(screens, monitor);
  if (!screen) return null;
  const { availLeft: left, availTop: top, availWidth: width, availHeight: height } = screen;
  if (![left, top, width, height].every(Number.isInteger) || width < 640 || height < 480) return null;
  if (height > width || width < 1200) {
    if (height < 800) return null;
    const split = Math.floor(height * 0.6);
    return {
      table: { left, top, width, height: split },
      controller: { left, top: top + split, width, height: height - split },
    };
  }
  const controls = Math.max(480, Math.round(width / 3));
  return {
    table: { left, top, width: width - controls, height },
    controller: { left: left + width - controls, top, width: controls, height },
  };
}

/**
 * Tile the two temporary Auto windows once before calibration and report success.
 * Unsupported browsers and missing displays leave placement to the user.
 */
export async function arrangeAutoWindows(table, controller, monitor) {
  if (monitor === 'off') return false;
  let cdp;
  try {
    cdp = await controller.context().newCDPSession(controller);
    const { screenInfos } = await cdp.send('Emulation.getScreenInfos');
    const layout = autoLayout(screenInfos, monitor);
    if (!layout) return false;
    const placed = await Promise.all([
      placeWindow(table.context(), table, layout.table),
      placeWindow(controller.context(), controller, layout.controller),
    ]);
    return placed.every(Boolean);
  } catch {
    return false;
  } finally {
    await cdp?.detach().catch(() => {});
  }
}
