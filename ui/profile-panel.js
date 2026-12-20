import { shoeStats, suggestProfile, summaryBatch, timingNames, validProfile, validShoe } from './profiles.js';

const storageKey = 'blackjack.profiles.v1';
const nameOf = p => [p.casino, p.table].filter(Boolean).join(' / ');
const percent = n => n == null ? '—' : (100 * n).toFixed(1) + '%';

export function profilePanel({ settings, layout, activate }) {
  let list = [], active, suggested, stored;
  const note = message => setText('profileNote', message);
  try {
    stored = localStorage.getItem(storageKey);
    const saved = JSON.parse(stored ?? '[]');
    if (!Array.isArray(saved) || !saved.every(validProfile)) throw new Error();
    list = saved;
  } catch {
    stored = undefined;
    note('Profiles are unavailable. Check browser storage or saved profile data.');
  }

  function refresh() {
    $('profile').replaceChildren(new Option('Unsaved table', ''));
    $('statsRows').replaceChildren();
    for (const p of list) {
      const s = p.settings, stats = shoeStats(p.batches);
      const rules = [s.hitSoft17 ? 'H17' : 'S17', s.doubleAfterSplit ? 'DAS' : 'No DAS',
        s.lateSurrender ? 'LS' : '', 'Peek ' + s.peek].filter(Boolean).join(' · ');
      const range = stats.count ? percent(stats.min) + '–' + percent(stats.max) : '—';
      $('profile').add(new Option(nameOf(p), p.id));
      const row = $('statsRows').insertRow();
      row.classList.toggle('current', p === active);
      for (const value of [nameOf(p), s.decks, rules, timingNames[s.timing], percent(stats.average), stats.count, range]) {
        row.insertCell().textContent = value;
      }
    }
    $('statsWrap').hidden = !list.length;
    $('profile').value = active?.id ?? '';
    for (const id of ['updateProfile', 'removeProfile', 'shoePanel']) $(id).hidden = !active;
    $('casino').value = active?.casino ?? '';
    $('tableName').value = active?.table ?? '';
    $('match').value = active?.match ?? '';
    $('shoeCards').value = '';
    $('suggestion').hidden = true;
    suggested = null;
    if (active) {
      const size = active.settings.decks * 52;
      const last = active.batches.at(-1);
      $('shoeCards').max = size;
      $('shoeCards').placeholder = '1–' + size;
      $('undoShoe').hidden = !last;
      setText('shoeTitle', nameOf(active) + ' · ' + size + ' cards per shoe');
      setText('lastEntry', !last ? 'No completed shoes logged.' : last.importId
        ? `Last import · ${last.cards.length} complete · ${last.skipped} partial skipped`
        : `Last shoe · ${last.cards[0]} of ${size} cards · ${percent(last.cards[0] / size)}`);
    }
    refreshBar();
  }

  function refreshBar() {
    const s = settings();
    const parts = [s.decks + 'D', s.hitSoft17 ? 'H17' : 'S17', timingNames[s.timing]];
    if (active) {
      const stats = shoeStats(active.batches);
      parts.push('Avg pen ' + percent(stats.average), stats.count + (stats.count === 1 ? ' shoe' : ' shoes'));
      const boxes = layout();
      if (Object.keys(s).some(k => active.settings[k] !== s[k]) ||
          (boxes && JSON.stringify(boxes) !== JSON.stringify(active.boxes))) parts.push('Unsaved changes');
    }
    setText('profileStats', parts.join(' · '));
  }

  function persist(next, selected, message) {
    try {
      if (stored === undefined) return note('Cannot save. Check browser storage.');
      if (localStorage.getItem(storageKey) !== stored) return note('Profiles changed in another tab. Reload to see the latest data.');
      const data = JSON.stringify(next);
      localStorage.setItem(storageKey, data);
      stored = data;
    } catch {
      return note('Save failed. Check browser storage and available space.');
    }
    list = next;
    active = selected;
    refresh();
    note(message);
    return true;
  }

  function choose(profile) {
    active = profile;
    activate(active);
    refresh();
    note('');
  }

  $('profile').onchange = () => choose(list.find(p => p.id === $('profile').value));
  $('suggestion').onclick = () => choose(suggested);
  $('manage').onclick = () => {
    $('profiles').open = true;
    $('profiles').scrollIntoView({ block: 'start' });
  };

  $('profileForm').onsubmit = e => {
    e.preventDefault();
    const previous = e.submitter === $('updateProfile') ? active : null;
    const casino = $('casino').value.trim(), table = $('tableName').value.trim();
    if (!casino) return note('Enter a casino name.');
    if (list.some(p => p !== previous && p.casino.toLowerCase() === casino.toLowerCase() &&
        p.table.toLowerCase() === table.toLowerCase())) return note('This table exists. Select it to update or choose a different table name.');
    const s = settings();
    if (previous?.batches.length && previous.settings.decks !== s.decks) {
      return note('This table has recorded shoes. Save a new profile for a different deck count.');
    }
    const p = {
      id: previous?.id ?? crypto.randomUUID(), casino, table, match: $('match').value.trim(),
      settings: s, boxes: structuredClone(layout() ?? previous?.boxes ?? null),
      batches: previous?.batches ?? [],
    };
    const next = previous ? list.map(item => item === previous ? p : item) : [...list, p];
    persist(next, p, p.boxes ? 'Profile and boxes saved.' : 'Profile saved. Update after selecting your boxes.');
  };

  $('removeProfile').onclick = () => {
    if (!active || !confirm(`Delete ${nameOf(active)} and its shoe records from this browser?`)) return;
    if (persist(list.filter(p => p !== active), null, 'Profile deleted.')) activate(null);
  };

  function replaceBatches(batches, message) {
    const updated = { ...active, batches };
    persist(list.map(p => p === active ? updated : p), updated, message);
  }

  $('shoeForm').onsubmit = e => {
    e.preventDefault();
    if (!active) return;
    const n = $('shoeCards').valueAsNumber, decks = active.settings.decks;
    if (settings().decks !== decks) return note('Restore the saved deck count before logging shoes.');
    if (!validShoe(n, decks)) return note('Check the number of cards.');
    replaceBatches([...active.batches, { cards: [n], decks }], 'Shoe recorded.');
  };
  $('undoShoe').onclick = () => {
    if (active?.batches.length && confirm('Remove the last shoe or entire last import?')) {
      replaceBatches(active.batches.slice(0, -1), 'Last entry removed.');
    }
  };
  $('importSummary').onclick = () => $('summaryFile').click();
  $('summaryFile').onchange = async e => {
    const file = e.target.files[0], target = active;
    e.target.value = '';
    if (!file || !target) return;
    try {
      if (settings().decks !== target.settings.decks) return note('Restore the saved deck count before importing.');
      if (file.size > 5_000_000) return note('Choose a capture summary under 5 MB.');
      const bytes = await file.arrayBuffer();
      const summary = JSON.parse(new TextDecoder().decode(bytes));
      const batch = summaryBatch(summary, target.settings.decks);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      batch.importId = Array.from(new Uint8Array(digest)).join('.');
      if (target !== active || settings().decks !== target.settings.decks) return;
      if (list.some(p => p.batches.some(b => b.importId === batch.importId))) return note('This summary was already imported.');
      if (confirm(`Add ${batch.cards.length} complete shoes to ${nameOf(active)} (${batch.decks} decks)? Skip ${batch.skipped} partial shoes.`)) {
        replaceBatches([...active.batches, batch], 'Summary imported locally.');
      }
    } catch (err) {
      note(err instanceof SyntaxError ? 'Invalid JSON. Choose a capture summary.' : err.message);
    }
  };

  refresh();
  return {
    refreshBar,
    get current() { return active; },
    suggest(label) {
      suggested = suggestProfile(list, label);
      $('suggestion').hidden = !suggested || suggested === active;
      if (suggested) setText('suggestion', 'Load ' + nameOf(suggested) + '?');
    },
  };
}
