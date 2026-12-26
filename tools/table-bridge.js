import { chromium } from 'playwright';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { fromRoot } from '../src/util/paths.js';
import { autoLayout } from '../src/screen/auto-workspace.js';
import { placeWindow } from '../src/util/screen.js';
import { tableTransport } from '../src/screen/auto-browser.js';
import config from '../src/config.js';

const practice = process.argv.includes('--self-test');
const browser = await chromium.launch({
  headless: practice,
  executablePath: process.env.BJ_CHROMIUM || undefined,
});
let shortcut, transport, shortcutStatus;
try {
  const table = await browser.newPage({ viewport: null });
  let bounds;
  if (!practice && config.windowMonitor !== 'off') {
    const cdp = await table.context().newCDPSession(table);
    try {
      const { screenInfos } = await cdp.send('Emulation.getScreenInfos');
      const layout = autoLayout(screenInfos, config.windowMonitor);
      if (layout && await placeWindow(table.context(), table, layout.table)) bounds = layout.controller;
    } catch { console.error('Arrange the table before calibration.'); }
    finally { await cdp.detach(); }
  }
  if (practice) {
    await table.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<h1>Local practice</h1>' }));
    await table.goto('https://practice.invalid/');
  } else {
    await table.setContent('<title>Blackjack · Table</title><body style="background:#101820;color:#edf4f5;font:18px system-ui;padding:8vw"><h1>Table window</h1><p>Open the game using this address bar. Keep the table visible.</p><p>Set up the hand regions and controls in Blackjack Advisor. Auto starts off.</p>');
  }
  transport = await tableTransport(table, process.argv[2] || fromRoot('data'));
  if (process.platform === 'darwin' && !practice) {
    shortcutStatus = 'Checking system stop shortcut…';
    shortcut = process.env.BJ_STOP ? spawn(process.env.BJ_STOP) : spawn('swift', [fromRoot('tools', 'auto-stop.swift')]);
    const unavailable = () => { shortcutStatus = 'System shortcut unavailable. Use Stop or Esc in either window.'; };
    shortcut.on('error', unavailable);
    shortcut.on('exit', unavailable);
    createInterface({ input: shortcut.stdout }).on('line', text => {
      if (text === 'READY') shortcutStatus = 'System stop · Control + Option + Command + X';
      if (text === 'STOP') transport.kill();
    });
  }
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    try {
      const cmd = JSON.parse(line);
      if (cmd.op === 'score' || (practice && ['arm','click'].includes(cmd.op))) throw new Error('Action unavailable.');
      const result = cmd.op === 'layout' ? bounds : await transport.dispatch(cmd);
      if (cmd.op === 'site') result.shortcut = shortcutStatus;
      process.stdout.write(JSON.stringify({ result: result ?? null }) + '\n');
    } catch (err) { process.stdout.write(JSON.stringify({ error: err.message }) + '\n'); }
  }
} finally {
  transport?.kill();
  shortcut?.stdin.end();
  await browser.close();
}
