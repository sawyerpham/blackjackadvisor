import { workspace } from './workspace.js';
import { modes, live, decisions, guardTargets, checkReading, splitStatus, Acknowledgement, Limits } from './guards.js';
import { casinoFolders, endings } from './history.js';
import { createNumberReader } from './recognize.js';
import { capture, readHands, readText, start } from './desktop.js';
import { AutoSession, display, targets, matches, distinctive, overlaps } from './state.js';
import { ButtonFinder } from './buttons.js';

const form = $('config'), canvas = $('frame'), context = canvas.getContext('2d', { willReadFrequently: true });
const readNumber = createNumberReader();
let request, approved, armedAt, cfg, regions, labels, source, drag, session, run = 0, armed = false, latest;
let savedLayout, rawHands, changes = {}, correctionRevision = 0;
let boxes = {}, samples = {}, profiles = [], activeHost = '';
let finder = new ButtonFinder([]), settled;
/** List the play buttons left for the text reader. Highlighting one by hand always takes priority. */
const automatic = () => finder.available ? finder.keys.filter(k => !boxes[k]) : [];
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
  for (const k of ['decks', 'maxSplits', 'limit', 'rounds', 'budget', 'others', 'cut', 'timeout', 'freeze', 'precision', 'streak', 'minutes', 'seconds']) s[k] = Number(s[k]);
  if (s.mode === 'manual') {
    Object.assign(s, { limit: 1, minimum: 1, budget: 0, rounds: 0, cut: s.decks * 52 - 13 });
  }
  s.spot = s.workflow === 'spot';
  for (const k of ['minimum','dailyCap','weeklyCap','maxBet','floor','profit','loss','drawdown']) {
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
  const european = form.elements.peek.value === 'european';
  form.elements.lateSurrender.disabled = european;
  if (european) form.elements.lateSurrender.checked = false;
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
  savedLayout = null;
  $('reuse').disabled = $('saveLayout').disabled = $('validate').disabled = true;
  setText('validation','');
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
  finder = new ButtonFinder(decisions.filter(k => k in regions.buttons));
  $('target').replaceChildren(...Object.entries(labels).map(([id, name]) => new Option(name, id)));
  $('options').open = false;
  $('calibrate').hidden = false;
  progress();
  message('Freeze the table view, then highlight each requested item.' +
    (finder.keys.length ? ' Play buttons are found by name when they appear.' : ''));
};

function progress() {
  const named = automatic();
  const needed = Object.keys(labels).filter(k => !named.includes(k));
  const next = needed.find(k => !boxes[k]);
  for (const option of $('target').options) {
    option.textContent = labels[option.value] + (named.includes(option.value) ? ' · found by name' : '');
  }
  $('watch').disabled = !!next;
  $('saveLayout').disabled = $('validate').disabled = !!next;
  setText('progress', needed.filter(k => boxes[k]).length + ' / ' + needed.length);
  setText('named', !finder.keys.length ? '' : !finder.available ? 'The text reader is unavailable, so highlight the play buttons by hand.'
    : named.length ? named.map(k => labels[k]).join(', ') + ' · found by name during your turn. Confirm each one the first time it appears. Highlight one by hand if its name is not recognized.' : '');
  setText('health', next ? 'Missing · ' + labels[next] : 'Everything highlighted · waiting for a stable reading.');
  if (next) $('target').value = next;
  $('target').onchange();
  if (!next) message('Ready. Watch only from the first betting window of a newly shuffled shoe.');
}
$('target').onchange = () => {
  const k = $('target').value;
  const suggested = suggestion(k);
  $('reuse').disabled = !suggested;
  $('selection').hidden = !suggested;
  if (suggested) outline(suggested);
  setText('hint', k.startsWith('sum') ? (boxes.sum0 ? 'Freeze the view with the new amount showing, then click it to reuse the empty total region.' : 'Frame the empty wager total with room for every amount.')
    : k === 'selected' ? 'Freeze the view with the chip selected, then click it to reuse the chip region.'
    : k === 'open' ? 'Use a stable label visible only during betting. Exclude countdown digits.'
    : k === 'spot' ? 'Choose a fixed part of the clickable spot that stays visible as chips stack.'
    : k in regions.numbers ? 'Frame digits only with padding, no currency symbol or label. Use a fixed decimal format.'
    : k in regions.markers ? 'Select a distinctive, stable label. The table name, stakes and seat markers must stay visible throughout play.'
    : automatic().includes(k) ? 'Nothing to do. This button is found by name. Draw a box only to override that.'
    : k in regions.hands ? 'Keep totals, suit symbols and neighboring seats outside the rank strip.'
    : 'Draw a tight box around the enabled control or indicator. Include distinctive text or artwork.');
};
$('clear').onclick = async () => {
  resetSamples();
  finder.answers = {};
  progress();
  message('Highlights and button answers cleared.');
  await saveAnswers();
};

async function saveAnswers() {
  try { await call('buttons', { host: activeHost, name: cfg.name, answers: finder.answers }); }
  catch { setText('validation', 'Could not save the button answers. They last until the app closes.'); }
}

/** Find named play buttons in the current view. A frozen view reports each one without waiting for movement to end. */
async function findButtons(frozen = false) {
  const keys = automatic();
  if (!keys.length) return { found: {}, questions: [] };
  const started = performance.now();
  const lines = await readText(context.getImageData(0, 0, canvas.width, canvas.height));
  measure('Button text', performance.now() - started);
  return finder.scan(lines, canvas, crop, { keys, frozen, avoid: Object.keys(regions.hands).map(k => boxes[k]).filter(Boolean) });
}

/** Show the button and ask whether it is the named decision. Closing the dialog leaves it undecided. */
async function confirmButton(question) {
  const { key, box, picture } = question;
  const owner = finder;
  const reply = await ask('Is this the ' + labels[key] + ' button, lit up and ready to press?\nAnswer No if it is dimmed or is not a button.', { picture, box });
  if (!reply || owner !== finder) return;
  finder.answer(question, reply === 'yes');
  log((reply === 'yes' ? 'Confirmed ' : 'Rejected ') + labels[key] + ' button');
  await saveAnswers();
}

/** Copy the button with its surroundings before the next frame replaces them. */
function photograph(question) {
  const { box } = question;
  const x = Math.max(0, box.x - 2 * box.h), y = Math.max(0, box.y - Math.round(1.5 * box.h));
  const right = Math.min(canvas.width, box.x + box.w + 2 * box.h), bottom = Math.min(canvas.height, box.y + box.h + Math.round(1.5 * box.h));
  return { ...question, box: { ...box, x: box.x - x, y: box.y - y }, picture: crop({ x, y, w: right - x, h: bottom - y }) };
}

const timings = {};
function measure(metric, ms) {
  const readings = timings[metric] ??= [];
  readings.push(ms);
  if (readings.length > 90) readings.shift();
}
function renderTimings(shot) {
  const rows = Object.entries(timings).map(([key,values]) => {
    const sorted = values.toSorted((a,b) => a-b);
    const at = n => sorted[Math.floor(n * sorted.length)].toFixed(1);
    return key + ' ' + at(0.5) + ' / ' + at(0.95) + ' ms (' + values.length + ')';
  });
  setText('perf', rows.join(' · ') + ' · Bridge CPU ' + shot.cpu.toFixed(1) + '% of one core · RSS ' +
    (shot.memory / 1048576).toFixed(0) + ' MiB · PNG ' + Math.ceil(shot.length / 1024) + ' KiB');
}
function bounds() {
  const list = Object.values(boxes);
  const x = Math.min(...list.map(b=>b.x)), y = Math.min(...list.map(b=>b.y));
  return {x,y,width:Math.max(...list.map(b=>b.x+b.w))-x,height:Math.max(...list.map(b=>b.y+b.h))-y};
}
async function frame() {
  const shot = await capture(session && !automatic().length ? bounds() : null);
  const {image,clip} = shot;
  try {
    if (shot.host !== activeHost) throw new Error('Casino changed. Check the active setup.');
    if (source && (shot.generation !== source.generation || shot.size !== source.size || shot.host !== source.host)) {
      throw new Error('Navigation, scrolling or resize detected. Verify all regions again.');
    }
    if (!source) source = { generation: shot.generation, size: shot.size, host: shot.host };
    const [w,h] = shot.size.split(',').map(Number);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (image.width !== (clip?.width ?? w) || image.height !== (clip?.height ?? h)) throw new Error('Capture scale changed.');
    context.drawImage(image,clip?.x ?? 0,clip?.y ?? 0);
    measure('Capture',shot.capture);
    measure('Transfer + decode',shot.transfer);
    renderTimings(shot);
  } finally { image.close(); }
  setText('host', shot.host);
  return { ...info(shot), reason: shot.reason };
}

$('capture').onclick = async () => {
  $('capture').disabled = $('watch').disabled = true;
  try {
    await frame();
    $('stage').hidden = false;
    savedLayout = await call('regions',{host:activeHost,name:cfg.name});
    if (!Object.keys(finder.answers).length) finder.load(await call('buttons',{host:activeHost,name:cfg.name}));
    $('target').onchange();
    if (savedLayout) setText('validation','Saved layout found. Verify each outline on this frozen view or redraw it.');
    message('View frozen. Choose an item and drag a box around it.');
    try {
      const { questions } = await findButtons(true);
      for (const question of questions.map(photograph)) await confirmButton(question);
    } catch (err) {
      finder.available = false;
      setText('validation', err.message);
    }
    progress();
  } catch (err) { message(err.message); }
  finally {
    $('capture').disabled = false;
    $('watch').disabled = !Object.keys(labels).every(k => boxes[k] || automatic().includes(k));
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
function suggestion(id) {
  if (!savedLayout || !$('frame').width || $('stage').hidden) return;
  const b = savedLayout.boxes[id];
  if (!b) return;
  const sx = canvas.width/savedLayout.width, sy = canvas.height/savedLayout.height;
  return {x: Math.round(b.x*sx), y:Math.round(b.y*sy), w:Math.round(b.w*sx), h:Math.round(b.h*sy)};
}
$('saveLayout').onclick = async () => {
  try {
    savedLayout = await call('regions',{host:activeHost,name:cfg.name,layout:{width:canvas.width,height:canvas.height,boxes}});
    setText('validation','Region positions saved for ' + cfg.name + '. No pixels saved.');
    $('target').onchange();
  } catch (e) { setText('validation',e.message); }
};
$('reuse').onclick = () => {
  const b = suggestion($('target').value);
  if (b) mark(b);
};
canvas.onpointermove = e => { if (drag) outline(box(e)); };
function outline(b) {
  $('selection').hidden = false;
  Object.assign($('selection').style, {
    left: b.x / canvas.width * 100 + '%', top: b.y / canvas.height * 100 + '%',
    width: b.w / canvas.width * 100 + '%', height: b.h / canvas.height * 100 + '%',
  });
};
canvas.onpointercancel = () => { drag = null; $('selection').hidden = true; };
canvas.onpointerup = e => {
  if (!drag) return;
  mark(box(e));
};
function mark(candidate) {
  const k = $('target').value;
  const b = (k !== 'sum0' && k.startsWith('sum') && boxes.sum0) || (k === 'selected' && boxes.chip) || candidate;
  canvas.onpointercancel();
  if (b.x+b.w > canvas.width || b.y+b.h > canvas.height) return message('Region lies outside this table. Redraw it.');
  if (b.w < 10 || b.h < 10) return message('Draw a larger region.');
  if (k.startsWith('sum') && k !== 'sum0' && !boxes.sum0) return message('Highlight the empty wager total first.');
  if (k === 'selected' && !boxes.chip) return message('Highlight the unselected chip first.');
  if (['hit','stand','double','split','surrender','chip','spot','confirm','cancel'].includes(k)) {
    for (const [id, a] of Object.entries(boxes)) {
      if (id === k || !['hit','stand','double','split','surrender','chip','spot','confirm','cancel'].includes(id)) continue;
      const betting = key => ['chip','spot','confirm','cancel'].includes(key);
      if (betting(k) === betting(id) && overlaps(a, b)) return message('Separate controls in the same phase cannot overlap.');
    }
  }
  if (k in regions.hands) {
    for (const [id, a] of Object.entries(boxes)) {
      if (id !== k && id in regions.hands && overlaps(a, b)) return message('Hand regions cannot overlap.');
    }
  } else if (!(k in regions.numbers)) {
    const pixels = crop(b).data;
    if (!distinctive(pixels)) return message('Include a label or icon so the control can be distinguished.');
    for (const [id, data] of Object.entries(samples)) {
      if (id !== k && !(k in regions.markers) && !(id in regions.markers) && matches(data, pixels)) return message('Duplicate of ' + labels[id] + '. Check the highlighted area.');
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
  message(labels[k] + ' highlighted.');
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

async function read() {
  const crops = Object.entries(regions.hands).map(([id]) => [id, crop(boxes[id])]);
  const hands = await readHands(Object.fromEntries(crops), cfg.light, scores => {
    const rows = Object.entries(scores).filter(([,list])=>list.length).map(([id,list]) =>
      regions.hands[id] + ' ' + list.map(([rank,value])=>rankLabel(rank)+' '+value+'%').join('  '));
    setText('confidence',rows.length ? 'Template match · ' + rows.join(' / ') : '');
  });
  rawHands = structuredClone(hands);
  for (const [seat,change] of Object.entries(changes)) {
    if (hands[seat]?.slice(0,change.raw.length).join('') === change.raw && hands[seat].length) {
      hands[seat] = [...change.ranks,...hands[seat].slice(change.raw.length)];
    } else delete changes[seat];
  }
  const visible = new Set(Object.keys(samples).filter(k => matches(samples[k], crop(boxes[k]).data)));
  const numbers = {};
  for (const id of Object.keys(regions.numbers)) {
    const digits = readNumber(crop(boxes[id]), cfg.lightNumbers, id === 'balance' ? cfg.precision : 0);
    numbers[id] = digits == null ? null : Number(digits);
    if (id === 'balance' && digits != null) {
      numbers[id] = cfg.precision === 2 ? (digits.length >= 3 ? Number(digits) : null) : Number(digits) * 100;
    }
  }
  const { timer, ...stable } = numbers;
  // Buttons found by name are checked for movement on their own, so an answer never makes the table look unsteady.
  const key = JSON.stringify([hands, [...visible], stable, correctionRevision]);
  let found = {}, questions = [];
  if (session && key !== settled) finder.restart();
  else if (session && automatic().length) {
    if (visible.has('open')) {
      // Play buttons lit during betting mean the table was misread, so check where they last appeared.
      for (const k of automatic()) {
        const last = finder.last[k];
        if (last && matches(last.pixels, crop(last.box).data)) visible.add(k);
      }
    } else if (hands.dealer.length === 1 && hands.player.length > 1) {
      ({ found, questions } = await findButtons());
      for (const k of Object.keys(found)) visible.add(k);
    }
  }
  settled = key;
  return { hands, visible, numbers, found, questions, key };
}

async function validateLayout() {
  await frame();
  const {hands,visible,numbers} = await read();
  const issues = [];
  for (const [key,b] of Object.entries(boxes)) {
    if (b.x+b.w>canvas.width || b.y+b.h>canvas.height) issues.push(labels[key]+' outside view');
    if (hands[key]?.length) issues.push(labels[key]+' must be clear');
    if (['identity','stakes','open','sum0'].includes(key) && !visible.has(key)) issues.push(labels[key]+' changed or absent');
    if (key === 'balance' && numbers.balance == null) issues.push(labels[key]+' unreadable');
  }
  if (live(cfg.mode)) {
    const issue = checkReading(cfg,{hands,visible,numbers});
    if (issue) issues.push(issue);
  }
  const summary = issues.join(' · ') || 'Ready · cleared hands and opening controls verified. Inactive controls are checked when visible.';
  setText('validation',summary);
  if (issues.length) throw new Error(summary);
}
$('validate').onclick = async () => {
  try { await validateLayout(); }
  catch (e) { setText('validation',e.message); }
};
$('correct').onclick = () => {
  if (cfg.mode !== 'manual' || armed || !session || !rawHands) return;
  try {
    const seat = $('seatName').value, raw = rawHands[seat].join('');
    if (!raw) throw new Error('Select a visible hand.');
    const ranks = $('ranks').value.toUpperCase().replaceAll('10','T').replace(/[ ,]/g,'').split('');
    if (!ranks.length) throw new Error('Enter the complete hand.');
    session.shoe.correct(seat,ranks);
    changes[seat] = {raw,ranks};
    correctionRevision++;
    renderPlay(null);
    setText('correctionStatus','Corrected ' + labels[seat] + ' · ' + ranks.join(' '));
  } catch (e) { setText('correctionStatus',e.message); }
};
function stop(reason, code) {
  changes = {};
  rawHands = null;
  $('correction').hidden = true;
  setText('confidence','');
  request = approved = null;
  $('approve').hidden = true;
  run++;
  armed = false;
  session = latest = null;
  if ($('verify').open) $('verify').close();
  finder.reset();
  settled = null;
  call('stop', { reason: code }).catch(() => setText('historyError', 'Could not finalize history. Check the table and storage.'));
  setText('phase', 'OFF');
  $('halt').disabled = $('start').disabled = $('undo').disabled = true;
  $('watch').disabled = false;
  $('calibrate').hidden = $('options').hidden = false;
  $('stage').hidden = true;
  canvas.width = 0;
  renderPlay(null);
  const explanation = [new Date().toLocaleTimeString(), endings[code], reason].filter(Boolean).join(' · ');
  message(explanation);
  log(reason);
}
$('halt').onclick = () => stop('Auto stopped. Check outstanding wagers manually.', 'manual');
window.addEventListener('keydown', e => { if (session && e.key === 'Escape') $('halt').click(); });
window.addEventListener('pagehide', () => { if (session) $('halt').click(); });

// Holds the unanswered question until its reply is read, which is slightly after the dialog closes.
let asking;
/** Ask one question and return yes, no or an empty string if it was dismissed or the session ended. */
async function ask(text, detail) {
  const dialog = $('verify');
  const token = run;
  while (asking) await asking;
  if (token !== run) return '';
  setText('question', text);
  setText('verifyTitle', detail ? 'Check a button' : 'Confirm table action');
  setText('decline', detail ? 'No' : 'Go back');
  setText('accept', detail ? 'Yes' : 'Confirm');
  const view = $('picture');
  view.hidden = !detail;
  if (detail) {
    const { picture, box } = detail;
    view.width = picture.width;
    view.height = picture.height;
    const brush = view.getContext('2d');
    brush.putImageData(picture, 0, 0);
    brush.strokeStyle = '#75e4b1';
    brush.lineWidth = 2;
    brush.strokeRect(box.x - 3, box.y - 3, box.w + 6, box.h + 6);
  }
  dialog.returnValue = '';
  dialog.showModal();
  asking = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  await asking;
  asking = null;
  return token === run ? dialog.returnValue : '';
}
const verify = async text => await ask(text) === 'yes';

$('watch').onclick = async () => {
  if (!await verify('Start a fresh shoe? Confirm that betting is open, the bet is zero, all seats are covered and no cards have been dealt since the shuffle.')) return;
  try { await validateLayout(); }
  catch (err) { message(err.message); return; }
  session = new AutoSession(cfg);
  finder.reset();
  settled = null;
  $('correction').hidden = cfg.mode !== 'manual';
  $('seatName').replaceChildren(...Object.entries(regions.hands).map(([key,label])=>new Option(label,key)));
  $('seatName').value = 'player';
  setText('correctionStatus','');
  modeHelp();
  setText('risk', '');
  $('halt').disabled = false;
  $('calibrate').hidden = $('options').hidden = true;
  $('watch').disabled = true;
  setText('phase', 'WATCH ONLY');
  setText('stats', '');
  setText('hands', '');
  message('Checking the empty table…');
  tick(++run);
};

$('start').onclick = async () => {
  if (!latest || !session || armed || $('start').disabled || cfg.mode === 'manual') return;
  const shadow = cfg.mode === 'shadow';
  if (!shadow && !await verify(modes[cfg.mode] + ' on ' + source.host + '?\n' + cfg.name + ' · ' +
      cfg.currency + ' · 1u = ' + display(cfg.minimum) + ' · opening cap ' + cfg.limit + 'u\nCheck balance ' +
      display(latest.balance) + ' and table labels. Up to ' + cfg.rounds + ' hands and ' +
      display(cfg.budget * cfg.minimum) + ' in planned wagers. Misreads can spend real money.')) return;
  if (!session || $('start').disabled || armed) return;
  const token = run;
  try {
    await call('arm', { ...latest, settings: cfg, boxes, round: session.shoe.rounds + 1 });
    if (run !== token) return;
    armed = true;
    armedAt = Date.now();
    $('start').disabled = true;
    setText('phase', modes[cfg.mode] + (shadow ? ' · NO CLICKS' : ' · ON'));
    log(shadow ? 'Shadow recording started.' : 'Clicks enabled.');
  } catch (err) { if (run === token) stop(err.message); }
};

$('approve').onclick = async () => {
  const item = request;
  if (!armed || !item) return;
  $('approve').hidden = true;
  try {
    await call('approve', item);
    if (request === item) approved = item.id;
  } catch (err) { if (armed) stop(err.message); }
};

function approvalNeeded(round, step) {
  if (cfg.mode !== 'semi') return false;
  const extra = ['split','double'].includes(step.key);
  if (!extra && (session.placed || !step.goal)) return false;
  const id = [round, extra ? step.key : 'opening', step.goal || step.length].join('/');
  if (approved === id) return false;
  if (request?.id !== id) {
    request = { round, step, id };
    $('approve').textContent = 'Approve ' + (extra ? step.key : 'opening') + ' · ' +
      display((extra ? session.placed : step.goal) * cfg.minimum);
    $('approve').hidden = false;
  }
  return true;
}

let cancelRequested = false;
$('undo').onclick = async () => {
  if (session && armed && await verify('Click the calibrated cancel / undo control once, then stop? Verify any remaining amount yourself.')) {
    cancelRequested = true;
    $('undo').disabled = true;
  }
};

function displayTable(hands, stats) {
  const stamp = JSON.stringify(hands);
  if ($('hands').dataset.stamp !== stamp || !$('hands').children.length) {
    $('hands').dataset.stamp = stamp;
    $('hands').replaceChildren(...Object.entries(hands).map(([k,ranks])=>{
      const cell = document.createElement('div');
      const name = setText(document.createElement('small'), regions.hands[k].split(' ·')[0]);
      cell.append(name,setText(document.createElement('strong'),ranks.map(rankLabel).join(' ') || '—'));
      return cell;
    }));
  }
  const counts = `${stats.dealt}/${cfg.decks * 52} dealt · RC ${stats.rc} · TC ${stats.tc.toFixed(1)} · Est. edge ${(100 * stats.edge).toFixed(2)}%`;
  const bet = ` · ${stats.action} · ${stats.units}u (${display(stats.units * cfg.minimum)}) · Used ${session.committed}/${cfg.budget}u`;
  setText('stats', counts + (cfg.mode === 'manual' ? '' : bet));
  renderPlay(stats.play);
}

/**
 * Read and score stable frames for the active run token until the user stops or the table
 * becomes unreliable.
 */
async function tick(token) {
  let revision = correctionRevision;
  let previous, scoreKey, stats, pending, uncertain = 0, lastTime = Date.now(), stableAt = lastTime;
  let dealStarted;
  let shadowUnits = 0, shadowRound = 0;
  let changedAt = lastTime, lastView, manualUnits, lastNote, lastShadow, splitAt;
  const ack = new Acknowledgement(cfg.timeout);
  cancelRequested = false;
  function note(text, data = {}) {
    if (!armed || token !== run || text === lastNote && !data.misread) return;
    lastNote = text;
    call('note', { text, data: { ...data, round: session.shoe.rounds + 1 } })
      .catch(() => { if (token === run) stop('Cannot write diagnostics. Check history storage.'); });
  }
  function hold(text) {
    message(text);
    note(text);
  }
  while (token === run) {
    try {
      const wasArmed = armed;
      const shot = await frame();
      if (token !== run) return;
      if (wasArmed && armed && shot.reason) return stop('Auto off. Check the table before reactivating.', shot.reason);
      if (Date.now() - lastTime > 4000) throw new Error('Capture gap. Count stopped.');
      lastTime = Date.now();
      if (lastTime - stableAt > 4000) throw new Error('No stable reading for four seconds.');
      const reading = performance.now();
      const snapshot = await read();
      measure('Recognition',performance.now()-reading);
      if (token !== run) return;
      const { hands, visible, numbers, key, found, questions } = snapshot;
      if (questions.length && !asking) void confirmButton(photograph(questions[0]));
      const open = visible.has('open'), clicking = live(cfg.mode);
      const view = key + '/' + numbers.timer;
      if (view !== lastView) { changedAt = lastTime; lastView = view; }
      if (armed && clicking && lastTime - Math.max(changedAt, armedAt) >= cfg.freeze * 1000) {
        note('Frozen readings');
        return stop('Table readings frozen. Check the connection.', 'timeout');
      }
      if (splitAt) {
        const status = splitStatus(visible);
        if (status.startsWith('Split') && lastTime - splitAt < cfg.timeout * 1000) {
          message('Split sent · manual control. Checking the active highlight.');
          await new Promise(r => setTimeout(r, 200));
          continue;
        }
        note(status);
        return stop(status + '. Play both hands manually.', 'split');
      }
      latest = { ...shot, balance: numbers.balance };
      const issue = clicking ? checkReading(cfg, snapshot) : null;
      const sums = [...visible].filter(k => k.startsWith('sum'));
      const amount = sums.length === 1 ? Number(sums[0].slice(3)) : null;
      if (revision !== correctionRevision) {
        revision = correctionRevision;
        scoreKey = previous = pending = stats = null;
      }
      const missing = key.includes('?');
      const looking = !open && hands.dealer.length === 1 && hands.player.length > 1
        ? automatic().filter(k => ['hit','stand'].includes(k) && !visible.has(k)) : [];
      if (armed) {
        const readings = Object.fromEntries(Object.entries(hands).map(([seat,cards])=>[seat,cards.includes('?')]));
        await call('quality',{readings});
        if (token !== run) return;
      }
      setText('health', missing ? 'Check ranks · ' + Object.keys(hands).filter(k => hands[k].includes('?')).join(', ')
        : issue || (clicking ? 'Labels matched · Balance ' + display(numbers.balance) +
          (cfg.seconds ? ' · Timer ' + (numbers.timer ?? 'unreadable') : '') +
          (looking.length ? ' · Looking for ' + looking.map(k => labels[k]).join(' and ') : '') : 'Read only · ' + modes[cfg.mode]));
      if (!armed) $('start').disabled = true;
      $('undo').disabled = !armed || !cfg.cancel || !session.placed || !open || !visible.has('cancel');
      if (visible.has('shuffle')) return stop('Shuffle detected. Watch the next fresh shoe.', 'shuffle');
      if (missing) {
        previous = null;
        renderPlay(null);
        message('Uncertain rank. Holding clicks.');
        if (!uncertain) note('Uncertain rank', { misread: true });
        if (cfg.mode === 'manual') {
          stableAt = lastTime;
          message('Uncertain hand. Correct the visible ranks to continue.');
        } else if (++uncertain >= 3) return stop('Uncertain cards. Count stopped.', 'uncertain');
      } else if (previous !== key) {
        uncertain = 0;
        previous = key;
        renderPlay(null);
        message('Checking table…');
      } else {
        stableAt = lastTime;
        if (armed && issue) {
          note(issue, { misread: true });
          return stop(issue, 'layout');
        }
        if (!session.shoe.started && clicking && amount !== 0) throw new Error('Verify an empty wager before starting.');
        const before = session.shoe.rounds;
        session.observe(hands, visible);
        const round = session.shoe.rounds + 1;
        if (armed && !open && !dealStarted && Object.values(hands).some(h=>h.length)) dealStarted = lastTime;
        if (before !== session.shoe.rounds) {
          if (dealStarted) note('Round cleared',{roundMs:lastTime-dealStarted});
          dealStarted = null;
          approved = request = manualUnits = null;
          if (cfg.mode === 'shadow') session.seated = shadowUnits > 0;
          $('approve').hidden = true;
        }
        const dealt = Object.values(session.shoe.counts).reduce((a,b) => a + b, 0);
        if (armed && clicking && cfg.shoeCounter && numbers.dealt !== dealt) {
          note('Shoe counter mismatch · possible shuffle or missed card', { misread: true });
          return stop('Shoe counter mismatch. Verify the shuffle and cards.', 'uncertain');
        }
        if (armed && cfg.mode === 'play' && open) {
          manualUnits = amount;
          session.entry = stats;
          session.openCounts = { ...session.shoe.counts };
        }
        let adopted;
        if (armed && cfg.mode === 'play' && !open && !session.placed && manualUnits && hands.player.length >= 2) {
          session.placed = session.goal = adopted = manualUnits;
          session.committed += manualUnits;
          session.roundsBet++;
          session.phase = 'deal';
        }
        if (armed && cfg.mode === 'play' && !open && !session.placed && hands.player.length >= 2) {
          return stop('Your opening wager could not be verified. Play manually.', 'amount');
        }
        const cacheKey = JSON.stringify([round, hands, session.seated]);
        if (cacheKey !== scoreKey) {
          scoreKey = cacheKey;
          stats = null;
          const scoring = performance.now();
          pending = call('score', { counts: session.shoe.counts, settings: cfg, dealer: hands.dealer,
            cards: hands.player, seated: session.seated, playAnyway: cfg.playAnyway, limit: cfg.limit });
          const job = pending;
          job.then(result => {
            measure('Solver',performance.now()-scoring);
            if (run === token && pending === job) stats = result;
          }).catch(err => { if (run === token && pending === job) stop(err.message); });
          note('Cards · ' + Object.entries(hands).map(([k,v]) => k + ' ' + v.join('')).join(' / '),
            { hands, dealt });
        }
        let waiting;
        if (armed && clicking) {
          const result = await call('observe', { ...shot, round, hands, visible: [...visible], numbers, found,
            observed: session.shoe.hands, manualUnits: adopted, stats: session.entry || {}, counts: session.openCounts || session.shoe.counts,
            units: adopted || (open && amount === session.placed ? amount : null) });
          if (token !== run) return;
          setText('risk', 'Session net ' + display(result.net) + ' · Wagered ' + display(result.used) +
            ' · Elapsed ' + Math.floor((lastTime - armedAt) / 1000) + 's');
          if (result.limit) { note(result.limit); return stop(result.limit, 'limit'); }
          if (sums.length > 1 && open) return stop('Ambiguous wager display.', 'amount');
          if (open && cfg.mode !== 'play' && amount != null && amount !== session.placed &&
              !(ack.pending?.add && amount === session.placed - 1)) return stop('Unexpected wager change. Manual control.', 'takeover');
          waiting = ack.read(snapshot);
        }
        if (!stats) {
          message('Evaluating the table…');
          await new Promise(resolve => setTimeout(resolve, 120));
          continue;
        }
        displayTable(hands, stats);
        if (!armed) {
          $('start').disabled = !open || (clicking && (amount !== 0 || !!issue || (cfg.shoeCounter && numbers.dealt !== dealt))) || session.shoe.clearing;
          message(issue || (cfg.mode === 'manual' ? 'Manual advice · clicks disabled.' : 'Watch only · ' + stats.action));
        } else if (cfg.mode === 'shadow') {
          if (open && shadowRound !== round) {
            shadowRound = round;
            shadowUnits = stats.dealt >= cfg.cut || session.roundsBet >= cfg.rounds ||
              session.committed + 2 * stats.units > cfg.budget ? 0 : stats.units;
            if (shadowUnits) session.roundsBet++;
            session.committed += shadowUnits;
          }
          const forecast = open ? 'Would wager ' + display(shadowUnits * cfg.minimum) + ' · ' +
            (shadowUnits !== stats.units ? 'Session limit' : stats.why)
            : stats.play?.action ? 'Would ' + stats.play.action : 'Observing the deal';
          const id = round + '/' + forecast + '/' + hands.player.join('');
          if (id !== lastShadow) {
            note(forecast, { hypothetical: true, hands, units: open ? shadowUnits : undefined, dealt: stats.dealt });
            lastShadow = id;
          }
          message('Shadow · ' + forecast);
        } else if (asking) {
          hold('Waiting for your confirmation.');
        } else if (waiting && !cancelRequested) {
          hold(waiting);
        } else {
          const step = cancelRequested ? { key: 'cancel' } : session.inspect({ ...snapshot, stats });
          if (step.key && !cancelRequested) {
            const key = await call('next', { session, visible: [...visible], hands, stats });
            if (token !== run) return;
            if (key !== step.key) return stop('Rust and controller decisions differ. Check the table manually.', 'uncertain');
          }
          if (step.stop) { note(step.stop); return stop(step.stop, session.phase === 'amount' ? 'amount' : 'limit'); }
          if (step.key) {
            if (cancelRequested && !(session.placed && open && visible.has('cancel'))) throw new Error('Cancel no longer available.');
            if (!visible.has(step.key)) throw new Error('Control unavailable.');
            if (cfg.seconds && (numbers.timer == null || numbers.timer < cfg.seconds)) {
              note('Timer below minimum');
              return stop('Too little time to act. Manual control.', 'timeout');
            }
            if (approvalNeeded(round, step)) {
              hold('Waiting for your approval. You can play manually.');
            } else {
              if (step.length) step.timing = visible.has('seat') ? 'active seat' :
                visible.has('early') ? 'early choice' : 'enabled controls';
              await call('click', { ...shot, step, round, stats, counts: session.shoe.counts });
              if (token !== run) return;
              log('Clicked ' + labels[step.key]);
              if (step.next !== 'select') approved = request = null;
              $('approve').hidden = true;
              if (step.key === 'cancel') return stop('Cancel clicked once. Check the remaining wager.', 'cancel');
              const finish = session.accept(step);
              if (finish && cfg.splitCheck) splitAt = Date.now();
              else if (finish) return stop(finish, 'split');
              ack.sent(step, session.placed);
              previous = null;
            }
          } else {
            session.accept(step);
            hold(step.wait || 'Watching the table…');
          }
        }
      }
      await new Promise(resolve => setTimeout(resolve, 220));
    } catch (err) {
      if (token === run) {
        const timeout = err.message.includes('timed out');
        note(timeout ? 'Missing action acknowledgement' : 'Observation or action failed', { failed: true });
        stop(err.message, timeout ? 'timeout' : 'interrupted');
      }
      return;
    }
  }
}

$('practice').onclick = async () => {
  try { await call('practice'); }
  catch (error) { message(error.message); }
};
message('Connecting to the table window…');
try {
  await start();
  workspace();
  message('Table connected. Open your game in the separate window and finish arranging it before capture.');
} catch (err) {
  form.inert = true;
  message('Desktop unavailable · ' + String(err));
  throw err;
}
await casinoFolders(call, (library, previous) => {
  if (previous !== undefined && source) {
    if (session) stop('Table changed. Check outstanding wagers and recalibrate.');
    resetSamples();
    $('calibrate').hidden = true;
    $('options').open = true;
  }
  activeHost = library.host;
  $('practice').hidden = !!activeHost;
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
  if (activeHost === 'practice.invalid' && !library.profiles.length) {
    form.elements.name.value = 'Offline practice';
    form.elements.others.value = '1';
    form.elements.mode.value = 'manual';
    modeHelp();
    message('Practice · Use setup, freeze the table view and confirm each outlined region. Watch the fresh shoe before dealing.');
  } else if (activeHost) message('Active casino · ' + activeHost + '. Check the setup before capturing controls.');
});
