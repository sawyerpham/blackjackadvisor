export const timingNames = {
  unknown: 'Timing unknown', sequential: 'Seat order', early: 'Early choice', speed: 'Speed',
};

export function suggestProfile(profiles, sourceLabel = '') {
  const label = sourceLabel.toLowerCase();
  const matches = profiles.filter(p => p.match && label.includes(p.match.toLowerCase()));
  return matches.length === 1 ? matches[0] : null;
}

export function decisionStatus(timing, { opening, controls, seat, queued }) {
  if (queued) return seat ? 'Marked queued · seat highlight detected · verify execution'
    : 'Marked queued by you · execution unconfirmed';
  if (seat) return 'Your turn indicator matches · verify at the table';
  if (controls === false) return 'Decision buttons not detected · preview only';
  if (timing === 'speed') return controls
    ? 'Speed · decision buttons detected · no fixed seat order'
    : 'Speed · check for a simultaneous decision';
  if (timing === 'early' && opening) return controls
    ? 'Early choice possible · seat turn unconfirmed'
    : 'Opening hand · check for an early choice';
  if (timing === 'sequential' || timing === 'early') return 'Preview · wait for your seat indicator';
  return controls ? 'Decision buttons detected · turn unconfirmed' : 'Preview · check turn at the table';
}

export function validShoe(cards, decks) {
  return Number.isInteger(cards) && cards > 0 && cards <= decks * 52;
}

/** Return penetration statistics for recorded batches using each shoe's original deck count. */
export function shoeStats(batches) {
  let count = 0, total = 0, min = Infinity, max = 0;
  for (const { cards, decks } of batches) {
    for (const n of cards) {
      const pen = n / (52 * decks);
      total += pen;
      count++;
      min = Math.min(min, pen);
      max = Math.max(max, pen);
    }
  }
  return count ? { count, average: total / count, min, max } : { count: 0 };
}

export function summaryBatch(summary, decks) {
  if (!Array.isArray(summary?.shoes)) throw new Error('Choose a capture .summary.json file.');
  if (summary.socketDrops > 0) throw new Error('Disconnected capture. Use a clean recording.');
  if (summary.decks != null && summary.decks !== decks) throw new Error('The capture uses a different deck count.');
  const complete = summary.shoes.filter(s => s?.startedClean === true && s.endedClean === true);
  if (!complete.length) throw new Error('No complete shoes in this file.');
  const cards = complete.map(s => s.cards);
  if (!cards.every(n => validShoe(n, decks))) throw new Error('Invalid shoe size. Check the profile’s deck count.');
  return { cards, decks, skipped: summary.shoes.length - complete.length };
}

export function validProfile(p) {
  const settings = p?.settings;
  return typeof p?.id === 'string' && typeof p.casino === 'string' && typeof p.table === 'string' &&
    typeof p.match === 'string' && settings && Object.hasOwn(timingNames, settings.timing) &&
    Number.isInteger(settings.decks) && settings.decks >= 1 && settings.decks <= 8 &&
    ['ace', 'both', 'none'].includes(settings.peek) &&
    ['hitSoft17', 'doubleAfterSplit', 'lateSurrender', 'light'].every(k => typeof settings[k] === 'boolean') &&
    Array.isArray(p.batches) && p.batches.every(b => b?.decks === settings.decks &&
      Array.isArray(b.cards) && b.cards.every(n => validShoe(n, b.decks)));
}
