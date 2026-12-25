import fs from 'node:fs';
import { fromRoot } from './paths.js';

const types = { html: 'text/html', css: 'text/css', js: 'text/javascript' };

/**
 * Use the dashboard mode and URL to serve an allowed asset or respond with a missing-file
 * status.
 */
export function dashboard(res, url, screen = false) {
  let file;
  if (url === '/' || url === '/index.html') file = screen ? 'screen.html' : 'index.html';
  else if (url === '/play.js' || url === '/play.css') file = url.slice(1);
  else if (screen && url === '/auto') file = 'auto.html';
  else if (screen && ['/auto.js', '/auto-guards.js', '/auto-history.js', '/auto-state.js', '/screen.js', '/recognize.js', '/profiles.js', '/profile-panel.js'].includes(url)) file = url.slice(1);
  else return res.writeHead(404).end('not found');

  const type = types[file.split('.').pop()];
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(fromRoot('ui', file)));
}
