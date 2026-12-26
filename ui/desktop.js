import { rankTemplates } from './recognize.js';

const invoke = window.__TAURI__.core.invoke;
const dispatch = command => invoke('control', { command }).catch(reason => { throw new Error(String(reason)); });

/** Send only the selected rank strips to the native reader in a single local request. */
export async function readHands(regions, light) {
  const entries = Object.entries(regions);
  const packed = new Uint8Array(entries.reduce((n,[, image]) => n + image.data.length + 9, 0));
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
  if (hands.length !== entries.length) throw new Error('Rank region mismatch.');
  return Object.fromEntries(entries.map(([key], i) => [key, hands[i]]));
}

/** Verify the isolated table, native image processing, decision engine and planned controls without arming. */
async function selfTest() {
  const site = await dispatch({ op: 'site' });
  if (site.host !== 'practice.invalid') throw new Error('Expected isolated practice tab');
  const shot = await dispatch({ op: 'frame' });
  if (!shot.png.startsWith('iVBOR')) throw new Error('Failed table capture');
  const photo = new Image();
  photo.src = 'data:image/png;base64,' + shot.png;
  await photo.decode();
  if (photo.width !== 960 || photo.height !== 640) throw new Error('Practice viewport size mismatch');
  const canvas = document.createElement('canvas');
  canvas.width = 350;
  canvas.height = 60;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(photo, 0, 0);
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
  const [message, busy] = await invoke('update_status').catch(() => ['', false]);
  const status = document.getElementById('updateStatus');
  status.textContent = message;
  status.hidden = !message;
  if (busy) setTimeout(showUpdate, 2000);
}

export async function start() {
  try {
    const test = await invoke('initialize');
    await invoke('train', rankTemplates());
    window.tableControl = dispatch;
    if (!test) void showUpdate();
    if (test) {
      await selfTest();
      await invoke('checked', { error: '' });
    }
  } catch (err) {
    await invoke('checked', { error: String(err) });
    throw err;
  }
}
