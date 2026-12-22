import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { screenRequest } from '../src/screen/route.js';
import { shutdownPlay } from '../src/engine/play.js';

const server = http.createServer((req, res) => screenRequest(req, res, req.url));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 820, height: 740 } });
  page.setDefaultTimeout(8000);
  const errors = [], posts = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', req => {
    if (req.method() === 'POST') posts.push(req.postDataJSON());
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const table = document.createElement('canvas');
      table.width = 800;
      table.height = 400;
      const ctx = table.getContext('2d');
      window.deal = (dealer, cards, turn = false, choice = true) => {
        ctx.fillStyle = '#174634';
        ctx.fillRect(0, 0, 800, 400);
        ctx.fillStyle = choice ? '#318dd8' : '#222';
        ctx.fillRect(40, 80, 80, 40);
        ctx.fillStyle = turn ? '#ffcc33' : '#222';
        ctx.fillRect(40, 180, 80, 40);
        function card(rank, x, y, red) {
          ctx.fillStyle = 'white';
          ctx.beginPath();
          ctx.roundRect(x, y, 92, 110, 8);
          ctx.fill();
          ctx.font = 'bold 26px Arial';
          ctx.fillStyle = red ? '#cf1734' : '#111';
          ctx.fillText(rank, x + 8, y + 30);
        }
        if (dealer) card(dealer, 365, 40, true);
        cards.forEach((r, i) => card(r, 220 + 108 * i, 220, i % 2));
      };
      window.deal('10', ['K', '6']);
      const stream = table.captureStream();
      Object.defineProperty(stream.getVideoTracks()[0], 'label', { value: 'Harbor Classic private text' });
      return stream;
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const glyphs = await page.evaluate(async () => {
    const { createReader } = await import('/recognize.js');
    const reader = createReader();
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 52;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#101010';
    ctx.fillRect(0, 0, 900, 52);
    ctx.fillStyle = 'white';
    ctx.font = 'bold 36px Arial';
    [...'A234567899JQK', '10', '♥', '♠', 'X'].forEach((r, i) => ctx.fillText(r, i * 52, 40));
    const image = ctx.getImageData(0, 0, 900, 52);
    const first = reader.read(image, true);
    reader.teach(first.at(-1).shape, 'K');
    return [first, reader.read(image, true)].map(marks => marks.map(m => m.rank).join(''));
  });
  assert.deepEqual(glyphs, ['A234567899JQKT?', 'A234567899JQKTK']);

  const click = id => page.locator('#' + id).click();
  const action = move => page.waitForFunction(m =>
    document.querySelector('#playrow').offsetHeight && document.querySelector('#playaction').textContent === m, move);
  await click('share');
  await page.waitForSelector('#stage');
  async function drag(x, y, endX, endY) {
    await page.locator('#stage').scrollIntoViewIfNeeded();
    const rect = await page.locator('#stage').boundingBox();
    const move = (a, b) => page.mouse.move(rect.x + a * rect.width / 800, rect.y + b * rect.height / 400);
    await move(x, y);
    await page.mouse.down();
    await move(endX, endY);
    await page.mouse.up();
  }
  await drag(420, 77, 360, 41);
  await drag(210, 222, 640, 258);
  await click('apply');
  await action('HIT');
  assert.equal(await page.textContent('#dealerRead'), '10');
  assert.equal(await page.textContent('#playerRead'), 'K 6');
  await page.waitForTimeout(700);
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].cards, ['K', '6']);

  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/advice', async route => {
    const response = await route.fetch();
    await blocked;
    await route.fulfill({ response }).catch(() => {});
  }, { times: 1 });
  const pending = page.waitForRequest('**/advice');
  await page.evaluate(() => window.deal('6', ['5', '6']));
  await pending;
  await page.evaluate(() => window.deal('10', ['K', '6', '4']));
  await action('STAND');
  release();
  await page.waitForTimeout(400);
  assert.equal(await page.textContent('#playaction'), 'STAND');
  await page.evaluate(() => window.deal('10', ['K', '6', '6']));
  await action('BUST');
  await page.evaluate(() => window.deal('', []));
  await page.waitForSelector('#playrow', { state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#playerRead').textContent === '—');

  await page.evaluate(() => window.deal('6', ['5', '6']));
  await action('DOUBLE');
  await page.evaluate(() => window.deal('6', ['X', '6']));
  await page.waitForFunction(() => document.querySelector('#playerRead').textContent === '? 6');
  await page.waitForSelector('#playrow', { state: 'hidden' });
  await click('correct');
  await page.fill('#playerEdit', '5 6');
  await click('learn');
  await page.click('#editor button');
  await action('DOUBLE');
  await click('resume');
  await action('DOUBLE');
  await click('correct');
  await page.fill('#playerEdit', 'A K');
  await page.click('#editor button');
  await action('BLACKJACK');
  await click('resume');
  await action('DOUBLE');
  await click('stop');
  assert.equal(await page.evaluate(() => document.querySelector('#source').srcObject), null);
  await click('share');
  await click('restore');
  await click('apply');
  await action('HIT');
  await page.evaluate(() => document.querySelector('#source').srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended')));
  await page.waitForSelector('#intro');
  await click('share');
  await click('restore');
  await page.waitForFunction(() => {
    window.deal('10', ['K', '6'], true);
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(document.querySelector('#source'), 60, 200, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[0] > 200;
  });
  await click('pickChoice');
  await drag(50, 90, 90, 110);
  await click('pickTurn');
  await drag(50, 190, 90, 210);
  await click('settingsTitle');
  await page.selectOption('#timing', 'early');
  await page.selectOption('#decks', '6');
  await click('manage');
  await page.fill('#casino', 'Harbor');
  await page.fill('#tableName', 'Classic');
  await page.fill('#match', 'Harbor Classic');
  await click('saveProfile');
  const firstId = await page.inputValue('#profile');
  assert.ok(firstId);
  await page.fill('#shoeCards', '156');
  await page.click('#shoeForm button');
  assert.match(await page.textContent('#profileStats'), /50.0% · 1 shoe/);
  const file = { name: 'capture.summary.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ decks: 6, shoes: [
      { startedClean: false, endedClean: true, cards: 12 },
      { startedClean: true, endedClean: true, cards: 234 },
    ] })) };
  page.once('dialog', d => d.accept());
  await page.setInputFiles('#summaryFile', file);
  await page.waitForFunction(() => document.querySelector('#profileStats').textContent.includes('62.5% · 2 shoes'));
  await page.setInputFiles('#summaryFile', file);
  await page.waitForFunction(() => document.querySelector('#profileNote').textContent.includes('already imported'));
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /private text/);
  await page.reload();
  await click('share');
  await click('suggestion');
  assert.equal(await page.inputValue('#profile'), firstId);
  await click('apply');
  await action('HIT');
  assert.equal(posts.at(-1).decks, 6);
  assert.equal(posts.at(-1).casino, undefined);
  const timing = text => page.waitForFunction(t => document.querySelector('#timingStatus').textContent.includes(t), text);
  await timing('Early choice possible');
  const before = posts.length;
  await click('queued');
  await page.evaluate(() => window.deal('10', ['K', '6'], false, false));
  await timing('execution unconfirmed');
  await page.evaluate(() => window.deal('10', ['K', '6'], true));
  await timing('seat highlight detected');
  assert.equal(posts.length, before);
  await page.evaluate(() => window.deal('10', ['K', '6', '4']));
  await action('STAND');
  await timing('Preview');
  assert.equal(await page.isVisible('#queued'), false);
  await click('manage');
  await page.fill('#casino', 'New table');
  await page.fill('#match', '');
  await click('saveProfile');
  assert.match(await page.textContent('#profileStats'), /0 shoes/);
  await page.selectOption('#profile', firstId);
  assert.match(await page.textContent('#profileStats'), /62.5% · 2 shoes/);
  assert.equal(await page.isVisible('#playrow'), false);
  assert.equal(await page.isVisible('#picker'), true);
  page.once('dialog', d => d.accept());
  await click('undoShoe');
  assert.match(await page.textContent('#profileStats'), /50.0% · 1 shoe/);
  await click('stop');
  assert.deepEqual(errors, []);
  console.log('PASS — screen capture, scaled regions, ten, hits, corrections, stop, profile reload, shoe stats and early turns.');
} finally {
  await browser?.close();
  server.close();
  shutdownPlay();
}
