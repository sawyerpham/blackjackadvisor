import { rankTemplates } from './recognize.js';
import { decisionFor, phrases } from './buttons.js';

const invoke = window.__TAURI__.core.invoke;
let buffer;
export async function capture(clip = null) {
  const started = performance.now();
  const packet = new Uint8Array(await invoke('frame',{clip}).catch(e => { throw new Error(String(e)); }));
  const split = packet.indexOf(10);
  if (split < 1) throw new Error('Missing image header');
  const meta = JSON.parse(new TextDecoder().decode(packet.subarray(0,split)));
  if (meta.length !== packet.length - split - 1) throw new Error('Frame size mismatch');
  const image = await createImageBitmap(new Blob([packet.subarray(split+1)], {type:'image/png'}));
  return {...meta,image,transfer:Math.max(0,performance.now()-started-meta.capture)};
}

const dispatch = command => invoke('control', { command }).catch(reason => { throw new Error(String(reason)); });

/** Send only the selected rank strips to the native reader in a single local request. */
export async function readHands(regions, light, report) {
  const entries = Object.entries(regions);
  const size = entries.reduce((n,[, image]) => n + image.data.length + 9, 0);
  const packed = buffer?.length === size ? buffer : new Uint8Array(size);
  buffer = null;
  const header = new DataView(packed.buffer);
  let offset = 0;
  for (const [, image] of entries) {
    header.setUint32(offset, image.width, true);
    header.setUint32(offset + 4, image.height, true);
    packed[offset + 8] = Number(light);
    packed.set(image.data, offset + 9);
    offset += 9 + image.data.length;
  }
  const hands = await invoke('recognize', packed).catch(reason => { throw new Error(String(reason)); });
  buffer = packed;
  if (hands.length !== entries.length) throw new Error('Rank region mismatch.');
  report?.(Object.fromEntries(entries.map(([key], i) => [key,hands[i]])));
  return Object.fromEntries(entries.map(([key], i) => [key, hands[i].map(([rank])=>rank)]));
}

/** Read printed words from an image with the text recognizer built into the operating system. */
export async function readText(image) {
  const packed = new Uint8Array(image.data.length + 8);
  const header = new DataView(packed.buffer);
  header.setUint32(0, image.width, true);
  header.setUint32(4, image.height, true);
  packed.set(image.data, 8);
  return invoke('text', packed).catch(reason => { throw new Error(String(reason)); });
}

/** Verify the isolated table, native image processing, decision engine and planned controls without arming. */
async function selfTest() {
  const site = await dispatch({ op: 'site' });
  if (site.host !== 'practice.invalid') throw new Error('Expected isolated practice tab');
  // macOS suspends a hidden window about three seconds after it loads unless the app opts out. Outlast that here.
  for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 500));
  const { image:photo } = await capture();
  if (photo.width !== 960 || photo.height !== 640) throw new Error('Practice viewport size mismatch');
  const canvas = document.createElement('canvas');
  canvas.width = 350;
  canvas.height = 60;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(photo, 0, 0);
  photo.close();
  const small = await capture({x:20,y:10,width:220,height:90});
  if (small.image.width !== 220 || small.image.height !== 90) throw new Error('Region capture failed');
  small.image.close();
  const frame = ctx.getImageData(0, 0, 350, 60).data;
  if (!frame.some((v, i) => i % 4 === 0 && v < 64) || !frame.some((v, i) => i % 4 === 0 && v > 192)) {
    throw new Error('Blank practice capture');
  }
  for (const light of [true, false]) {
    ctx.fillStyle = light ? 'black' : 'white';
    ctx.fillRect(0,0,350,60);
    ctx.font = 'bold 24px Arial';
    ctx.fillStyle = light ? 'white' : 'black';
    ctx.fillText('A  8  8  10  K', 8, 38);
    const image = ctx.getImageData(0,0,350,60);
    const result = await readHands({ player: image, dealer: image }, light);
    if (result.player.join('') !== 'A88TK' || result.dealer.join('') !== 'A88TK') throw new Error(JSON.stringify(result));
  }
  ctx.fillStyle = '#263551';
  ctx.fillRect(0,0,350,60);
  ctx.font = 'bold 18px Arial';
  ctx.fillStyle = 'white';
  ['Hit','Stand','Double'].forEach((label, i) => ctx.fillText(label, 14 + i * 115, 36));
  let labels = '';
  // Windows without a text recognition language falls back to highlighting, so this is not a failure there.
  try { labels = phrases(await readText(ctx.getImageData(0,0,350,60))).map(p => decisionFor(p.text)).join(); }
  catch (error) { if (!error.message.includes('Install a Windows language')) throw error; }
  if (labels && labels !== 'hit,stand,double') throw new Error('Button names misread · ' + labels);
  const settings = { decks: 8, cut: 200, peek: 'ace', mode: 'full' };
  const stats = await dispatch({ op: 'score', counts: { 5: 1, 6: 2 }, settings, dealer: ['6'], cards: ['5','6'],
    seated: true, playAnyway: false, limit: 2 });
  if (stats.play.action !== 'double' || stats.rc !== 3 || stats.dealt !== 3) throw new Error('Invalid advice');
  const plan = { op: 'next', stats, session: { cfg: settings, phase: 'deal', placed: 1, shoe: {} },
    hands: { dealer: ['6'], player: ['5','6'] }, visible: ['double','stand','hit'] };
  if (await dispatch(plan) !== 'double') throw new Error('Decision not selected');
  plan.visible.push('queued');
  if (await dispatch(plan) !== null) throw new Error('Queued decision allowed');
}

async function showUpdate() {
  const [message, busy,automatic,notes] = await invoke('update_status').catch(() => ['', false]);
  const status = document.getElementById('updateStatus');
  status.textContent = message;
  status.hidden = !message;
  setText('version',message);
  setText('newNotes',notes || '');
  $('autoUpdate').checked = automatic !== false;
  $('checkUpdate').disabled = busy;
  if (busy) setTimeout(showUpdate, 2000);
}

export async function start() {
  try {
    const test = await invoke('initialize');
    await invoke('train', rankTemplates());
    window.tableControl = dispatch;
    if (!test) {
      const report = () => dispatch({op:'incident'}).catch(()=>{});
      window.addEventListener('error',report);
      window.addEventListener('unhandledrejection',report);
      $('checkUpdate').onclick = async () => {
        try { await invoke('check_updates'); await showUpdate(); }
        catch (error) { setText('version',String(error)); }
      };
      $('autoUpdate').onchange = async () => {
        try { await invoke('update_preference',{automatic:$('autoUpdate').checked}); }
        catch (error) { $('autoUpdate').checked = !$('autoUpdate').checked; setText('version',String(error)); }
      };
      void showUpdate();
    }
    if (test) {
      await selfTest();
      await invoke('checked', { error: '' });
    }
  } catch (err) {
    await invoke('checked', { error: String(err) });
    throw err;
  }
}
