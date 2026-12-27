import { overlaps } from './state.js';

/** Labels casinos print on each hand decision. A label must match the whole button text. */
const names = {
  hit: ['HIT', 'HIT ME', 'DRAW', 'DRAW CARD', 'TAKE CARD'],
  stand: ['STAND', 'STAY', 'STICK'],
  double: ['DOUBLE', 'DOUBLE DOWN', 'DOUBLEDOWN', 'DOUBLE BET', '2X', 'X2'],
  split: ['SPLIT', 'SPLIT PAIR', 'SPLIT HAND', 'SPLIT CARDS'],
  surrender: ['SURRENDER', 'GIVE UP'],
};
const maxAnswers = 6;

/** Reduce printed text to its words, ignoring punctuation and a wager amount beside the label. */
function plain(text) {
  return text.toUpperCase().replaceAll('×', 'X').split(/[^A-Z0-9$€£.,]+/)
    .filter(part => !/^[$€£]?\d[\d.,]*$/.test(part))
    .map(part => part.replace(/[^A-Z0-9]/g, '')).filter(Boolean).join(' ');
}

/** Name the decision a label offers. A sentence that merely contains the word names nothing. */
export function decisionFor(text) {
  const label = plain(text);
  return Object.keys(names).find(key => names[key].includes(label));
}

/** Divide words that are nothing but several button names, such as STAND DOUBLE, into one group per name. */
function separate(words) {
  if (words.length < 2 || decisionFor(words.map(w => w.text).join(' '))) return [words];
  const groups = [];
  for (let at = 0; at < words.length;) {
    let end = Math.min(words.length, at + 3);
    while (end > at && !decisionFor(words.slice(at, end).map(w => w.text).join(' '))) end--;
    if (end === at) return [words];
    groups.push(words.slice(at, end));
    at = end;
  }
  return groups;
}

/**
 * Join words into labels, separating neighboring buttons that the reader placed on one line. The reader
 * often doubts short names it reads correctly, so only its lowest grade is dropped. Names must still match exactly.
 */
export function phrases(lines) {
  const found = [];
  for (const { confidence, words } of lines) {
    if (confidence < 0.3) continue;
    const groups = [];
    let last;
    for (const word of words) {
      const near = last && word.x >= last.x && word.x - last.x - last.w < 0.9 * Math.max(word.h, last.h);
      if (near) groups.at(-1).push(word);
      else groups.push([word]);
      last = word;
    }
    found.push(...groups.flatMap(separate));
  }
  return found.map(words => {
    const x = Math.max(0, Math.floor(Math.min(...words.map(w => w.x)))), y = Math.max(0, Math.floor(Math.min(...words.map(w => w.y))));
    return { text: words.map(w => w.text).join(' '), box: { x, y,
      w: Math.ceil(Math.max(...words.map(w => w.x + w.w))) - x, h: Math.ceil(Math.max(...words.map(w => w.y + w.h))) - y } };
  });
}

/** Measure the text and background colors, which change when a casino dims a disabled button. */
export function colors({ data }) {
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const id = (data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | data[i + 2] >> 4;
    const bin = bins.get(id) ?? [0, 0, 0, 0];
    for (let c = 0; c < 3; c++) bin[c] += data[i + c];
    bin[3]++;
    bins.set(id, bin);
  }
  let top = [0, 0, 0, 0];
  for (const bin of bins.values()) if (bin[3] > top[3]) top = bin;
  const paper = [0, 1, 2].map(c => Math.round(top[c] / Math.max(1, top[3])));
  const far = [];
  for (let i = 0; i < data.length; i += 4) {
    far.push([Math.max(...paper.map((p, c) => Math.abs(data[i + c] - p))), i]);
  }
  far.sort((a, b) => b[0] - a[0]);
  const strongest = far.slice(0, Math.max(1, Math.floor(far.length * 0.08)));
  const ink = [0, 1, 2].map(c => Math.round(strongest.reduce((n, [, i]) => n + data[i + c], 0) / strongest.length));
  return { ink, paper };
}

const alike = (a, b, tolerance) => ['ink', 'paper'].every(part =>
  a[part].every((n, i) => Math.abs(n - b[part][i]) <= tolerance));
const still = (a, b) => Math.abs(a.x + a.w / 2 - b.x - b.w / 2) <= b.h / 2 &&
  Math.abs(a.y + a.h / 2 - b.y - b.h / 2) <= b.h / 2;

/**
 * Locate play buttons by their printed names. A button counts only while its name, colors and
 * approximate place agree with one the user confirmed.
 */
export class ButtonFinder {
  constructor(keys) {
    this.keys = keys;
    this.answers = {};
    this.available = true;
    this.reset();
  }

  /** Drop readings from an earlier view while keeping the user's answers. */
  reset() {
    this.restart();
    this.last = {};
  }

  /** Require two fresh readings of every button after the table changes. */
  restart() {
    this.previous = {};
    this.steady = {};
  }

  load(answers) {
    this.answers = Object.fromEntries(Object.entries(answers ?? {}).filter(([key]) => this.keys.includes(key)));
  }

  /**
   * Return confirmed buttons and the unfamiliar ones worth asking about. Both must hold still
   * between two readings unless the view is frozen.
   */
  scan(lines, view, crop, { keys = this.keys, avoid = [], frozen = false } = {}) {
    const candidates = {}, found = {}, questions = [];
    for (const { text, box } of phrases(lines)) {
      const key = decisionFor(text);
      if (!keys.includes(key) || box.w < 8 || box.h < 8 || box.x + box.w > view.width || box.y + box.h > view.height ||
          avoid.some(b => overlaps(b, box))) continue;
      const look = colors(crop(box));
      const x = (box.x + box.w / 2) / view.width, y = (box.y + box.h / 2) / view.height;
      const answer = this.answers[key]?.find(a => Math.abs(a.x - x) <= 0.2 && Math.abs(a.y - y) <= 0.08 && alike(a, look, 30));
      (candidates[key] ??= []).push({ key, text, box, look, x, y, ready: answer?.ready });
    }
    const steady = {}, previous = {};
    for (const [key, list] of Object.entries(candidates)) {
      const ready = list.filter(c => c.ready);
      if (ready.length === 1) {
        const [{ box }] = ready, before = this.previous[key];
        previous[key] = box;
        if (frozen || before && still(before, box)) {
          found[key] = box;
          this.last[key] = { box, pixels: crop(box).data };
        }
      }
      if (ready.length) continue;
      const unknown = list.find(c => c.ready === undefined);
      if (!unknown || (this.answers[key]?.length ?? 0) >= maxAnswers) continue;
      const before = this.steady[key];
      steady[key] = unknown;
      if (frozen || before && still(before.box, unknown.box) && alike(before.look, unknown.look, 12)) questions.push(unknown);
    }
    this.previous = previous;
    this.steady = steady;
    for (const key of Object.keys(found)) {
      if (Object.entries(found).some(([other, box]) => other !== key && overlaps(box, found[key]))) return { found: {}, questions: [] };
    }
    return { found, questions: questions.sort((a, b) => this.keys.indexOf(a.key) - this.keys.indexOf(b.key)) };
  }

  answer({ key, look, x, y }, ready) {
    (this.answers[key] ??= []).push({ ready, x, y, ...look });
  }
}
