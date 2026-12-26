import { placeWindow } from '../util/screen.js';

/**
 * Convert Chromium's usable display bounds and the monitor preference into separate
 * table and controller rectangles. Return null when the display is unavailable.
 */
export function autoLayout(screens, monitor) {
  const screen = monitor === 'secondary' ? screens.find(s => !s.isPrimary)
    : monitor === 'primary' ? screens.find(s => s.isPrimary)
    : /^\d+$/.test(monitor) ? screens[Number(monitor)] : null;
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
