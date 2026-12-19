import { chromium } from 'playwright';
import path from 'node:path';
import config from '../config.js';
import { fromRoot } from '../util/paths.js';
import { sideBySide, placeSideBySide } from '../util/screen.js';

export const DEFAULT_URL = config.tableUrl;

/** Return a socket URL with recognized session parameters masked for capture logs. */
export function redact(url) {
  return String(url).replace(/([?&](?:token|jwt|auth|sid|session)=)[^&]+/gi, '$1<redacted>');
}

const IGNORE = new RegExp(config.ignoreWs, 'i');

const ALLOW = config.allowWs ? new RegExp(config.allowWs, 'i') : null;

/**
 * Use browser options and event callbacks to return a feed connection for tracking or
 * recording.
 */
export async function attachFeed(opts = {}) {
  const mode = opts.mode || process.env.ATTACH || 'launch';
  const url = opts.url || DEFAULT_URL;
  if (!url) {
    throw new Error('No table URL. Copy local.config.example.js to ' +
                    'local.config.js and set tableUrl, or set TABLE_URL.');
  }
  const onMessage = opts.onMessage || (() => {});
  const onFrame = opts.onFrame || (() => {});
  const onSocket = opts.onSocket || (() => {});

  function handleFrame(direction, socketUrl, payload) {
    onFrame(direction, redact(socketUrl), payload);
    if (direction !== 'recv' || typeof payload !== 'string') return;
    let msg;
    try { msg = JSON.parse(payload); } catch { return; }
    const ts = Date.now();
    for (const m of Array.isArray(msg) ? msg : [msg]) onMessage(m, ts);
  }

  const attached = new WeakSet();
  function attachPage(page) {
    if (!page || attached.has(page)) return;
    attached.add(page);
    page.on('websocket', (ws) => {
      const wsUrl = ws.url();
      if (ALLOW && !ALLOW.test(wsUrl)) {
        onSocket('skipped', redact(wsUrl));
        return;
      }
      if (IGNORE.test(wsUrl)) {
        onSocket('ignored', redact(wsUrl));
        return;
      }
      onSocket('open', redact(wsUrl));
      ws.on('framereceived', (f) => handleFrame('recv', wsUrl, f.payload));
      ws.on('framesent', (f) => handleFrame('send', wsUrl, f.payload));
      ws.on('close', () => onSocket('closed', redact(wsUrl)));
    });
  }

  if (mode === 'cdp') {
    const endpoint = opts.endpoint || process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222';
    let browser;
    try {
      browser = await chromium.connectOverCDP(endpoint);
    } catch (cause) {
      const err = new Error(
        `No browser is listening on ${endpoint}.\n\n` +
        `  Start one:   npm run edge\n` +
        `  (or  .\\start-edge.cmd  — PowerShell will not run a script in the\n` +
        `   current directory without the leading  .\\ )\n\n` +
        `  npm run edge now waits for the port and fails loudly if it never\n` +
        `  opens, so if it printed "Edge is listening", the browser is fine and\n` +
        `  the mismatch is the endpoint: this process wants ${endpoint}.\n` +
        `  Set CDP_ENDPOINT if you started Edge on a different port.\n\n` +
        `  You do NOT need to close your ordinary Edge windows. The launcher\n` +
        `  uses its own --user-data-dir, which is both what makes the debugging\n` +
        `  port work at all on Edge 136+ and what lets it run alongside yours.\n\n` +
        `  Or use a dedicated browser instead, e.g.  ATTACH=launch npm start`
      );
      err.code = 'NO_CDP';
      err.cause = cause;
      throw err;
    }

    const pages = [];
    for (const ctx of browser.contexts()) {
      ctx.on('page', attachPage);
      for (const p of ctx.pages()) { attachPage(p); pages.push(p); }
    }

    if (opts.reload !== false) {
      const host = new URL(url).host;
      for (const p of pages) {
        let sameSite = false;
        try { sameSite = new URL(p.url()).host === host; } catch {}
        if (sameSite) await p.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
      }
    }

    const cdpContext = browser.contexts()[0] ?? null;
    const cdpPlace = (cdpContext && pages[0])
      ? await placeSideBySide(cdpContext, pages[0], config.windowMonitor)
      : null;

    return {
      mode,
      pageCount: pages.length,
      context: cdpContext,
      page: pages[0] ?? null,
      place: cdpPlace,
      async close() {},
    };
  }

  if (mode !== 'launch') throw new Error(`unknown ATTACH mode: ${mode} (want 'cdp' or 'launch')`);

  let place = sideBySide(config.windowMonitor);
  const profileDir = opts.profileDir || process.env.PROFILE_DIR || fromRoot('.profile');
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: opts.channel || process.env.BROWSER_CHANNEL || 'msedge',
    headless: false,
    viewport: null,
    chromiumSandbox: true,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      ...(place
        ? [`--window-position=${place.left.left},${place.left.top}`,
           `--window-size=${place.left.width},${place.left.height}`]
        : ['--start-maximized']),
      '--disable-blink-features=AutomationControlled',
    ],
  });

  context.on('page', attachPage);
  for (const p of context.pages()) attachPage(p);
  const page = context.pages()[0] || (await context.newPage());
  attachPage(page);

  if (place) place = (await placeSideBySide(context, page, config.windowMonitor)) ?? place;

  if (opts.navigate !== false) {
    await page.goto(url, { waitUntil: 'domcontentloaded' }).catch((e) => {
      onSocket('naverror', e.message);
    });
  }

  return {
    mode,
    context,
    page,
    place,
    async close() { await context.close().catch(() => {}); },
  };
}
