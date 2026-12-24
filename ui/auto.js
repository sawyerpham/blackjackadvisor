import { modes, live, guardTargets, checkReading, splitStatus, Acknowledgement, Limits } from './auto-guards.js';
import { casinoFolders } from './auto-history.js';
import { createReader } from './recognize.js';
import { AutoSession, display, targets, matches, distinctive } from './auto-state.js';

const form = $('config'), canvas = $('frame'), context = canvas.getContext('2d', { willReadFrequently: true });
const reader = createReader();
let request, approved, armedAt, cfg, regions, labels, source, drag, session, run = 0, armed = false, latest;
let boxes = {}, samples = {}, profiles = [], activeHost = '';
const call = (op, args = {}) => window.tableControl({ op, ...args });
const message = text => setText('message', text);
const info = frame => ({ generation: frame.generation, id: frame.id });
const fields = [...form.elements].filter(el => el.name);
const options = () => Object.fromEntries(fields.map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));

function log(text) {
  const row = document.createElement('li');
  row.textContent = new Date().toLocaleTimeString() + ' · ' + text;
  $('log').prepend(row);
  $('log').children[30]?.remove();
}

function settings() {
  if (!form.reportValidity()) return;
  const s = options();
  for (const k of ['decks', 'limit', 'rounds', 'budget', 'others', 'cut', 'timeout', 'freeze', 'precision', 'streak', 'minutes', 'seconds']) s[k] = Number(s[k]);
  if (s.mode === 'manual') {
    Object.assign(s, { limit: 1, minimum: 1, budget: 0, rounds: 0, cut: s.decks * 52 - 13 });
  }
  s.spot = s.workflow === 'spot';
  for (const k of ['minimum','maxBet','floor','profit','loss','drawdown']) {
    s[k] = Math.round(Number(s[k]) * 100);
    if (!Number.isSafeInteger(s[k])) { message('Amount too large.'); return; }
  }
  if (!s.name.trim()) { message('Enter a casino or table name.'); return; }
  if (s.cut > s.decks * 52 - 13) { message('Reduce the observation limit for this deck count.'); return; }
  return s;
}

function listProfiles({ profiles: local, legacy }) {
  profiles = [...local, ...legacy];
  $('saved').replaceChildren(new Option('New setup', ''));
  profiles.forEach((p, i) => $('saved').add(new Option((activeHost && i >= local.length ? 'Unfiled · ' : '') + p.name, String(i))));
}

function modeHelp() {
  const mode = form.elements.mode.value;
  setText('modeHelp', {
    manual: 'Advice and counting only. No clicks or automated limits.',
    shadow: 'Record hypothetical bets and decisions on visible hands. No clicks.',
    semi: 'Approve each opening amount, double and split. Auto plays the remaining decisions.',
    bet: 'Auto places the opening wager. You play the hand.',
    play: 'Place your own bet. Auto reads its amount and plays your hand.',
    full: 'Auto places wagers and plays hands. You can take over at any time.',
  }[mode]);
  $('betHelp').hidden = mode === 'manual';
  $('guards').hidden = !live(mode);
  for (const el of $('guards').querySelectorAll('input,select')) el.disabled = !live(mode);
  for (const key of ['minimum','limit','rounds','budget','cut','workflow','confirm','seat','cancel','playAnyway']) {
    const el = form.elements[key];
    el.disabled = el.parentElement.hidden = mode === 'manual';
  }
  $('undo').hidden = !live(mode) || mode === 'play';
  $('start').hidden = mode === 'manual';
  $('start').textContent = mode === 'shadow' ? 'Start Shadow' : 'Enable clicks';
}
modeHelp();

$('saved').onchange = () => {
  const saved = profiles[$('saved').value];
  const id = $('saved').value;
  form.reset();
  $('saved').value = id;
  if (saved) for (const el of fields) {
    if (saved[el.name] != null) el[el.type === 'checkbox' ? 'checked' : 'value'] = saved[el.name];
  }
  modeHelp();
};

$('save').onclick = async () => {
  if (!settings()) return;
  try {
    const library = await call('save', { host: activeHost, settings: options() });
    if (library.host !== activeHost) return;
    listProfiles(library);
    $('saved').value = String(profiles.findIndex(s => s.name === options().name));
    message('Saved settings in ' + (activeHost || 'Unfiled') + '. Button images last for this session only.');
  } catch (err) { message(err.message); }
};

function resetSamples() {
  setText('health', '');
  samples = {};
  boxes = {};
  source = null;
  canvas.width = 0;
  $('stage').hidden = true;
  $('watch').disabled = true;
  $('samples').replaceChildren();
  $('selection').hidden = true;
}
form.onchange = () => {
  modeHelp();
  setText('diagnostic', '');
  resetSamples();
  $('calibrate').hidden = true;
};
form.oninput = form.onchange;
form.onsubmit = e => {
  e.preventDefault();
  const s = settings();
  if (!s) return;
  cfg = s;
  resetSamples();
  regions = { ...targets(cfg), ...guardTargets(cfg) };
  labels = { ...regions.hands, ...regions.buttons, ...regions.markers, ...regions.numbers };
  $('target').replaceChildren(...Object.entries(labels).map(([id, name]) => new Option(name, id)));
  $('options').open = false;
  $('calibrate').hidden = false;
  progress();
  message('Take a screenshot of the table, then draw each requested region.');
};

function progress() {
  const next = Object.keys(labels).find(k => !boxes[k]);
  $('watch').disabled = !!next;
  setText('progress', Object.keys(boxes).length + ' / ' + Object.keys(labels).length);
  setText('health', next ? 'Missing · ' + labels[next] : 'All regions captured · waiting for a stable reading.');
  if (next) $('target').value = next;
  $('target').onchange();
  if (!next) message('Ready. Watch only from the first betting window of a newly shuffled shoe.');
}
$('target').onchange = () => {
  const k = $('target').value;
  setText('hint', k.startsWith('sum') ? (boxes.sum0 ? 'Capture the new amount, then click the still to reuse the empty total region.' : 'Frame the empty wager total with room for every amount.')
    : k === 'selected' ? 'Capture the selected chip, then click the still to reuse the chip region.'
    : k === 'open' ? 'Use a stable label visible only during betting. Exclude countdown digits.'
    : k === 'spot' ? 'Choose a fixed part of the clickable spot that stays visible as chips stack.'
    : k in regions.numbers ? 'Frame digits only with padding, no currency symbol or label. Use a fixed decimal format.'
    : k in regions.markers ? 'Select a distinctive, stable label. The table name, stakes and seat markers must stay visible throughout play.'
    : k in regions.hands ? 'Keep totals, suit symbols and neighboring seats outside the rank strip.'
    : 'Draw a tight box around the enabled control or indicator. Include distinctive text or artwork.');
};
$('clear').onclick = () => { resetSamples(); progress(); message('Screenshots forgotten.'); };

async function frame() {
  const shot = await call('frame');
  if (shot.host !== activeHost) throw new Error('Casino changed. Check the active setup.');
  if (source && (shot.generation !== source.generation || shot.size !== source.size || shot.host !== source.host)) {
    throw new Error('Navigation, scrolling or resize detected. Forget screenshots and recalibrate.');
  }
  const image = new Image();
  image.src = 'data:image/png;base64,' + shot.png;
  await image.decode();
  if (!source) source = { generation: shot.generation, size: shot.size, host: shot.host };
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  context.drawImage(image, 0, 0);
  setText('host', shot.host);
  return { ...info(shot), reason: shot.reason };
}

$('capture').onclick = async () => {
  $('capture').disabled = $('watch').disabled = true;
  try {
    await frame();
    $('stage').hidden = false;
    message('Still captured. Select a target and drag around it.');
  } catch (err) { message(err.message); }
  finally {
    $('capture').disabled = false;
    $('watch').disabled = !Object.keys(labels).every(k => boxes[k]);
  }
};

function point(e) {
  const rect = canvas.getBoundingClientRect();
  return [Math.round(canvas.width * Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))),
    Math.round(canvas.height * Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)))];
}
function box(e) {
  const [x, y] = point(e);
  return { x: Math.min(x, drag[0]), y: Math.min(y, drag[1]), w: Math.abs(x - drag[0]), h: Math.abs(y - drag[1]) };
}
const crop = b => context.getImageData(b.x, b.y, b.w, b.h);
canvas.onpointerdown = e => {
  if (e.button || !e.isPrimary || $('capture').disabled || session) return;
  drag = point(e);
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = e => {
  if (!drag) return;
  const b = box(e);
  $('selection').hidden = false;
  Object.assign($('selection').style, {
    left: b.x / canvas.width * 100 + '%', top: b.y / canvas.height * 100 + '%',
    width: b.w / canvas.width * 100 + '%', height: b.h / canvas.height * 100 + '%',
  });
};
canvas.onpointercancel = () => { drag = null; $('selection').hidden = true; };
canvas.onpointerup = e => {
  if (!drag) return;
  const k = $('target').value;
  const b = (k !== 'sum0' && k.startsWith('sum') && boxes.sum0) || (k === 'selected' && boxes.chip) || box(e);
  canvas.onpointercancel();
  if (b.w < 10 || b.h < 10) return message('Draw a larger region.');
  if (k.startsWith('sum') && k !== 'sum0' && !boxes.sum0) return message('Capture the empty wager total first.');
  if (k === 'selected' && !boxes.chip) return message('Capture the unselected chip first.');
  if (['hit','stand','double','split','surrender','chip','spot','confirm','cancel'].includes(k)) {
    for (const [id, a] of Object.entries(boxes)) {
      if (id === k || !['hit','stand','double','split','surrender','chip','spot','confirm','cancel'].includes(id)) continue;
      const betting = key => ['chip','spot','confirm','cancel'].includes(key);
      if (betting(k) === betting(id) && b.x < a.x + a.w && a.x < b.x + b.w &&
          b.y < a.y + a.h && a.y < b.y + b.h) return message('Separate controls in the same phase cannot overlap.');
    }
  }
  if (k in regions.hands) {
    for (const [id, a] of Object.entries(boxes)) {
      if (id !== k && id in regions.hands && b.x < a.x + a.w && a.x < b.x + b.w &&
          b.y < a.y + a.h && a.y < b.y + b.h) return message('Hand regions cannot overlap.');
    }
  } else if (!(k in regions.numbers)) {
    const pixels = crop(b).data;
    if (!distinctive(pixels)) return message('Include a label or icon so the control can be distinguished.');
    for (const [id, data] of Object.entries(samples)) {
      if (id !== k && !(k in regions.markers) && !(id in regions.markers) && matches(data, pixels)) return message('Duplicate of ' + labels[id] + '. Check the capture.');
    }
    if (k === 'sum0' || k === 'chip') {
      for (const id of Object.keys(samples)) {
        if (k === 'sum0' ? id.startsWith('sum') && id !== k : id === 'selected') {
          delete boxes[id];
          delete samples[id];
          $('tile-' + id)?.remove();
        }
      }
    }
    samples[k] = pixels;
  }
  boxes[k] = b;
  const tile = document.createElement('button');
  tile.id = 'tile-' + k;
  tile.textContent = labels[k];
  tile.onclick = () => { $('target').value = k; $('target').onchange(); };
  const preview = document.createElement('canvas');
  preview.width = b.w;
  preview.height = b.h;
  preview.getContext('2d').putImageData(crop(b), 0, 0);
  tile.append(preview);
  if ($(tile.id)) $(tile.id).replaceWith(tile);
  else $('samples').append(tile);
  message(labels[k] + ' captured.');
  progress();
};

$('simulate').onclick = async () => {
  const s = settings();
  if (!s) return;
  try {
    const lines = [];
    for (const [player, dealer] of [[['T','6'],'T'], [['5','6'],'6'], [['A','7'],'9']]) {
      const counts = {};
      for (const rank of [dealer, ...player]) counts[rank] = (counts[rank] || 0) + 1;
      const score = await call('score', { counts, settings: s, dealer: [dealer], cards: player,
        seated: false, playAnyway: s.playAnyway, limit: s.limit });
      lines.push(player.join(' ') + ' vs ' + dealer + ' → ' + score.play.action);
    }
    const limits = new Limits(s, s.minimum * s.budget);
    setText('diagnostic', 'Simulation · ' + lines.join(' / ') + ' · ' +
      (limits.check(2 * s.minimum) || '1u plus a double fits the test budget.') + ' No live calibration tested.');
  } catch (err) { setText('diagnostic', err.message); }
};

function read() {
  const hands = {};
  for (const id of Object.keys(regions.hands)) {
    hands[id] = reader.read(crop(boxes[id]), cfg.light).map(mark => mark.rank);
  }
  const visible = new Set(Object.keys(samples).filter(k => matches(samples[k], crop(boxes[k]).data)));
  const numbers = {};
  for (const id of Object.keys(regions.numbers)) {
    const digits = reader.number(crop(boxes[id]), cfg.lightNumbers, id === 'balance' ? cfg.precision : 0);
    numbers[id] = digits == null ? null : Number(digits);
    if (id === 'balance' && digits != null) {
      numbers[id] = cfg.precision === 2 ? (digits.length >= 3 ? Number(digits) : null) : Number(digits) * 100;
    }
  }
  const { timer, ...stable } = numbers;
  return { hands, visible, numbers, key: JSON.stringify([hands, [...visible], stable]) };
}

if (!window.tableControl) {
  message('Launch npm run auto to open a controller paired with a dedicated browser.');
  form.inert = true;
} else {
  await casinoFolders(call, (library, previous) => {
    if (previous !== undefined && source) {
      resetSamples();
      $('calibrate').hidden = true;
      $('options').open = true;
    }
    activeHost = library.host;
    setText('host', activeHost);
    if (previous === activeHost) return;
    listProfiles(library);
    if (previous || library.profiles.length) {
      form.reset();
      resetSamples();
      $('calibrate').hidden = true;
      $('options').open = true;
      if (library.profiles.length === 1) {
        $('saved').value = '0';
        $('saved').onchange();
      }
    }
    modeHelp();
    if (activeHost) message('Active casino · ' + activeHost + '. Check the setup before capturing controls.');
  });
}
