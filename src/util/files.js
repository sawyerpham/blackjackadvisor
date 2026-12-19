import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export function expandFiles(patterns) {
  const out = [];
  for (const pattern of patterns) {
    if (!pattern.includes('*')) {
      const gz = `${pattern}.gz`;
      out.push(!fs.existsSync(pattern) && fs.existsSync(gz) ? gz : pattern);
      continue;
    }
    const dir = path.dirname(pattern);
    const base = path.basename(pattern);
    const rx = new RegExp(
      '^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '(?:\\.gz)?$'
    );
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch {}
    for (const f of entries) if (rx.test(f)) out.push(path.join(dir, f));
  }
  return [...new Set(out)].sort();
}

export function existingFiles(patterns) {
  return expandFiles(patterns).filter((f) => {
    try { return fs.statSync(f).isFile(); } catch { return false; }
  });
}

/**
 * Open a capture path and return a decoded stream for replay or analysis, including gzip
 * files.
 */
export function readStream(file) {
  const raw = fs.createReadStream(file);
  return file.endsWith('.gz') ? raw.pipe(zlib.createGunzip()) : raw;
}
