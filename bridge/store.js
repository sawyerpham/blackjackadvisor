import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const pageSize = 10;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Open one private casino database and import the original snapshots once, without altering them. */
export class CasinoStore {
  constructor(folder) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, 'history.sqlite');
    fs.closeSync(fs.openSync(file, 'a', 0o600));
    this.db = new DatabaseSync(file);
    try {
      this.db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      if (!this.db.prepare('PRAGMA user_version').get().user_version) this.migrate(folder);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  migrate(folder) {
    this.db.exec(`CREATE TABLE profiles (name TEXT PRIMARY KEY, settings TEXT NOT NULL);
      CREATE TABLE records (kind TEXT, id TEXT, body TEXT NOT NULL, PRIMARY KEY(kind,id)) WITHOUT ROWID;
      PRAGMA user_version=1`);
    const settings = path.join(folder, 'settings.json');
    if (fs.existsSync(settings)) for (const profile of read(settings)) this.save(profile);
    for (const kind of ['bets','sessions']) {
      const dir = path.join(folder, kind);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!/^\d{13}-[0-9a-f-]{36}\.json$/.test(name)) continue;
        let record;
        try { record = read(path.join(dir, name)); }
        catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
          record = { unreadable: name };
        }
        this.write(kind, name.slice(0, -5), record);
      }
    }
  }

  save(profile) {
    this.db.prepare(`INSERT INTO profiles VALUES (?,?)
      ON CONFLICT(name) DO UPDATE SET settings=excluded.settings`).run(profile.name, JSON.stringify(profile));
  }

  profiles() {
    return this.db.prepare('SELECT settings FROM profiles ORDER BY rowid').all().map(r => JSON.parse(r.settings));
  }

  write(kind, id, record) {
    this.db.prepare('INSERT OR REPLACE INTO records VALUES (?,?,?)').run(kind, id, JSON.stringify(record));
  }

  page(kind, page, search = '') {
    const offset = page * pageSize;
    if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(offset)) throw new Error('Invalid page.');
    const term = String(search).trim().slice(0,100).toLowerCase();
    const where = ` WHERE kind=? AND (?='' OR instr(lower(body),?) OR instr(lower(replace(replace(replace(body, '","', ' '), '[', ''), ']', '')),?))`;
    const params = [kind,term,term,term];
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM records'+where).get(...params);
    const rows = this.db.prepare('SELECT body FROM records'+where+' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...params,pageSize, offset).map(row => JSON.parse(row.body));
    return { rows, count, more: count > offset + pageSize };
  }

  sessions(page,search) {
    const result = this.page('sessions', page,search);
    result.rows = result.rows.filter(row => !row.unreadable);
    result.totals = { ...this.db.prepare(`SELECT
      CAST(total(body->>'clicks') AS INTEGER) AS clicks,
      CAST(total(body->>'misreads') AS INTEGER) AS misreads,
      count(*) FILTER (WHERE body->>'failed' OR body->>'unreadable' IS NOT NULL) AS errors,
      count(*) FILTER (WHERE body->>'unreadable' IS NULL AND
        coalesce(body->>'reason','') NOT IN ('manual','shuffle','limit')) AS stopped,
      count(*) FILTER (WHERE body->>'reason'='shuffle' AND body->>'dealt'>0) AS shoes,
      total((body->>'dealt') / (52.0 * (body->>'decks'))) FILTER (WHERE body->>'reason'='shuffle') AS pen
      FROM records WHERE kind='sessions'`).get() };
    return result;
  }
}
