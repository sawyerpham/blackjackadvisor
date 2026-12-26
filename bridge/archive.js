import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

function integrity(db) {
  const results = db.prepare('PRAGMA integrity_check').all();
  if (results.length !== 1 || results[0].integrity_check !== 'ok') throw new Error('Database integrity check failed.');
  for (const [table, field] of [['profiles','settings'],['records','body']]) {
    if (db.prepare('SELECT 1 FROM ' + table + ' WHERE NOT json_valid(' + field + ') LIMIT 1').get()) {
      throw new Error('Invalid stored record in ' + table);
    }
  }
}

/** Snapshot a casino or merge missing records from a verified local backup without replacing newer records. */
export async function archive(history, host, operation, file) {
  const folder = history.folder(host);
  const dir = path.join(folder,'backups');
  const files = () => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f=>/^\d{13}\.sqlite$/.test(f)).sort().reverse() : [];
  if (operation === 'list') return files();
  if (history.session) throw new Error('Stop the session before database maintenance.');
  const db = history.store(host).db;
  integrity(db);
  if (operation === 'check') return 'Database and record integrity verified.';
  if (operation === 'backup') {
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const at = Date.now();
    const dest = path.join(dir,at+'.sqlite');
    const temp = dest+'.tmp';
    try {
      await backup(db,temp);
      fs.chmodSync(temp,0o600);
      const saved = new DatabaseSync(temp,{readOnly:true});
      try { integrity(saved); } finally { saved.close(); }
      fs.renameSync(temp,dest);
      return 'Saved ' + dest;
    } finally { fs.rmSync(temp,{force:true}); }
  }
  if (operation !== 'restore' || !files().includes(file)) throw new Error('Choose an existing backup.');
  const source = path.join(dir,file);
  if (!fs.lstatSync(source).isFile()) throw new Error('Invalid backup.');
  const saved = new DatabaseSync(source,{readOnly:true});
  try {
    integrity(saved);
    let added = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      const profile = db.prepare('INSERT OR IGNORE INTO profiles(name,settings) VALUES(?,?)');
      const record = db.prepare('INSERT OR IGNORE INTO records(kind,id,body) VALUES(?,?,?)');
      for (const row of saved.prepare('SELECT name,settings FROM profiles').iterate()) {
        added += profile.run(row.name,row.settings).changes;
      }
      for (const row of saved.prepare('SELECT kind,id,body FROM records').iterate()) {
        const parsed = JSON.parse(row.body);
        if (parsed.host && parsed.host !== host) throw new Error('Backup belongs to a different casino.');
        added += record.run(row.kind,row.id,row.body).changes;
      }
      integrity(db);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    history.revision++;
    return 'Restored ' + added + ' missing entries. Existing records retained. Reload to refresh setups.';
  } finally { saved.close(); }
}

export function crash(directory, component) {
  if (!['controller','bridge','table'].includes(component)) return;
  try {
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    fs.appendFileSync(path.join(directory,'incidents.log'), new Date().toISOString() + ' ' + component + ' failure\n',{mode:0o600});
  } catch {}
}
