#!/usr/bin/env node

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import config from '../src/config.js';
import { fromRoot } from '../src/util/paths.js';
import { sideBySide } from '../src/util/screen.js';

const URL_TO_OPEN = config.tableUrl;
if (!URL_TO_OPEN) {
  console.error('No table URL. Copy local.config.example.js to local.config.js');
  console.error('and set tableUrl, or set TABLE_URL.');
  process.exit(1);
}
const PORT = Number(process.env.CDP_PORT || 9222);
const PROFILE_DIR = process.env.EDGE_PROFILE_DIR || fromRoot('.edge-profile');

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

/**
 * Query the configured browser port within the timeout to check readiness before attaching to
 * Edge.
 */
function cdpVersion(timeoutMs = 1000) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: PORT, path: '/json/version', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try { resolve(JSON.parse(body)); } catch { resolve(null); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const existing = await cdpVersion();
  if (existing) {
    console.log(`CDP is already listening on port ${PORT} (${existing.Browser}).`);
    console.log('Nothing to do. Open the blackjack table, then run:  npm run live');
    return;
  }

  const edge = process.env.EDGE_PATH || CANDIDATES.find((p) => fs.existsSync(p));
  if (!edge) {
    console.error(
      '\nCould not find msedge.exe in either standard location.\n' +
      '  Set the path explicitly:  $env:EDGE_PATH="C:\\path\\to\\msedge.exe"; npm run edge\n' +
      '  Or use a dedicated browser instead:  ATTACH=launch npm start\n'
    );
    process.exit(1);
  }

  const firstRun = !fs.existsSync(PROFILE_DIR);
  const place = sideBySide(config.windowMonitor);

  const child = spawn(
    edge,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      ...(place
        ? [`--window-position=${place.left.left},${place.left.top}`,
           `--window-size=${place.left.width},${place.left.height}`]
        : []),
      URL_TO_OPEN,
    ],
    { detached: true, stdio: 'ignore' }
  );
  child.on('error', (e) => {
    console.error(`\nCould not start ${edge}: ${e.message}\n`);
    process.exit(1);
  });
  child.unref();

  const deadline = Date.now() + 30_000;
  let version = null;
  while (Date.now() < deadline) {
    await sleep(500);
    version = await cdpVersion();
    if (version) break;
  }

  if (!version) {
    console.error(
      `\nEdge started but nothing is listening on http://127.0.0.1:${PORT} after 30s.\n\n` +
      `  Profile dir:  ${PROFILE_DIR}\n\n` +
      '  If a browser window did open, the debugging flag was refused. Delete\n' +
      `  the profile dir above and retry, or pick another port:\n` +
      '      $env:CDP_PORT="9223"; npm run edge\n' +
      '      $env:CDP_ENDPOINT="http://127.0.0.1:9223"; npm run live\n\n' +
      '  Or skip Edge entirely:  ATTACH=launch npm start\n'
    );
    process.exit(1);
  }

  console.log(`Edge is listening for CDP on port ${PORT} (${version.Browser}).`);
  console.log(`Profile: ${PROFILE_DIR}`);
  if (firstRun) {
    console.log(
      '\nThis is a fresh profile, so it is signed out. Log into the casino in the\n' +
      'window that just opened — the login persists, and you only do this once.'
    );
  }
  console.log('\nOpen the blackjack table, then run:  npm run live   (or npm run overnight)');
}

main();
