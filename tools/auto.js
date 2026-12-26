#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fromRoot } from '../src/util/paths.js';
import { createInterface } from 'node:readline';
import http from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { config } from '../src/config.js';
import { screenRequest } from '../src/screen/route.js';
import { connectTable } from '../src/screen/auto-browser.js';
import { autoDirectory } from '../src/screen/auto-history.js';
import { arrangeAutoWindows } from '../src/screen/auto-workspace.js';
import { shutdownPlay } from '../src/engine/play.js';

const server = http.createServer((req, res) => screenRequest(req, res, req.url.split('?')[0]));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/auto`;
let browser, shortcut;
try {
  browser = await chromium.launch({ headless: false });
  const table = await browser.newPage({ viewport: null });
  const controller = await browser.newPage({ viewport: null });
  const placed = await arrangeAutoWindows(table, controller, config.windowMonitor);
  if (!placed) console.log('Arrange the table and controller windows before capturing the table.');
  await table.setContent('<title>Table window</title><h1>Table window</h1><p>Open your table in this tab using the address bar. Then capture it in the advisor window.</p>');
  const kill = await connectTable(controller, table, url, autoDirectory(fromRoot('data')));
  if (process.platform === 'darwin') {
    shortcut = spawn('swift', [fromRoot('tools', 'auto-stop.swift')], { stdio: ['pipe', 'pipe', 'inherit'] });
    const unavailable = () => console.warn('System shortcut unavailable. Use Esc in either Auto window.');
    shortcut.on('error', unavailable);
    shortcut.on('exit', code => { if (code) unavailable(); });
    createInterface({ input: shortcut.stdout }).on('line', line => {
      if (line === 'STOP') kill();
      if (line === 'READY') console.log('Auto emergency stop ready · Control + Option + Command + X');
    });
  }
  await controller.goto(url);
  console.log('Auto is OFF. Use the separate table window for the game. Close the controller to exit.');
  await Promise.race([once(controller, 'close'), once(browser, 'disconnected')]);
} finally {
  shortcut?.stdin.end();
  await browser?.close();
  server.close();
  shutdownPlay();
}
