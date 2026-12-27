import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ButtonFinder, decisionFor, phrases } from '../ui/buttons.js';
import { practicePage } from '../bridge/practice.js';
import { serve } from './native.js';

for (const [text, key] of Object.entries({ HIT: 'hit', 'Hit!': 'hit', stand: 'stand', 'Double Down': 'double', '2×': 'double',
  'DOUBLE $50.00': 'double', 'Split 25': 'split', Surrender: 'surrender' })) assert.equal(decisionFor(text), key, text);
for (const text of ['Dealer must stand on 17', 'You hit', 'Whit', 'Double exposure', '25', 'Insurance', '']) {
  assert.equal(decisionFor(text), undefined, text);
}
const word = (text, x) => ({ text, x, y: 10, w: 40, h: 16 });
assert.deepEqual(phrases([{ confidence: 1, words: [word('Double', 0), word('Down', 45), word('Hit', 140)] },
  { confidence: 0.2, words: [word('Stand', 200)] }]).map(p => p.text), ['Double Down', 'Hit']);
const joined = (...texts) => phrases([{ confidence: 1, words: texts.map((t, i) => word(t, i * 45)) }]).map(p => p.text);
assert.deepEqual(joined('HIT', 'STAND', 'DOUBLE', 'DOWN', 'SPLIT'), ['HIT', 'STAND', 'DOUBLE DOWN', 'SPLIT']);
assert.deepEqual(joined('Must', 'stand', 'hit'), ['Must stand hit']);

const keys = ['hit','stand','double','split'];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const rust = serve();
const elapsed = [];
/** Paint a table as pixels only, then return the image and everything the system text reader found in it. */
async function view(paint) {
  const { data, width, height } = await page.evaluate(([source]) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b5a41';
    ctx.fillRect(0, 0, 1280, 720);
    const button = (text, x, y, { alpha = 1, fill = '#1f7a3d', font = 'bold 20px Arial', w = 130 } = {}) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(x, y, w, 50, 12);
      ctx.fill();
      ctx.font = font;
      ctx.fillStyle = 'white';
      ctx.textAlign = 'center';
      ctx.fillText(text, x + w / 2, y + 32);
      ctx.globalAlpha = 1;
    };
    eval('(' + source + ')')(ctx, button);
    const image = ctx.getImageData(0, 0, 1280, 720);
    let binary = '';
    for (let i = 0; i < image.data.length; i += 32768) binary += String.fromCharCode(...image.data.subarray(i, i + 32768));
    return { data: btoa(binary), width: 1280, height: 720 };
  }, [paint.toString()]);
  return read(Buffer.from(data, 'base64'), width, height);
}
async function read(pixels, width, height) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(width, 0);
  header.writeUInt32LE(height, 4);
  const start = performance.now();
  const lines = await rust.request({ op: 'text' }, Buffer.concat([header, pixels]));
  elapsed.push(performance.now() - start);
  const crop = ({ x, y, w, h }) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) data.set(pixels.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
    return { data, width: w, height: h };
  };
  return { lines, crop, size: { width, height } };
}
const scan = (finder, { lines, crop, size }, options) => finder.scan(lines, size, crop, options);
const hits = (box, x, y) => Math.abs(box.x + box.w / 2 - x) < 12 && Math.abs(box.y + box.h / 2 - y) < 12;

try {
  let lit;
  try { lit = await view((ctx, button) => {
    ctx.font = '18px Arial';
    ctx.fillStyle = 'white';
    ctx.fillText('Dealer must stand on 17 and draw to 16', 420, 200);
    ['HIT','STAND','DOUBLE','SPLIT'].forEach((t, i) => button(t, 340 + i * 150, 600));
  }); }
  catch (error) {
    if (!error.message.includes('Install a Windows language')) throw error;
    console.log('SKIPPED — this Windows system has no text recognition language, so button images were not read.');
  }
  if (lit) {
    const finder = new ButtonFinder(keys);
    assert.deepEqual(scan(finder, lit).questions, [], 'a button must hold still before a question');
    const { found, questions } = scan(finder, lit);
    assert.deepEqual(found, {}, 'nothing is usable before confirmation');
    assert.deepEqual(questions.map(q => q.key), keys);
    questions.forEach((q, i) => assert.ok(hits(q.box, 405 + i * 150, 625), q.key));
    for (const q of questions) finder.answer(q, true);
    assert.deepEqual(scan(finder, lit).found, {}, 'a confirmed button still needs two readings');
    assert.deepEqual(Object.keys(scan(finder, lit).found).sort(), [...keys].sort());
    finder.restart();
    assert.deepEqual(scan(finder, lit).found, {}, 'a changed table needs new readings');

    const saved = new ButtonFinder(keys);
    saved.load(JSON.parse(JSON.stringify(finder.answers)));
    const moved = await view((ctx, button) => ['HIT','STAND','DOUBLE'].forEach((t, i) => button(t, 415 + i * 150, 590)));
    scan(saved, moved);
    const later = scan(saved, moved).found;
    assert.deepEqual(Object.keys(later).sort(), ['double','hit','stand']);
    assert.ok(hits(later.stand, 630, 615), 'the new position is used');
    scan(finder, lit);
    assert.deepEqual(scan(finder, moved).found, {}, 'a moving button is not usable');
    assert.equal(Object.keys(scan(finder, moved).found).length, 3);

    const dim = await view((ctx, button) => ['HIT','STAND','DOUBLE','SPLIT'].forEach((t, i) => button(t, 340 + i * 150, 600, { alpha: 0.4 })));
    assert.deepEqual(scan(finder, dim, { frozen: true }).found, {}, 'dimmed buttons are not usable');
    const doubts = scan(finder, dim, { frozen: true }).questions;
    assert.equal(doubts.length, 4);
    for (const q of doubts) finder.answer(q, false);
    assert.deepEqual(scan(finder, dim, { frozen: true }), { found: {}, questions: [] }, 'a No is remembered');
    scan(finder, lit);
    assert.equal(Object.keys(scan(finder, lit).found).length, 4);

    const twice = await view((ctx, button) => { button('HIT', 340, 600); button('HIT', 480, 600); button('STAND', 620, 600); });
    finder.reset();
    scan(finder, twice);
    assert.deepEqual(Object.keys(scan(finder, twice).found), ['stand'], 'two matching buttons are ambiguous');
    const beside = scan(finder, lit, { frozen: true, avoid: [{ x: 330, y: 590, w: 160, h: 80 }] }).found;
    assert.deepEqual(Object.keys(beside).sort(), ['double','split','stand'], 'card areas are ignored');

    // Styles seen across casinos: small text, serif, light buttons, round buttons with a label below, two lines.
    const styles = {
      small: (ctx, button) => ['Hit','Stand','Double','Split'].forEach((t, i) => button(t, 340 + i * 150, 600, { font: '14px Arial' })),
      serif: (ctx, button) => ['Hit','Stand','Double','Split'].forEach((t, i) => button(t, 340 + i * 150, 600, { font: 'bold 22px Georgia', fill: '#a01c2c' })),
      gold: (ctx, button) => ['HIT','STAND','DOUBLE','SPLIT'].forEach((t, i) => button(t, 340 + i * 150, 600, { fill: '#b38a1d' })),
      touching: (ctx, button) => ['HIT','STAND','DOUBLE','SPLIT'].forEach((t, i) => button(t, 440 + i * 98, 600, { w: 90, font: 'bold 21px Georgia', fill: '#10151f' })),
      narrow: (ctx, button) => ['HIT','STAND','DOUBLE','SPLIT'].forEach((t, i) => button(t, 440 + i * 98, 600, { w: 92, font: 'bold 17px Arial' })),
      circles: ctx => ['Hit','Stand','Double','Split'].forEach((t, i) => {
        ctx.fillStyle = ['#2b9348','#c1121f','#e09f3e','#335c67'][i];
        ctx.beginPath();
        ctx.arc(405 + i * 150, 580, 34, 0, 7);
        ctx.fill();
        ctx.fillStyle = 'white';
        ctx.textAlign = 'center';
        ctx.font = '600 16px Arial';
        ctx.fillText(t, 405 + i * 150, 640);
      }),
      stacked: (ctx, button) => {
        ['HIT','STAND','','SPLIT'].forEach((t, i) => button(t, 340 + i * 150, 600));
        ctx.font = 'bold 16px Arial';
        ctx.fillText('DOUBLE', 705, 622);
        ctx.fillText('DOWN', 705, 641);
      },
    };
    const missed = [];
    for (const [style, paint] of Object.entries(styles)) {
      const seen = await view(paint);
      const names = scan(new ButtonFinder(keys), seen, { frozen: true }).questions.map(q => q.key);
      if (names.join() !== keys.join()) missed.push(style + ' · read ' + seen.lines.map(l => l.words.map(w => w.text).join(' ') + ' ' + l.confidence).join(', '));
    }
    if (process.platform === 'darwin') assert.deepEqual(missed, []);
    else if (missed.length) console.log('NOTE — button styles not fully read here: ' + missed.join(' / '));

    await page.setViewportSize({ width: 960, height: 640 });
    await page.setContent(practicePage);
    await page.click('#next');
    const shot = (await page.screenshot()).toString('base64');
    const raw = await page.evaluate(async shot => {
      const image = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(0, 0, image.width, image.height).data];
    }, shot);
    const practice = scan(new ButtonFinder(keys), await read(Buffer.from(raw), 960, 640), { frozen: true });
    assert.deepEqual(practice.questions.map(q => q.key), ['hit','stand','double']);
    const sorted = elapsed.toSorted((a, b) => a - b);
    console.log('PASS — play buttons found by name, confirmation, movement, dimming and duplicates. Text reading median ' +
      Math.round(sorted[sorted.length >> 1]) + ' ms, slowest ' + Math.round(sorted.at(-1)) + ' ms.');
  }
} finally {
  await browser.close();
  await rust.close();
}
