import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { practicePage } from '../bridge/practice.js';
import { tableTransport } from '../bridge/transport.js';
import { fromRoot } from '../bridge/paths.js';
import { autoLayout, placeWindow } from '../bridge/workspace.js';
import { serve } from './native.js';

const primary = { isPrimary: true, availLeft: 0, availTop: 25, availWidth: 1440, availHeight: 850 };
const portrait = { isPrimary: false, availLeft: 1440, availTop: -600, availWidth: 900, availHeight: 1500 };
assert.equal(autoLayout([primary], 'secondary'), null);
assert.equal(autoLayout([primary, portrait], 'off'), null);
assert.equal(autoLayout([primary, portrait], '2'), null);
assert.deepEqual(autoLayout([primary, portrait], 'secondary'), {
  table: { left: 1440, top: -600, width: 900, height: 900 },
  controller: { left: 1440, top: 300, width: 900, height: 600 },
});
assert.deepEqual(autoLayout([primary, portrait], '0'), autoLayout([primary, portrait], 'primary'));
assert.deepEqual(autoLayout([primary], 'primary').controller, { left: 960, top: 25, width: 480, height: 850 });

async function windowBounds(page) {
  const session = await page.context().newCDPSession(page);
  try { return (await session.send('Browser.getWindowForTarget')).bounds; }
  finally { await session.detach(); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bj-auto-'));
const server = http.createServer((req, res) => {
  if (req.url === '/table') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<body style="margin:0"><canvas width="800" height="500"></canvas>');
  const file = req.url === '/' ? 'index.html' : path.basename(req.url);
  if (!fs.existsSync(fromRoot('ui', file))) return res.writeHead(404).end();
  const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }[path.extname(file)];
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(fs.readFileSync(fromRoot('ui', file)));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ args: ['--screen-info={1920x1080}{-1600,0 1600x900}'] });
const controller = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
const table = await browser.newPage({ viewport: { width: 800, height: 500 } });
const errors = [];
controller.on('pageerror', e => errors.push(e.message));
// GitHub's shared machines read text and write to disk many times slower than a real computer.
const patience = process.env.GITHUB_ACTIONS ? 30000 : 6000;
controller.setDefaultTimeout(patience);
const rust = serve();
try {
  const work = await browser.newPage({ viewport: null });
  await work.setContent('<input><script>window.clicks = 0; onclick = () => window.clicks++;</script>');
  const originalBounds = await windowBounds(work);
  const cdp = await table.context().newCDPSession(table);
  const layout = autoLayout((await cdp.send('Emulation.getScreenInfos')).screenInfos, 'secondary');
  assert.equal(await placeWindow(table.context(), table, layout.table), true);
  assert.deepEqual(await windowBounds(table), { left: -1600, top: 0, width: 1067, height: 900, windowState: 'normal' });
  assert.deepEqual(await windowBounds(work), originalBounds);
  await table.goto(base + '/table');
  const drawTable = () => {
    const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
    window.clicks = [];
    window.draw = (hands = [[],[],[]], mode = 'open', amount = 0) => {
      ctx.fillStyle = '#074938';
      ctx.fillRect(0, 0, 800, 500);
      hands.forEach((row, i) => row.forEach((r, j) => {
        ctx.fillStyle = 'white';
        ctx.fillRect(50 + j * 62, 30 + i * 70, 56, 50);
        ctx.fillStyle = 'black';
        ctx.font = 'bold 26px Arial';
        ctx.fillText(r, 57 + j * 62, 62 + i * 70);
      }));
      function label(x, y, text) {
        ctx.fillStyle = '#263551';
        ctx.fillRect(x, y, 116, 48);
        ctx.font = 'bold 18px Arial';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(text, x + 10, y + 30);
      }
      label(600, 30, 'Practice');
      label(600, 90, 'USD 25');
      label(600, 150, window.balance || '1000');
      if (mode === 'setup' || mode === 'play') {
        ['Hit', 'Stand', 'Double', 'Split'].forEach((r, i) => label(50 + i * 135 + (window.shift || 0), 280, r));
      }
      if (mode === 'setup' || mode === 'open') {
        label(50, 360, 'Bet open');
        label(185, 360, 'Chip 25');
        label(320, 360, '$' + amount);
      }
    };
    window.draw(undefined, 'setup');
    canvas.addEventListener('click', e => window.clicks.push([e.clientX, e.clientY]));
  };
  await table.evaluate(drawTable);
  const { dispatch } = await tableTransport(table, tmp, undefined, process.env.GITHUB_ACTIONS ? 5000 : undefined);
  // Stand in for the Tauri commands in desktop/src/main.rs, using the same Rust reader, scorer and planner.
  const probe = Buffer.alloc(8 + 64 * 64 * 4);
  probe.writeUInt32LE(64, 0);
  probe.writeUInt32LE(64, 4);
  const readable = await rust.request({ op: 'text' }, probe).then(() => true, error => {
    if (!error.message.includes('Install a Windows language')) throw error;
    console.log('SKIPPED — no text recognition language here, so buttons are highlighted by hand.');
    return false;
  });
  await controller.exposeFunction('nativeCall', async (name, args) => {
    try {
      if (name === 'initialize') return { result: (await dispatch({ op: 'stop', reason: 'layout' }), false) };
      if (name === 'compact') return {result:null};
      if (name === 'update_status') return { result: ['', false] };
      if (name === 'frame') {
        const { image,...meta } = await dispatch({ op:'frame', clip:args.clip });
        return { result: Buffer.concat([Buffer.from(JSON.stringify({...meta,length:image.length})+'\n'),image]).toString('base64') };
      }
      if (name === 'checked') return errors.push(args.error), {};
      // BJ_SLOW_TEXT imitates a computer that reads text slowly.
      if (name === 'text') await new Promise(resolve => setTimeout(resolve, Number(process.env.BJ_SLOW_TEXT) || 0));
      if (name !== 'control') return { result: await rust.request({ op: name }, Buffer.from(args, 'base64')) };
      const { command } = args;
      return { result: await (['score', 'next'].includes(command.op) ? rust.request(command) : dispatch(command)) };
    } catch (err) { return { error: err.message }; }
  });
  await controller.addInitScript(() => {
    window.__TAURI__ = { core: { async invoke(name, args) {
      const { error, result } = await window.nativeCall(name, args instanceof Uint8Array ? args.toBase64() : args);
      if (error) throw error;
      return name === 'frame' ? Uint8Array.fromBase64(result).buffer : result;
    } } };
  });
  await controller.goto(base);
  const inFolder = host => controller.waitForFunction(host =>
    document.querySelector('#folder').value === host, host);
  await inFolder('127.0.0.1');
  await controller.setViewportSize({ width: 480, height: 780 });
  assert.equal(await controller.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await controller.setViewportSize({ width: 1100, height: 1000 });
  const click = id => controller.click('#' + id);
  await controller.selectOption('[name=mode]', 'full');
  for (const [name, value] of Object.entries({ name: 'Practice', minimum: 25, decks: 1, limit: 2, rounds: 2, budget: 6, cut: 38 })) {
    await controller.fill('[name=' + name + ']', String(value));
  }
  await controller.selectOption('[name=others]', '1');
  await controller.uncheck('[name=seat]');
  await controller.locator('#guards').evaluate(e => e.open = true);
  await controller.check('[name=lightNumbers]');
  await controller.selectOption('[name=precision]', '0');
  await click('simulate');
  await controller.waitForFunction(() => document.querySelector('#diagnostic').textContent.includes('Simulation'));
  await click('save');
  await controller.waitForFunction(() => document.querySelector('#saved').options.length === 2);
  await click('configure');
  let asked = [];
  /** Answer each button question until the condition holds, checking that the picture is shown. */
  async function answer(value, done) {
    for (;;) {
      const state = await controller.waitForFunction(done => document.querySelector('#verify').open ? 'ask' : eval(done) ? 'done' : '', done);
      if (await state.jsonValue() === 'done') return;
      const question = await controller.innerText('#question');
      if (question === asked.at(-1)) { await controller.waitForTimeout(20); continue; }
      assert.match(question, /^Is this the \w+ button/);
      assert.ok(await controller.evaluate(() => !document.querySelector('#picture').hidden && document.querySelector('#picture').width > 40));
      asked.push(question);
      await controller.click('#verify [value=' + value + ']');
    }
  }
  async function snap(value = 'no') {
    await click('capture');
    await answer(value, "!document.querySelector('#capture').disabled && !document.querySelector('#stage').hidden");
  }
  async function mark(key, x, y, w = 108, h = 40) {
    await controller.selectOption('#target', key);
    const frame = controller.locator('#frame');
    await frame.scrollIntoViewIfNeeded();
    const b = await frame.boundingBox();
    const move = (a, c) => controller.mouse.move(b.x + a * b.width / 800, b.y + c * b.height / 500);
    await move(x,y);
    await controller.mouse.down();
    await move(x+w,y+h);
    await controller.mouse.up();
    await controller.waitForSelector('#tile-' + key);
  }
  await snap();
  // Rejected buttons can still be highlighted by hand, as in earlier versions.
  assert.equal(asked.length, readable ? 4 : 0);
  for (const [i, key] of ['dealer','player','other1'].entries()) await mark(key, 42, 32 + i * 70, 400, 39);
  for (const [i, key] of ['hit','stand','double','split'].entries()) await mark(key, 54 + i * 135, 284);
  await mark('open', 54, 364);
  await mark('chip', 189, 364);
  await mark('sum0', 324, 364);
  await mark('identity', 604, 34);
  await mark('stakes', 604, 94);
  await mark('balance', 604, 154);
  assert.equal(await controller.isDisabled('#watch'), true);
  for (const n of [1,2]) {
    await table.evaluate(n => window.draw(undefined,'open',n * 25), n);
    await snap();
    await mark('sum' + n, 324, 364);
  }
  await click('saveLayout');
  await controller.waitForFunction(()=>document.querySelector('#validation').textContent.includes('positions saved'));
  await table.evaluate(() => window.draw());
  await click('validate');
  await controller.waitForFunction(()=>document.querySelector('#validation').textContent.includes('Ready'));
  async function arm() {
    await click('watch');
    await controller.click('#verify [value=yes]');
    await controller.waitForFunction(() => !document.querySelector('#start').disabled);
    await click('start');
    await controller.click('#verify [value=yes]');
    await controller.waitForFunction(() => document.querySelector('#phase').textContent.endsWith('ON'));
  }
  await arm();
  await table.mouse.click(730, 425);
  await controller.waitForFunction(() => document.querySelector('#phase').textContent === 'OFF');
  assert.deepEqual(await table.evaluate(() => window.clicks), [[730,425]]);
  await table.evaluate(() => {
    window.clicks = [];
    const original = window.stopAutomation;
    window.stopAutomation = async (...args) => {
      window.stopAutomation = original;
      await new Promise(resolve => setTimeout(resolve, 120));
      return original(...args);
    };
  });
  await arm();
  const draws = async (hands, mode, amount) => table.evaluate(args => window.draw(...args), [hands, mode, amount]);
  const dealt = n => controller.waitForFunction(n => document.querySelector('#stats').textContent.startsWith(n + '/'), n);
  const clicks = n => table.waitForFunction(n => window.clicks.length >= n, n, { timeout: patience });
  await draws([['2'],[],['5','6']], 'deal');
  await dealt(3);
  assert.match(await controller.innerText('#confidence'), /Template match.*%/);
  await draws([['2','4','3','8'],[],['5','6']], 'deal');
  await dealt(6);
  assert.deepEqual(await table.evaluate(() => window.clicks), []);
  await work.bringToFront();
  await work.focus('input');
  await work.keyboard.type('My ');
  await table.evaluate(() => window.draw());
  await clicks(1);
  await controller.waitForTimeout(750);
  assert.equal(await table.evaluate(() => window.clicks.length), 1);
  await table.evaluate(() => window.draw(undefined,'open',25));
  await clicks(2);
  await table.evaluate(() => window.draw(undefined,'open',50));
  await controller.waitForFunction(() => document.querySelector('#message').textContent.includes('Bet sent'));
  await draws([['T'],['5','3'],['K','7']], 'play');
  await clicks(3);
  await draws([['T'],['5','3','Q'],['K','7']], 'play');
  await clicks(4);
  await work.keyboard.type('work');
  assert.equal(await work.inputValue('input'), 'My work');
  assert.equal(await work.evaluate(() => window.clicks), 0);
  assert.deepEqual(await windowBounds(work), originalBounds);
  const coords = await table.evaluate(() => window.clicks);
  assert.equal(coords.length, 4);
  for (const [i, x] of [243,243,108,243].entries()) {
    assert.ok(Math.abs(coords[i][0] - x) <= 2);
    assert.ok(Math.abs(coords[i][1] - (i < 2 ? 384 : 304)) <= 2);
  }
  await controller.waitForFunction(() => document.querySelector('#log').innerText.includes('Clicked Stand'));
  await table.reload();
  await controller.waitForFunction(() => document.querySelector('#phase').textContent === 'OFF');
  await controller.click('#history > summary');
  await controller.waitForFunction(() => document.querySelector('#records').textContent.includes('Navigation interrupted'));
  assert.equal(await controller.locator('#records details').count(), 1);
  await controller.click('#records summary');
  const record = await controller.innerText('#records');
  for (const text of ['Target 50.00', 'Displayed bet 25.00', 'Displayed bet 50.00', 'Sent hit',
    'Sent stand', 'player 5 3 Q', 'seat 1 K 7', 'Estimated edge', 'EV in units']) assert.ok(record.includes(text), text);
  assert.equal(record.match(/Sent chip/g).length, 2);
  await controller.click('#records button');
  await controller.waitForFunction(() => document.querySelector('#records').textContent.includes('Reviewed'));
  assert.equal(await controller.innerText('#historyError'), '');
  await controller.click('#sessions > summary');
  await controller.waitForSelector('#reports summary');
  assert.match(await controller.innerText('#reports'), /Manual takeover/);
  await controller.locator('#reports summary').first().click();
  await controller.waitForSelector('#reports input[type=range]');
  await controller.click('#sessions > summary');
  await table.route('https://www.casino.test/**', route => route.fulfill({ body: 'Mock table' }));
  await table.goto('https://www.casino.test/play?token=secret');
  await inFolder('casino.test');
  await controller.waitForFunction(() => document.querySelector('#records').textContent.includes('No Auto bets'));
  assert.equal(await controller.locator('#saved option').count(), 1);
  assert.equal(await controller.inputValue('[name=name]'), '');
  await controller.selectOption('#folder', '127.0.0.1');
  await controller.waitForSelector('#records summary');
  assert.match(await controller.innerText('#destination'), /bets stay with casino.test/);
  await click('current');
  await inFolder('casino.test');
  await table.goto(base + '/table');
  await inFolder('127.0.0.1');
  assert.equal(await controller.inputValue('[name=name]'), 'Practice');
  await controller.reload();
  await inFolder('127.0.0.1');
  await controller.locator('#history').evaluate(el => el.open = true);
  await controller.waitForSelector('#records summary');
  assert.match(await controller.innerText('#records'), /Seen 50.00/);
  assert.equal(await controller.innerText('#phase'), 'OFF');
  await table.evaluate(drawTable);
  await controller.selectOption('[name=mode]', 'shadow');
  await click('configure');
  await snap();
  for (const [i, key] of ['dealer','player','other1'].entries()) await mark(key, 42, 32 + i * 70, 400, 39);
  await controller.selectOption('#target','open');
  await controller.waitForFunction(()=>!document.querySelector('#reuse').disabled);
  await click('reuse');
  await controller.waitForSelector('#tile-open');
  await table.evaluate(() => window.draw());
  await click('watch');
  await controller.click('#verify [value=yes]');
  await controller.waitForFunction(() => !document.querySelector('#start').disabled);
  await click('start');
  await controller.waitForFunction(() => document.querySelector('#message').textContent.includes('Would wager'));
  await draws([['6'],['5','6'],['K','7']], 'play');
  await controller.waitForFunction(() => document.querySelector('#message').textContent.includes('Would double'));
  await click('halt');
  assert.deepEqual(await table.evaluate(() => window.clicks), []);
  const sessions = await controller.evaluate(() => window.tableControl({ op: 'sessions', host: '127.0.0.1' }));
  assert.ok(sessions.rows.some(r => r.mode === 'shadow' && r.events.some(e => e.hypothetical)));
  assert.equal(await controller.locator('#records details').count(), 1);
  const numeric = await controller.evaluate(async () => {
    const { createNumberReader } = await import('/recognize.js');
    const readNumber = createNumberReader(), c = document.createElement('canvas').getContext('2d');
    return ['1,000.50', '12345', '19.95', 'invalid'].map(value => {
      c.fillStyle = 'white';
      c.fillRect(0,0,160,45);
      c.fillStyle = 'black';
      c.font = 'bold 22px Arial';
      c.fillText(value, 5, 30);
      return readNumber(c.getImageData(0,0,160,45), false, 2);
    });
  });
  assert.deepEqual(numeric, ['100050', null, '1995', null]);
  await controller.locator('#history').evaluate(el => el.open = false);
  for (const mode of ['semi', 'play', 'bet']) {
    // Semi confirms its buttons while frozen, then finds them elsewhere. Play first meets them during a hand.
    asked = [];
    await table.evaluate(mode => {
      window.balance = '1000';
      window.clicks = [];
      window.shift = 0;
      window.draw(undefined, mode === 'play' ? 'open' : 'setup');
    }, mode);
    await controller.locator('#options').evaluate(el => el.open = true);
    await controller.selectOption('[name=mode]', mode);
    await controller.fill('[name=name]', 'Practice ' + mode);
    await controller.check('[name=playAnyway]');
    await controller.fill('[name=limit]', '1');
    await controller.fill('[name=rounds]', '1');
    await click('configure');
    await snap('yes');
    assert.equal(asked.length, readable && mode === 'semi' ? 4 : 0);
    for (const [i, key] of ['dealer','player','other1'].entries()) await mark(key, 42, 32 + i * 70, 400, 39);
    if (mode !== 'bet' && !readable) for (const [i, key] of ['hit','stand','double','split'].entries()) await mark(key, 54 + i * 135, 284);
    await mark('open', 54, 364);
    if (mode !== 'play') await mark('chip', 189, 364);
    await mark('identity', 604, 34);
    await mark('stakes', 604, 94);
    await mark('balance', 604, 154);
    await mark('sum0', 324, 364);
    await table.evaluate(() => window.draw(undefined,'open',25));
    await snap();
    await mark('sum1', 324, 364);
    await table.evaluate(() => window.draw());
    await arm();
    if (readable) await table.evaluate(() => window.shift = 38);
    // Report each closed question late, so a table reading always lands before the answer is recorded.
    if (mode === 'play') await controller.evaluate(() => addEventListener('close', e => {
      if (!e.isTrusted) return;
      e.stopImmediatePropagation();
      setTimeout(() => e.target.dispatchEvent(new Event('close')), 700);
    }, true));
    if (mode === 'semi') {
      await controller.waitForSelector('#approve');
      assert.deepEqual(await table.evaluate(() => window.clicks), []);
      await click('approve');
    }
    if (mode === 'play') await table.mouse.click(240, 385);
    await clicks(1);
    await table.evaluate(() => window.draw(undefined,'open',25));
    if (mode === 'play') await controller.waitForTimeout(1050);
    else await controller.waitForFunction(() => document.querySelector('#message').textContent.includes('Bet sent'));
    await draws([['T'],['T','8'],['K','7']], 'play');
    if (mode === 'play' && readable) {
      await controller.waitForSelector('#verify[open]');
      assert.equal(await table.evaluate(() => window.clicks.length), 1);
      await answer('yes', "document.querySelector('#log').innerText.split('Confirmed Split').length === 3");
      assert.deepEqual(asked.map(q => q.split(' ')[3]), ['Hit','Stand','Double','Split'], 'each question is asked once');
    }
    await dealt(5);
    if (mode === 'bet') {
      assert.equal(await table.evaluate(() => window.clicks.length), 1);
      await table.mouse.click(240, 305);
    }
    await clicks(2);
    if (mode !== 'bet') {
      const [x, y] = await table.evaluate(() => window.clicks[1]);
      const left = readable ? 223 : 185;
      assert.ok(x > left && x < left + 116 && y > 280 && y < 328, 'Stand clicked at ' + [x, y]);
    }
    await draws([['T','9'],['T','8'],['K','7']], 'deal');
    await dealt(6);
    await table.evaluate(() => { window.balance = '975'; window.draw(); });
    await controller.waitForFunction(() => document.querySelector('#phase').textContent === 'OFF');
    assert.match(await controller.innerText('#risk'), /net -25.00/);
    assert.match(await controller.innerText('#message'), /hand limit/);
    assert.equal(await table.evaluate(() => window.clicks.length), 2);
  }
  await table.evaluate(() => {
    window.balance = '1000';
    window.clicks = [];
    window.draw();
    document.querySelector('canvas').setAttribute('aria-disabled', 'true');
  });
  await click('watch');
  await controller.click('#verify [value=yes]');
  await controller.waitForFunction(() => !document.querySelector('#start').disabled);
  await click('start');
  await controller.click('#verify [value=yes]');
  await controller.waitForFunction(() => document.querySelector('#phase').textContent === 'OFF');
  assert.match(await controller.innerText('#message'), /hand limit/);
  assert.deepEqual(await table.evaluate(() => window.clicks), []);
  await controller.locator('#options').evaluate(el => el.open = true);
  await controller.fill('[name=name]', 'Disabled controls');
  await click('configure');
  await snap();
  for (const [i, key] of ['dealer','player','other1'].entries()) await mark(key, 42, 32 + i * 70, 400, 39);
  for (const [key,x,y] of [['open',54,364],['chip',189,364],['identity',604,34],['stakes',604,94],['balance',604,154],['sum0',324,364]]) await mark(key,x,y);
  await table.evaluate(() => window.draw(undefined,'open',25));
  await snap();
  await mark('sum1',324,364);
  await table.evaluate(() => window.draw());
  await arm();
  await controller.waitForFunction(() => document.querySelector('#phase').textContent === 'OFF');
  assert.match(await controller.innerText('#message'), /disabled or obscured/);
  assert.deepEqual(await table.evaluate(() => window.clicks), []);
  await table.route('https://practice.invalid/**',route=>route.fulfill({contentType:'text/html',body:practicePage}));
  await table.goto('https://practice.invalid/');
  await inFolder('practice.invalid');
  await controller.locator('#options').evaluate(el => el.open = true);
  assert.equal(await controller.inputValue('[name=mode]'),'manual');
  await click('configure');
  await snap();
  for (const key of ['dealer','player','other1','open']) {
    await click('reuse');
    await controller.waitForSelector('#tile-'+key);
  }
  await click('watch');
  await controller.click('#verify [value=yes]');
  await controller.waitForFunction(()=>document.querySelector('#message').textContent.includes('Manual advice'));
  await table.click('#next');
  await dealt(5);
  await controller.waitForFunction(()=>document.querySelector('#playaction').textContent==='DOUBLE');
  await controller.fill('#ranks','10 8');
  await click('correct');
  await controller.waitForFunction(()=>document.querySelector('#playaction').textContent==='STAND');
  assert.match(await controller.innerText('#stats'),/^5\//);
  await click('compact');
  await controller.waitForSelector('body.compact');
  assert.ok(await controller.isVisible('#halt'));
  await click('compact');
  await click('halt');
  assert.deepEqual(errors, []);
  console.log('PASS — calibrated Auto modes, manual takeover, balance reads, limits, navigation, history, replay and casino switching.');
} catch (err) {
  console.error(await controller.evaluate(() => window.tableControl({op:'site'})), errors, await controller.locator('body').innerText(), await table.evaluate(() => window.clicks));
  throw err;
} finally {
  await browser.close();
  server.close();
  await rust.close();
  fs.rmSync(tmp, { recursive: true });
}
