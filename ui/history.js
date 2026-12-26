import { analytics } from './analytics.js';
import { modes } from './guards.js';
import { display } from './state.js';

export const endings = {
  suspend: 'Computer slept, locked or switched users', shortcut: 'System stop shortcut lost',
  watchdog: 'Controller stopped reporting stable observations', crash: 'Table process crashed', storage:'History write failed',
  layout: 'Layout changed', takeover: 'Manual takeover', kill: 'Emergency stop', verification: 'Verification failed',
  popup: 'Popup detected', limit: 'Limit reached', timeout: 'Timed out', offline: 'Connection lost',
  round: 'Round cleared', manual: 'Stopped manually', cancel: 'Cancel requested',
  split: 'Split handed over', navigation: 'Navigation interrupted play', closed: 'Window closed',
  stale: 'Stale frame', shuffle: 'Shuffle detected', uncertain: 'Uncertain cards',
  amount: 'Amount unverified', interrupted: 'Interrupted',
};
const node = (tag, text) => setText(document.createElement(tag), text);
const local = date => new Date(date).toLocaleString();
const time = date => new Date(date).toLocaleTimeString();
const cards = hands => Object.entries(hands).map(([seat, ranks]) =>
  seat.replace('other', 'seat ') + ' ' + ranks.map(rankLabel).join(' ')).join(' / ');

function eventLabel(event, minimum) {
  if (event.key === 'manual') return 'Manual opening · ' + display(event.units * minimum);
  if (event.hands) return cards(event.hands);
  if (event.observed != null) return 'Displayed bet ' + display(minimum * event.observed);
  const amount = event.units ? ' +' + display(minimum * event.units) : '';
  const action = event.key === 'chip' && !event.units ? 'select chip' : event.key;
  let label = (event.sent ? 'Sent ' : 'Attempted · dispatch unknown · ') + action + amount;
  if (event.timing) label += ' · ' + event.timing;
  if (event.ev) {
    const ev = Object.entries(event.ev).filter(([, v]) => Number.isFinite(v))
      .map(([k, v]) => k + ' ' + v.toFixed(3)).join(', ');
    label += ' · total ' + event.total + ' · TC ' + event.tc.toFixed(2) + ' · EV in units ' + ev;
  }
  return label;
}

function renderBet(bet, expanded, activeId, review) {
  if (bet.unreadable) return node('p', 'Unable to read ' + bet.unreadable);
  const { settings: s, opening: o, targetUnits, observedUnits, end } = bet;
  const status = end ? endings[end.reason] || end.reason : activeId === bet.id ? 'In progress' : 'Unresolved · no closing record';
  const observed = observedUnits == null ? 'unverified' : display(observedUnits * s.minimum);
  const row = document.createElement('details');
  row.dataset.id = bet.id;
  row.open = expanded.has(bet.id);
  row.append(node('summary', [local(bet.started), s.name, 'Round ' + bet.round,
    'Target ' + display(targetUnits * s.minimum), 'Seen ' + observed, status].join(' · ')));
  const amount = node('p', 'Opening target ' + targetUnits + ' × ' + display(s.minimum) + ' = ' +
    display(targetUnits * s.minimum) + ' · Last observed opening amount ' + observed);
  amount.className = 'amount';
  row.append(amount,
    node('p', [o.action || 'Manual opening', o.why, s.playAnyway ? 'Play anyway enabled' : 'Standard entry rules',
      'Suggested ' + o.suggested + 'u', 'Cap ' + s.limit + 'u'].join(' · ')),
    node('p', o.tc == null ? 'Opening count unavailable' : [o.dealt + '/' + s.decks * 52 + ' dealt', 'Hi-Lo RC ' + o.rc, 'TC ' + o.tc.toFixed(2),
      'Estimated edge ' + (o.edge * 100).toFixed(2) + '%'].join(' · ')),
    node('p', 'Estimated remaining ranks at entry · ' + RANKS.map(r =>
      rankLabel(r) + '×' + (s.decks * 4 - (o.counts[r] || 0))).join('  ')),
    node('p', [s.decks + ' decks', s.hitSoft17 ? 'Hit soft 17' : 'Stand soft 17', 'Peek ' + s.peek,
      s.doubleAfterSplit ? 'DAS' : 'No DAS', s.lateSurrender ? 'Late surrender' : 'No surrender',
      s.workflow === 'spot' ? 'Chip then spot' : 'Direct chip', 'Session cap ' + s.budget + 'u'].join(' · ')));
  if (observedUnits !== targetUnits) {
    row.append(node('p', 'The full target was never verified. Check the casino for any outstanding wager.'));
  }
  if (bet.result) row.append(node('p', 'Screen balance ' + display(bet.result.before) + ' → ' +
    display(bet.result.after) + ' · Net change ' + display(bet.result.delta)));
  const timeline = document.createElement('ol');
  for (const e of bet.events) timeline.append(node('li', time(e.at) + ' · ' + eventLabel(e, s.minimum)));
  if (end) timeline.append(node('li', time(end.at) + ' · ' + status));
  row.append(timeline, node('small', 'Session ' + bet.sessionId + ' · Bet ' + bet.id));
  if (bet.reviewed) row.append(node('p','Reviewed ' + local(bet.reviewed) + ' · outcome still unverified'));
  else if (!bet.result && end?.reason !== 'round' && activeId !== bet.id) {
    const button = node('button','I checked this interrupted wager');
    button.onclick = () => review(bet.id);
    row.append(button);
  }
  return row;
}

function sessionReport(r) {
  const row = node('details', '');
  row.append(node('summary', [local(r.started), r.settings.name, modes[r.mode], r.dealt + ' cards',
    r.decks + ' decks', endings[r.reason] || r.reason || 'Open or interrupted'].join(' · ')));
  row.append(node('p', r.mode === 'shadow' ? 'Hypothetical decisions on observed hands' :
    'Reconciled net ' + display(r.net) + ' · ' + r.clicks + ' clicks · ' + r.misreads + ' uncertain reads'));
  const index = document.createElement('input'), frame = node('p', '');
  index.type = 'range';
  index.min = index.value = 0;
  index.max = r.events.length - 1;
  index.setAttribute('aria-label', 'Replay session events');
  index.style.width = '100%';
  index.oninput = () => {
    const i = Number(index.value), event = r.events[i];
    const hands = r.events.slice(0, i + 1).findLast(e => e.hands)?.hands;
    setText(frame, [time(event.at), 'Step ' + (i + 1) + '/' + r.events.length,
      event.text, hands && cards(hands)].filter(Boolean).join(' · '));
  };
  index.oninput();
  const events = node('ol', '');
  for (const e of r.events) events.append(node('li', time(e.at) + ' · ' + e.text +
    (e.result ? ' · ' + display(e.result.delta) : '')));
  row.append(node('strong', 'Replay'), index, frame, events);
  return row;
}

export async function casinoFolders(call, onSite) {
  const folder = $('folder');
  const refreshAnalytics = analytics(call);
  let query = '';
  $('search').oninput = () => {
    query = $('search').value;
    show(0);
    reports(0);
  };
  let active, generation, revision, page = 0, request = 0;
  let reportPage = 0;
  async function maintenance(action = 'list') {
    const host = folder.value;
    if (!host) return;
    try {
      const result = await call('archive',{host,action,file:$('backups').value});
      if (folder.value !== host) return;
      if (action === 'list') {
        $('backups').replaceChildren(...result.map(f=>new Option(local(Number(f.split('.')[0])),f)));
        document.querySelector('[data-archive=restore]').disabled = !result.length;
      } else {
        setText('archiveResult',result);
        await maintenance();
        if (action === 'restore') await show();
      }
    } catch (error) { setText('archiveResult',error.message); }
  }
  $('maintenance').ontoggle = () => { if ($('maintenance').open) maintenance(); };
  for (const button of $('maintenance').querySelectorAll('button')) button.onclick = () => maintenance(button.dataset.archive);
  async function reports(page) {
    const host = folder.value;
    if (!host || !$('sessions').open) return;
    try {
      const { rows, totals: t, count, more } = await call('sessions', { host, page, search:query });
      if (folder.value !== host) return;
      reportPage = page;
      $('prevReport').disabled = !page;
      $('nextReport').disabled = !more;
      setText('reliability', [count + ' sessions', t.misreads + ' uncertain reads', t.clicks + ' clicks',
        t.errors + ' sessions with errors', t.stopped + ' interrupted or open',
        t.shoes ? 'Average observed penetration ' + (t.pen * 100 / t.shoes).toFixed(1) + '% over ' + t.shoes + ' shuffles'
          : 'No complete shuffle observations'].join(' · '));
      $('reports').replaceChildren(...rows.map(sessionReport));
    } catch (err) { setText('historyError', err.message); }
  }
  $('sessions').ontoggle = () => reports(0);
  $('prevReport').onclick = () => reports(reportPage - 1);
  $('nextReport').onclick = () => reports(reportPage + 1);
  async function show(nextPage = 0) {
    const host = folder.value, id = ++request;
    $('current').hidden = !active || host === active;
    setText('destination', !active ? 'Open a game to detect its casino.' :
      host === active ? 'Active casino · detected automatically' : 'Browsing only · bets stay with ' + active);
    $('history').hidden = $('sessions').hidden = !host;
    if ($('reports').dataset.host !== host) {
      $('reports').dataset.host = host;
      query = $('search').value = '';
      refreshAnalytics();
      $('maintenance').hidden = !host;
      $('backups').replaceChildren();
      setText('archiveResult','');
      if ($('maintenance').open) maintenance();
      $('reports').replaceChildren();
      setText('reliability', '');
      reports(0);
    }
    if (!host) return;
    try {
      const result = await call('history', { host, page: nextPage, search:query });
      if (id !== request) return;
      revision = result.revision;
      page = nextPage;
      setText('historyTitle', 'Bet history · ' + result.count + (result.count === 1 ? ' entry' : ' entries'));
      setText('tables', result.tables.length ? 'Saved setups · ' + result.tables.join(' / ') : 'No saved setups here.');
      const expanded = new Set([...$('records').querySelectorAll('details[open]')].map(el => el.dataset.id));
      $('records').replaceChildren(...result.bets.map(bet => renderBet(bet, expanded, result.activeId, async betId => {
        try {
          await call('review',{host,betId});
          if (folder.value === host) await show(page);
        } catch (err) { setText('historyError',err.message); }
      })));
      if (!result.count) $('records').append(node('p', 'No Auto bets recorded for this casino.'));
      $('newer').disabled = !page;
      $('older').disabled = !result.more;
      setText('page', 'Page ' + (page + 1));
    } catch (err) { if (id === request) setText('historyError', err.message); }
  }
  folder.onchange = () => {
    $('records').replaceChildren();
    setText('tables', '');
    setText('historyTitle', 'Bet history');
    $('history').open = true;
    show();
  };
  $('current').onclick = () => { folder.value = active; folder.onchange(); };
  $('newer').onclick = () => show(page - 1);
  $('older').onclick = () => show(page + 1);

  async function update() {
    try {
      const site = await call('site');
      if (site.shortcut) setText('shortcut', site.shortcut);
      if (site.storageError) setText('historyError', 'History write failed. Check disk space and restart Auto.');
      if (site.generation !== generation || active !== site.host) {
        const library = await call('library');
        onSite(library, active);
        active = library.host;
        generation = site.generation;
        folder.replaceChildren(...library.folders.map(host => new Option('📁 ' + host, host)));
        if (!active) folder.add(new Option('Choose a casino', ''), 0);
        folder.value = active;
        $('records').replaceChildren();
        setText('tables', '');
        setText('historyTitle', 'Bet history');
        $('library').hidden = false;
        await show();
      } else if (active && folder.value === active && site.revision !== revision) {
        await show(page);
      }
    } catch (err) { setText('historyError', err.message); }
    finally { setTimeout(update, 800); }
  }
  await update();
}
