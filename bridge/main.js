import { practicePage } from './practice.js';
import { crash } from './archive.js';
import { chromium } from 'playwright';
import { createInterface } from 'node:readline';
import { stopShortcut } from './stop-shortcut.js';
import { fromRoot } from './paths.js';
import { autoLayout, physicalController, placeWindow, selectDisplay } from './workspace.js';
import { tableTransport } from './transport.js';

const directory = process.argv[2] || fromRoot('data');
process.on('uncaughtExceptionMonitor', () => crash(directory,'bridge'));
const monitor = process.env.WINDOW_MONITOR || 'secondary';
const practice = process.argv.includes('--self-test');
const browser = await chromium.launch({
  headless: practice,
  args: practice ? ['--disable-gpu', '--window-size=1024,768'] : [],
  executablePath: process.env.BJ_CHROMIUM || undefined,
});
let shortcut, transport, shortcutStatus;
try {
  const table = await browser.newPage({ viewport: practice ? { width: 960, height: 640 } : null });
  let bounds, screen;
  if (!practice && monitor !== 'off') {
    const cdp = await table.context().newCDPSession(table);
    try {
      const { screenInfos } = await cdp.send('Emulation.getScreenInfos');
      screen = selectDisplay(screenInfos, monitor);
      const layout = autoLayout(screenInfos, monitor);
      if (layout && await placeWindow(table.context(), table, layout.table)) bounds = layout.controller;
    } catch { console.error('Arrange the table before calibration.'); }
    finally { await cdp.detach(); }
  }
  if (practice) {
    await table.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<h1>Local practice</h1>' }));
    await table.goto('https://practice.invalid/');
    await table.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  } else {
    await table.route('https://practice.invalid/**',route=>route.fulfill({contentType:'text/html',body:practicePage}));
    await table.setContent('<title>Blackjack · Table</title><body style="background:#101820;color:#edf4f5;font:18px system-ui;padding:8vw"><h1>Table window</h1><p>Open the game using this address bar. Keep the table visible.</p><p>Set up the hand regions and controls in Blackjack Advisor. Auto starts off.</p>');
  }
  transport = await tableTransport(table, directory, () => shortcut?.healthy() === true);
  if (!practice) shortcut = stopShortcut(transport.kill, text => { shortcutStatus = text; });
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    try {
      const cmd = JSON.parse(line);
      if (practice && ['arm','click'].includes(cmd.op)) throw new Error('Action unavailable.');
      let result;
      if (cmd.op === 'practice' && !practice) {
        if (!['about:blank','https://practice.invalid/'].includes(table.url())) throw new Error('Practice starts in a blank table window. Restart the app to use it.');
        await table.goto('https://practice.invalid/');
      } else if (cmd.op === 'layout') {
        result = bounds && cmd.monitors ? physicalController(screen, bounds, cmd.monitors) : bounds;
      } else if (practice && cmd.op === 'frame') {
        for (let attempt = 1; attempt <= 3; attempt++) {
          try { result = await transport.dispatch(cmd); break; }
          catch (err) {
            if (attempt === 3 || !err.message.includes('Unable to capture screenshot')) throw err;
            console.error('Practice compositor not ready, waiting for a frame.');
            await table.waitForTimeout(250 * attempt);
          }
        }
      } else result = await transport.dispatch(cmd);
      if (cmd.op === 'site') result.shortcut = shortcutStatus;
      if (cmd.op === 'frame') {
        const { image, ...meta } = result;
        process.stdout.write(JSON.stringify({result:{...meta,length:image.length}}) + '\n');
        process.stdout.write(image);
      } else process.stdout.write(JSON.stringify({ result: result ?? null }) + '\n');
    } catch (err) { process.stdout.write(JSON.stringify({ error: err.message }) + '\n'); }
  }
} finally {
  transport?.kill();
  shortcut?.stdin.end();
  await browser.close();
}
