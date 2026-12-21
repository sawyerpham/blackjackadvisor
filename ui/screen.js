import { createReader } from './recognize.js';
import { profilePanel } from './profile-panel.js';
import { decisionStatus } from './profiles.js';

const sides = ['dealer', 'player'];
const cues = ['choice', 'turn'];
const regions = [...sides, ...cues];
const cueCanvas = document.createElement('canvas');
cueCanvas.width = cueCanvas.height = 1;
const cueContext = cueCanvas.getContext('2d', { willReadFrequently: true });
const video = $('source'), sample = $('sample');
const crops = Object.fromEntries(sides.map(side =>
  [side, $(side + 'Crop').getContext('2d', { willReadFrequently: true })]));
const layoutKey = 'blackjack.regions.v1';
let stream, reader, demo = false, exampleIndex = 0;
let boxes = {}, target, drag, width, height;
let timer, previous, detected, request;
let decision, priorCues;
const profiles = profilePanel({
  settings: tableSettings,
  layout: () => stream && sides.every(side => validBox(boxes[side])) ? boxes : null,
  activate(profile) {
    $('settings').reset();
    if (profile) {
      for (const key of Object.keys(tableSettings())) {
        const field = $(key);
        field[field.type === 'checkbox' ? 'checked' : 'value'] = profile.settings[key];
      }
    }
    $('split').checked = false;
    if (stream) {
      reader = createReader();
      detected = null;
      boxes = {};
      editBoxes();
      restoreProfileBoxes();
    }
    settingsChanged();
  },
});

function tableSettings() {
  return {
    decks: Number($('decks').value), peek: $('peek').value, timing: $('timing').value,
    hitSoft17: $('hitSoft17').checked, doubleAfterSplit: $('doubleAfterSplit').checked,
    lateSurrender: $('lateSurrender').checked, light: $('light').checked,
  };
}

function show(id, visible) {
  $(id).hidden = !visible;
}

function error(message = '') {
  setText('error', message);
  show('error', !!message);
}

function clearAdvice(message = '') {
  request?.abort();
  request = null;
  decision = priorCues = null;
  show('timingRow', false);
  renderPlay(null);
  setText('status', message);
}

function pause() {
  clearInterval(timer);
  previous = null;
  clearAdvice();
  error();
}

function stop() {
  pause();
  for (const t of stream?.getTracks() ?? []) t.stop();
  video.srcObject = null;
  stream = reader = detected = drag = null;
  $('editor').reset();
  showRanks([], []);
  demo = false;
  boxes = {};
  show('profileBar', true);
  show('profiles', true);
  profiles.suggest('');
  profiles.refreshBar();
  for (const ctx of Object.values(crops)) ctx.canvas.width = 0;
  for (const id of ['picker', 'live', 'stop', 'editor', 'resume']) show(id, false);
  for (const id of ['intro', 'share', 'example']) show(id, true);
  $('split').checked = false;
  setText('mode', 'Screen reader').classList.remove('paused');
}

window.addEventListener('pagehide', stop);
$('stop').onclick = stop;

$('share').onclick = async () => {
  error();
  if (!navigator.mediaDevices?.getDisplayMedia) {
    return error('Screen capture is unavailable. Open the local dashboard in a desktop browser such as Chrome or Edge.');
  }
  $('share').disabled = $('example').disabled = true;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const track = stream.getVideoTracks()[0];
    track.addEventListener('ended', stop);
    track.onmute = () => {
      previous = null;
      clearAdvice('Sharing paused by the browser.');
    };
    video.srcObject = stream;
    await video.play();
    if (track.readyState === 'live') start();
    else stop();
  } catch (e) {
    stop();
    error(e.name === 'NotAllowedError'
      ? 'Sharing was cancelled or blocked. Check browser and system screen recording permissions, then try again.'
      : 'Unable to read this source. Try sharing a different tab or window.');
  } finally {
    $('share').disabled = $('example').disabled = false;
  }
};

function start() {
  reader = createReader();
  show('intro', false);
  show('share', false);
  show('example', false);
  show('stop', true);
  show('sample', demo);
  show('source', !demo);
  show('next', demo);
  show('profileBar', !demo);
  show('profiles', !demo);
  show('restore', false);
  editBoxes();
  if (!demo) {
    restoreProfileBoxes();
    profiles.suggest(stream.getVideoTracks()[0].label);
  }
}

/**
 * Pause the current capture and display its region editor so the user can recalibrate the
 * source.
 */
function editBoxes() {
  pause();
  show('live', false);
  show('picker', true);
  setText('mode', demo ? 'Example' : 'Selecting').classList.remove('paused');
  width = demo ? sample.width : video.videoWidth;
  height = demo ? sample.height : video.videoHeight;
  $('stage').style.maxWidth = (width / height * 64) + 'vh';
  select('dealer');
}

function restoreProfileBoxes() {
  const saved = profiles.current?.boxes;
  show('restore', !profiles.current && hasSavedLayout());
  if (saved) restore(saved);
}

function hasSavedLayout() {
  try { return !!localStorage.getItem(layoutKey); } catch { return false; }
}

function restore(saved) {
  if (!sides.every(side => validBox(saved?.[side]))) return error('Saved boxes do not fit. Draw both boxes again.');
  boxes = { dealer: saved.dealer, player: saved.player };
  for (const cue of cues) {
    const b = saved[cue];
    if (validBox(b) && Array.isArray(b.rgb) && b.rgb.length === 3 && b.rgb.every(Number.isFinite)) boxes[cue] = b;
  }
  select('dealer');
  setText('guide', 'Check the saved boxes against this table before reading.');
}

$('adjust').onclick = editBoxes;
$('restore').onclick = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey));
    restore(saved);
  } catch {
    error('Saved boxes are invalid. Draw both boxes again.');
  }
};

function validBox(b) {
  return b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.x >= 0 && b.y >= 0 &&
    b.w * width >= 6 && b.h * height >= 8 && b.x + b.w <= 1.00001 && b.y + b.h <= 1.00001;
}

function select(side) {
  target = side;
  for (const s of regions) {
    const button = $('pick' + s[0].toUpperCase() + s.slice(1));
    button.setAttribute('aria-pressed', s === side);
    const color = cues.includes(s) && boxes[s]?.rgb;
    button.classList.toggle('calibrated', !!color);
    if (color) button.style.setProperty('--sample', 'rgb(' + color.join(',') + ')');
    drawBox(s, boxes[s]);
  }
  show('clearCues', cues.some(c => boxes[c]));
  setText('guide', {
    dealer: 'Drag around the rank on the dealer’s face-up card.',
    player: 'Drag across the top ranks of your hand, including space for more cards.',
    choice: 'Drag inside an enabled decision button while lit. Avoid text and icons.',
    turn: 'Drag inside your seat highlight while it is your turn. Avoid the timer digits.',
  }[side]);
  profiles.refreshBar();
  $('apply').disabled = !sides.every(s => validBox(boxes[s]));
}
$('pickDealer').onclick = () => select('dealer');
$('pickPlayer').onclick = () => select('player');
$('pickChoice').onclick = () => select('choice');
$('pickTurn').onclick = () => select('turn');
$('clearCues').onclick = () => {
  for (const cue of cues) delete boxes[cue];
  select('dealer');
};

function drawBox(side, b) {
  const el = $(side + 'Box');
  el.hidden = !b;
  if (b) Object.assign(el.style, {
    left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%',
  });
}

function point(e) {
  const rect = $('stage').getBoundingClientRect();
  const clamp = v => Math.max(0, Math.min(1, v));
  return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
}

function selection(e) {
  const p = point(e);
  return {
    x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y),
    w: Math.abs(drag.x - p.x), h: Math.abs(drag.y - p.y),
  };
}

$('stage').onpointerdown = e => {
  if (e.button !== 0 || !e.isPrimary) return;
  drag = point(e);
  $('stage').setPointerCapture(e.pointerId);
};
$('stage').onpointermove = e => {
  if (drag && e.isPrimary) drawBox(target, selection(e));
};
$('stage').onpointercancel = () => { drag = null; select(target); };
$('stage').onpointerup = e => {
  if (!drag || !e.isPrimary) return;
  const b = selection(e);
  error();
  drag = null;
  if (!validBox(b)) {
    select(target);
    return error('Box too small. Include the whole rank with a little margin.');
  }
  if (cues.includes(target)) b.rgb = cueColor(b);
  boxes[target] = b;
  select(!boxes.dealer ? 'dealer' : !boxes.player ? 'player' : target);
  if (!$('apply').disabled) setText('guide', 'Check the blue dealer box and green hand box, then choose Read cards.');
};

$('apply').onclick = () => {
  if (!demo && !profiles.current) {
    try { localStorage.setItem(layoutKey, JSON.stringify(boxes)); } catch {}
  }
  show('picker', false);
  show('live', true);
  resume();
};

function resume() {
  pause();
  show('editor', false);
  show('resume', false);
  show('correct', true);
  setText('mode', demo ? 'Example' : 'Reading').classList.remove('paused');
  timer = setInterval(scan, 300);
  scan();
}
$('resume').onclick = resume;

/** Return the average RGB value of a selected patch for matching decision and turn indicators. */
function cueColor(b) {
  cueContext.drawImage(demo ? sample : video, b.x * width, b.y * height,
    b.w * width, b.h * height, 0, 0, 1, 1);
  return Array.from(cueContext.getImageData(0, 0, 1, 1).data.slice(0, 3));
}

function cueMatches(b) {
  if (!b) return null;
  return cueColor(b).every((n, i) => Math.abs(n - b.rgb[i]) <= 28);
}

function updateTiming(sample = true) {
  if (!decision) return;
  const timing = $('timing').value;
  const controls = cueMatches(boxes.choice), seat = cueMatches(boxes.turn);
  const state = {
    controls: controls && !priorCues ? null : controls && priorCues?.controls === true,
    seat: seat && priorCues?.seat === true,
  };
  if (sample) priorCues = { controls, seat };
  setText('timingStatus', decisionStatus(timing, { ...decision, ...state }));
  show('queued', timing === 'early' && decision.opening);
  setText('queued', decision.queued ? 'Unmark queued' : 'Mark queued');
  show('timingRow', true);
}

$('queued').onclick = () => {
  if (!decision) return;
  decision.queued = !decision.queued;
  updateTiming(false);
};

function readStrip(side) {
  const b = boxes[side], ctx = crops[side];
  const x = Math.floor(width * b.x), y = Math.floor(height * b.y);
  const w = Math.ceil(width * (b.x + b.w)) - x, h = Math.ceil(height * (b.y + b.h)) - y;
  if (w !== ctx.canvas.width || h !== ctx.canvas.height) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.drawImage(demo ? sample : video, x, y, w, h, 0, 0, w, h);
  const marks = reader.read(ctx.getImageData(0, 0, w, h), !demo && $('light').checked);
  for (const mark of marks) {
    ctx.strokeStyle = mark.rank === '?' ? '#ff681c' : '#0eaa68';
    ctx.strokeRect(mark.x - 1, mark.y - 1, mark.w + 2, mark.h + 2);
  }
  return marks;
}

const ranks = marks => marks.map(m => m.rank);
const label = cards => cards.map(rankLabel).join(' ');
function showRanks(dealer, player) {
  setText('dealerRead', label(dealer) || '—');
  setText('playerRead', label(player) || '—');
}

/**
 * Compare the current card strips with the previous frame and request advice only for stable
 * readings.
 */
function scan() {
  if (!demo) {
    if (stream.getVideoTracks()[0].muted || video.readyState < 2) {
      previous = null;
      return clearAdvice('Waiting for the shared view…');
    }
    if (video.videoWidth !== width || video.videoHeight !== height) {
      editBoxes();
      return setText('guide', 'The source changed size. Check both boxes before resuming.');
    }
  }
  try {
    detected = { dealer: readStrip('dealer'), player: readStrip('player') };
  } catch {
    editBoxes();
    return error('Could not read the shared pixels. Check the source and redraw the boxes.');
  }
  const dealer = ranks(detected.dealer), cards = ranks(detected.player);
  showRanks(dealer, cards);
  const key = dealer.join('') + '|' + cards.join('');
  if (previous?.key !== key) {
    previous = { key, retryAt: 0 };
    error();
    clearAdvice('Checking ranks…');
    return;
  }
  if (previous.sent) {
    updateTiming();
    return;
  }
  if (performance.now() < previous.retryAt) return;
  if (key.includes('?')) return clearAdvice('Unclear rank in orange. Adjust the boxes or correct the cards.');
  if (dealer.length !== 1) return clearAdvice('Waiting for exactly one dealer rank.');
  if (cards.length < 2) return clearAdvice('Waiting for at least two player cards.');
  if (cards.length > 22) return clearAdvice('Too many ranks. Narrow your hand box.');
  previous.sent = true;
  evaluate(dealer[0], cards);
}

async function evaluate(dealer, cards) {
  clearAdvice();
  error();
  renderPlay({ thinking: true }, false, true);
  if ($('editor').hidden) {
    decision = { opening: cards.length === 2 && !$('split').checked, queued: false };
    updateTiming();
  }
  const current = request = new AbortController();
  try {
    const response = await fetch('/advice', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: current.signal,
      body: JSON.stringify({
        dealer, cards, decks: Number($('decks').value), peek: $('peek').value,
        hitSoft17: $('hitSoft17').checked, doubleAfterSplit: $('doubleAfterSplit').checked,
        lateSurrender: $('lateSurrender').checked, split: $('split').checked,
      }),
    });
    if (request !== current) return;
    if (response.status === 400) return clearAdvice('Impossible hand for these decks. Check the cards and rules.');
    if (!response.ok) throw new Error('Advisor unavailable. Check the local server.');
    const result = await response.json();
    if (request !== current) return;
    renderPlay(result.play, true, true);
    if (result.total >= 21) {
      decision = null;
      show('timingRow', false);
    }
    setText('status', `Your total ${result.total}  ·  Dealer bust ${(result.dealerBust * 100).toFixed(1)}%`);
  } catch (e) {
    if (current !== request) return;
    clearAdvice(e.message);
    if (previous) {
      previous.sent = false;
      previous.retryAt = performance.now() + 2000;
    }
  }
}

$('correct').onclick = () => {
  pause();
  setText('mode', 'Paused').classList.add('paused');
  show('correct', false);
  show('editor', true);
  show('resume', true);
  $('learn').checked = false;
  for (const side of sides) $(side + 'Edit').value = label(ranks(detected?.[side] ?? []));
};

function parseRanks(text) {
  return text.toUpperCase().trim().replaceAll('10', 'T').replaceAll('–', '-').replace(/[\s,]/g, '').split('');
}

$('editor').oninput = () => clearAdvice();
$('editor').onsubmit = e => {
  e.preventDefault();
  clearAdvice();
  const edits = sides.map(side => parseRanks($(side + 'Edit').value));
  const [dealer, cards] = edits.map(row => row.filter(r => r !== '-'));
  if (![...dealer, ...cards].every(r => RANKS.includes(r)) || dealer.length !== 1 ||
      cards.length < 2 || cards.length > 22) return error('Enter one dealer card and at least two player cards using A, 2–10, J, Q or K.');
  if ($('learn').checked) {
    if (!detected || sides.some((s, i) => edits[i].length !== detected[s].length)) {
      return error('Learning needs one label per detected mark. Uncheck it for a different card count.');
    }
    sides.forEach((s, i) => detected[s].forEach((m, j) => {
      if (m.shape && m.rank !== edits[i][j]) reader.teach(m.shape, edits[i][j]);
    }));
  }
  showRanks(dealer, cards);
  evaluate(dealer[0], cards);
};

function settingsChanged() {
  profiles.refreshBar();
  const count = $('decks').value;
  setText('settingsTitle', `Table rules & recognition · ${count} ${count === '1' ? 'deck' : 'decks'} · ${$('hitSoft17').checked ? 'H17' : 'S17'}`);
  previous = null;
  clearAdvice();
}
$('settings').onchange = $('split').onchange = settingsChanged;
settingsChanged();

/**
 * Render the selected practice hand on the sample canvas to exercise recognition without
 * screen sharing.
 */
function drawExample() {
  const hands = [['6', '5', '6'], ['10', 'K', '6'], ['A', '8', '8'], ['9', 'A', 'K']];
  const [dealer, ...hand] = hands[exampleIndex % hands.length];
  const ctx = sample.getContext('2d');
  ctx.fillStyle = '#0b4639';
  ctx.fillRect(0, 0, sample.width, sample.height);
  function card(x, y, rank, red) {
    ctx.fillStyle = '#fafafa';
    ctx.beginPath();
    ctx.roundRect(x, y, 88, 120, 6);
    ctx.fill();
    ctx.fillStyle = red ? '#c8102e' : '#16181f';
    ctx.font = 'bold 30px Arial';
    ctx.fillText(rank, x + 7, y + 32);
    ctx.fillText(red ? '♥' : '♣', x + 7, y + 64);
  }
  card(356, 36, dealer, false);
  hand.forEach((r, i) => card(304 + 104 * i, 236, r, i % 2 === 0));
}
$('example').onclick = () => {
  demo = true;
  exampleIndex = 0;
  drawExample();
  start();
};
$('next').onclick = () => {
  exampleIndex++;
  drawExample();
  resume();
};
