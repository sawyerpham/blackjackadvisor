#!/usr/bin/env node
import http from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { screenRequest } from '../src/screen/route.js';
import { connectTable } from '../src/screen/auto-browser.js';
import { shutdownPlay } from '../src/engine/play.js';

const server = http.createServer((req, res) => screenRequest(req, res, req.url.split('?')[0]));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/auto`;
let browser;
try {
  browser = await chromium.launch({ headless: false });
  const table = await browser.newPage({ viewport: null });
  const controller = await browser.newPage({ viewport: null });
  await table.setContent('<title>Table window</title><h1>Table window</h1><p>Open your table in this tab using the address bar. Then capture it in the advisor window.</p>');
  await connectTable(controller, table, url);
  await controller.goto(url);
  console.log('Auto is OFF. Use the separate table window for the game. Close the controller to exit.');
  await Promise.race([once(controller, 'close'), once(browser, 'disconnected')]);
} finally {
  await browser?.close();
  server.close();
  shutdownPlay();
}
