import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function interval(period, date) {
  if (!period || period === 'all') return [-Infinity,Infinity];
  const start = new Date(date + 'T00:00:00');
  if (!Number.isFinite(+start)) throw new Error('Choose a valid date.');
  if (period === 'week') start.setDate(start.getDate() - (start.getDay()+6)%7);
  if (period === 'month') start.setDate(1);
  const end = new Date(start);
  if (period === 'month') end.setMonth(start.getMonth()+1);
  else end.setDate(start.getDate() + (period === 'week' ? 7 : 1));
  return [+start,+end];
}

function rules(s) {
  return [s.decks + ' decks',s.hitSoft17 ? 'H17' : 'S17',s.peek || 'unknown peek',s.payout || '3:2',
    'double ' + (s.doubleRule || 'any'),s.doubleAfterSplit ? 'DAS' : 'no DAS',s.lateSurrender ? 'surrender' : 'no surrender',
    (s.maxSplits ?? 1)+' splits',s.resplitAces ? 'resplit aces' : '',s.drawAces ? 'hit split aces' : ''].filter(Boolean).join(' · ');
}

function csvCell(value) {
  let text = String(value ?? '');
  if (typeof value === 'string' && /^\s*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"','""') + '"';
}

function csv(rows) {
  const lines = [['kind','started','table','mode','round','currency','target_cents','observed_cents','net_cents','status','cards','rules']];
  for (const {kind,record:r} of rows) {
    const s = r.settings;
    lines.push([kind,r.started,s.name,s.mode,r.round,s.currency,
      r.targetUnits != null ? r.targetUnits*s.minimum : null, r.observedUnits != null ? r.observedUnits*s.minimum : null,
      r.result?.delta ?? (r.mode !== 'shadow' ? r.net : null),r.end?.reason || r.reason || 'unresolved',
      r.hands ? JSON.stringify(r.hands) : r.dealt,rules(s)]);
  }
  return lines.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}

/** Aggregate one casino's dated observations, retaining sample sizes and keeping each currency separate. */
export function report(history, host, {table,period,date,format} = {}) {
  const [start,end] = interval(period,date);
  const store = history.store(host);
  const tables = new Set(store.profiles().map(s=>s.name));
  const values = [], changes = [], previous = new Map(), money = new Map(), quality = new Map(), exported = [];
  let sessions = 0, shadow = 0, hypothetical = 0, rounds = 0, duration = 0, bets = 0, unresolved = 0, missing = 0;
  for (const {kind,body} of store.db.prepare("SELECT kind,body FROM records WHERE kind IN ('sessions','bets') ORDER BY id").iterate()) {
    const r = JSON.parse(body), s = r.settings, time = Date.parse(r.started);
    if (!s?.name || !Number.isFinite(time)) { missing++; continue; }
    tables.add(s.name);
    if (table && table !== s.name) continue;
    const selected = time >= start && time < end;
    if (kind === 'sessions') {
      const label = rules(s);
      if (selected && previous.get(s.name) !== label) changes.push({at:r.started,name:s.name,label});
      previous.set(s.name,label);
    }
    if (!selected) continue;
    if (format) exported.push({kind,record:r});
    if (kind === 'bets') {
      bets++;
      if (Number.isSafeInteger(r.result?.delta)) {
        const currency = String(s.currency || '').toUpperCase() || 'Unspecified';
        const total = money.get(currency) || {currency,net:0,n:0};
        total.net += r.result.delta;
        total.n++;
        money.set(currency,total);
      } else unresolved++;
      continue;
    }
    sessions++;
    if (r.mode === 'shadow') shadow++;
    if (r.reason === 'shuffle' && r.dealt > 0 && r.dealt <= r.decks*52) values.push(r.dealt / (r.decks*52));
    for (const e of r.events || []) {
      if (e.hypothetical) hypothetical++;
      if (e.roundMs > 0) { rounds++; duration += e.roundMs; }
    }
    for (const [seat,{reads,missed}] of Object.entries(r.quality || {})) {
      const item = quality.get(seat) || {seat,reads:0,missed:0};
      item.reads += reads;
      item.missed += missed;
      quality.set(seat,item);
    }
  }
  if (format) {
    if (!['json','csv'].includes(format)) throw new Error('Invalid export format.');
    const folder = path.join(history.folder(host),'exports');
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const file = path.join(folder, 'report-'+randomUUID()+'.'+format);
    fs.writeFileSync(file,format === 'csv' ? csv(exported) : JSON.stringify(exported,null,2),{mode:0o600,flag:'wx'});
    return file;
  }
  values.sort((a,b)=>a-b);
  const n = values.length;
  const bins = Array(10).fill(0);
  for (const v of values) bins[Math.min(9,Math.floor(v*10))]++;
  return { tables:[...tables].sort(),sessions,complete:n,incomplete:sessions-n,missing,bins,
    mean:n ? values.reduce((a,b)=>a+b,0)/n : null,
    median:n ? (values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2 : null,
    rounds,seconds:rounds ? duration/rounds/1000 : null,hour:rounds ? rounds*3600000/duration : null,
    bets,unresolved,money:[...money.values()],quality:[...quality.values()],changes,shadow,hypothetical };
}
