import { execFileSync } from 'node:child_process';

const QUERY = [
  "Add-Type -Name W -Namespace D -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);'",
  '[D.W]::SetProcessDpiAwarenessContext([IntPtr]::new(-4)) | Out-Null',
  'Add-Type -AssemblyName System.Windows.Forms',
  '[System.Windows.Forms.Screen]::AllScreens | ForEach-Object { ' +
    '"{0},{1},{2},{3},{4}" -f $_.Bounds.X,$_.Bounds.Y,$_.Bounds.Width,$_.Bounds.Height,$_.Primary }',
].join('; ');

let cached;

/**
 * Return cached Windows display bounds in physical pixels for initial placement, or an empty
 * list if unavailable.
 */
export function monitors() {
  if (cached) return cached;
  if (process.platform !== 'win32') return (cached = []);
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', QUERY],
      { encoding: 'utf8', timeout: 8000, windowsHide: true }
    );
    cached = out.trim().split(/\r?\n/).filter(Boolean).map((line) => {
      const [x, y, width, height, primary] = line.split(',');
      return { x: +x, y: +y, width: +width, height: +height, primary: primary === 'True' };
    });
  } catch {
    cached = [];
  }
  return cached;
}

/** Resolve a monitor preference to a window placement target, or null to leave placement alone. */
export function pickMonitor(which) {
  if (which === 'off' || which == null) return null;
  const all = monitors();
  if (!all.length) return null;
  if (Number.isInteger(which)) return all[which] ?? null;
  if (which === 'primary') return all.find((m) => m.primary) ?? all[0];
  return all.find((m) => !m.primary) ?? all[0];
}

/** Split a display rectangle into left and right browser bounds for the table and dashboard. */
export function halves({ left, top, width, height }) {
  const half = Math.floor(width / 2);
  return {
    left: { left, top, width: half, height },
    right: { left: left + half, top, width: width - half, height },
  };
}

/**
 * Return initial paired window bounds for a monitor preference, or null without a matching
 * display.
 */
export function sideBySide(which) {
  const m = pickMonitor(which);
  if (!m) return null;
  return { monitor: m, ...halves({ left: m.x, top: m.y, width: m.width, height: m.height }) };
}

/**
 * Apply bounds to a browser page through its context and report whether window placement
 * succeeded.
 */
export async function placeWindow(context, page, bounds) {
  if (!context || !page || !bounds) return false;
  let cdp;
  try {
    cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds });
    return true;
  } catch {
    return false;
  } finally {
    await cdp?.detach().catch(() => {});
  }
}

/**
 * Read the current page's usable display bounds in browser coordinates for scale-aware
 * placement.
 */
export async function screenOfPage(page) {
  try {
    const r = await page.evaluate(() => ({
      left: window.screen.availLeft ?? 0,
      top: window.screen.availTop ?? 0,
      width: window.screen.availWidth,
      height: window.screen.availHeight,
    }));
    return r && r.width > 0 && r.height > 0 ? r : null;
  } catch {
    return null;
  }
}

/**
 * Position the table page on the selected display and return corrected bounds for the
 * dashboard.
 */
export async function placeSideBySide(context, page, which) {
  const guess = sideBySide(which);
  if (!guess) return null;

  await placeWindow(context, page, guess.left);

  const real = await screenOfPage(page);
  const place = real ? { monitor: guess.monitor, ...halves(real) } : guess;
  await placeWindow(context, page, place.left);
  return place;
}
