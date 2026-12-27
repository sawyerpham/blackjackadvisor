import { report } from './reports.js';
import { archive,crash } from './archive.js';
import { carryOver } from './budget.js';
import { AutoHistory, casinoHost } from './history.js';
import { AutoSafety, claimClicks, approvalId } from './safety.js';

/**
 * Forward trusted table input and offline events to the stop handler so manual actions take
 * priority.
 */
function listenForTakeover() {
  const report = type => window.stopAutomation(type).catch(() => {});
  addEventListener('pointerdown', e => { if (e.isTrusted) report('pointer'); }, true);
  addEventListener('keydown', e => { if (e.isTrusted) report(e.key === 'Escape' ? 'kill' : 'key'); }, true);
  addEventListener('offline', () => report('offline'));
}

/**
 * Bind the safety state and history to one table for the private desktop pipe. A click is refused once its
 * frame is older than the freshness limit in milliseconds. Only tests on shared build machines raise it.
 */
export async function tableTransport(table, directory, healthy = () => true, freshness = 650) {
  const history = new AutoHistory(directory);
  const site = () => table.isClosed() ? '' : casinoHost(table.url());
  let generation = 0, serial = 0, last, safety, release, pendingPointer, reason, allowInput = false;
  let storageError = false, arming = false, armToken = 0;
  let baseline = process.cpuUsage(), sampled = performance.now();
  let lastObservation = 0, lastPulse = Date.now();
  function interlock(now = Date.now()) {
    if (now < lastPulse || now - lastPulse > 2200) return 'suspend';
    if (!healthy()) return 'shortcut';
    if (now - lastObservation > 4500) return 'watchdog';
  }
  const watchdog = setInterval(() => {
    const reason = safety && interlock();
    if (reason) stop(reason);
    lastPulse = Date.now();
  }, 400);
  watchdog.unref();
  table.once('close', () => clearInterval(watchdog));
  function stop(code, changed = false) {
    armToken++;
    if (changed) generation++;
    if (history.session || safety || arming) reason = code;
    pendingPointer?.resolve(false);
    safety = pendingPointer = last = null;
    allowInput = false;
    release?.();
    release = null;
    try { history.close(code); }
    catch {
      storageError = true;
      console.error('Could not finalize Auto history. Check disk space and permissions.');
    }
  }
  await table.exposeBinding('stopAutomation', (_, type) => {
    if (!safety && !arming) return;
    if (type === 'pointer' && pendingPointer) {
      pendingPointer.resolve(true);
      pendingPointer = null;
      return;
    }
    if (type === 'offline' || type === 'kill' || !allowInput) {
      stop(type === 'offline' ? 'offline' : type === 'kill' ? 'kill' : 'takeover');
    }
  });
  await table.addInitScript(listenForTakeover);
  await Promise.all(table.frames().map(f => f.evaluate(listenForTakeover)));
  table.on('framenavigated', f => { if (f === table.mainFrame()) stop('navigation', true); });
  table.on('close', () => stop('closed', true));
  table.on('crash', () => { crash(directory,'table'); stop('crash', true); });
  table.once('close', () => history.dispose());
  table.on('popup', () => { if (safety) stop('popup'); });
  table.on('framedetached', () => { if (safety) stop('layout'); });

  async function geometry(target = null) {
    const state = await table.evaluate(target => {
      const el = target && document.elementFromPoint(target.x, target.y);
      return {
        blocked: !!target && (!el || !!el.closest(':disabled,[aria-disabled="true"],[inert]') ||
          getComputedStyle(el).cursor === 'not-allowed'),
        size: [innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio, visualViewport?.scale].join(','),
        visible: document.visibilityState === 'visible', online: navigator.onLine,
        modal: !!document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])'),
      };
    }, target);
    if (state.blocked) throw new Error('Target disabled or obscured.');
    if (!state.visible) throw new Error('Bring the table tab to the front.');
    if (!state.online || (state.modal && safety)) throw new Error('Offline or unexpected dialog.');
    return state.size;
  }

  async function dispatch(command) {
    const host = site(), op = command.op;
    if (op === 'site') return { host, generation, revision: history.revision, storageError, reason };
    if (op === 'incident') {
      crash(directory,'controller');
      if (safety || arming) stop('crash');
      return;
    }
    if (op === 'report') {
      if (safety) throw new Error('Stop Auto to generate a report.');
      return report(history,command.host,command.filters);
    }
    if (op === 'quality') {
      if (!history.report) return;
      const quality = history.report.quality ??= {};
      for (const [key,miss] of Object.entries(command.readings)) {
        if (!/^(player|dealer|other[1-6])$/.test(key)) continue;
        const q = quality[key] ??= {reads:0,missed:0};
        q.reads++;
        if (miss) q.missed++;
      }
      return;
    }
    if (op === 'archive') {
      if (command.action === 'list') return archive(history,command.host,'list');
      const unlock = await claimClicks();
      try { return await archive(history,command.host,command.action,command.file); }
      finally { unlock(); }
    }
    if (op === 'library') return history.library(host);
    if (op === 'regions') {
      if (host !== command.host) throw new Error('Active casino changed.');
      const layout = history.layout(host,command.name,command.layout);
      if (layout || host !== 'practice.invalid') return layout;
      return table.evaluate(() => {
        const boxes = {};
        for (const [key,id] of Object.entries({dealer:'dealer',player:'player',other1:'other',open:'state'})) {
          const {x,y,width,height} = document.getElementById(id).getBoundingClientRect();
          boxes[key] = {x:Math.floor(x),y:Math.floor(y),w:Math.floor(width),h:key==='open'?Math.floor(height):38};
        }
        return {width:innerWidth,height:innerHeight,boxes};
      });
    }
    if (op === 'buttons') {
      if (host !== command.host) throw new Error('Active casino changed.');
      return history.buttons(host,command.name,command.answers);
    }
    if (op === 'review') {
      const releaseReview = await claimClicks();
      try { return history.review(command.host, command.betId); }
      finally { releaseReview(); }
    }
    if (op === 'history') return history.page(command.host, command.page,command.search);
    if (op === 'sessions') return history.sessions(command.host, command.page,command.search);
    if (op === 'save') {
      if (history.session || host !== command.host) throw new Error('Table changed. Check the active casino.');
      return history.save(host, command.settings);
    }
    if (op === 'stop') {
      const code = ['manual','cancel','split','shuffle','amount','uncertain','limit','timeout','layout','takeover','kill']
        .includes(command.reason) ? command.reason : 'interrupted';
      stop(code);
      return;
    }
    if (op === 'note' && history.session) {
      try { history.note(command.text.slice(0, 200), command.data); }
      catch (e) { stop('storage'); throw e; }
      return;
    }
    const epoch = generation;
    if (!host) throw new Error('Open the game in the dedicated table window first.');
    if (op === 'frame') {
      const start = performance.now();
      const size = await geometry();
      const {clip} = command;
      if (clip && !['x','y','width','height'].every(k => Number.isInteger(clip[k]) && clip[k] >= 0 && clip[k] <= 16384)) throw new Error('Invalid capture area.');
      const [width,height,x,y] = size.split(',').map(Number);
      const region = clip && !x && !y && clip.x + clip.width <= width && clip.y + clip.height <= height ? clip : undefined;
      const image = await table.screenshot({ type: 'png', scale: 'css', timeout: 3000,clip:region });
      const after = await geometry();
      if (epoch !== generation || size !== after) throw new Error('Table changed during capture.');
      last = { id: ++serial, generation, size, time: Date.now() };
      const end = performance.now(), usage = process.cpuUsage(baseline);
      const cpu = (usage.user + usage.system) / Math.max(1,end - sampled) / 10;
      baseline = process.cpuUsage();
      sampled = end;
      return { id: serial, generation, size, host, reason, clip:region, capture:end-start,
        cpu, memory: process.memoryUsage.rss(), image };
    }
    if (storageError) throw new Error('Check history storage and restart Auto.');
    if (op === 'approve' && safety?.cfg.mode === 'semi') {
      safety.approved = approvalId(command.round, command.step);
      return;
    }
    if (command.generation !== generation || !last || (op !== 'arm' && command.id !== last.id)) {
      throw new Error('Table changed. Capture again.');
    }
    if (op === 'arm') {
      if (arming || history.session) throw new Error('Already armed.');
      arming = true;
      const token = ++armToken;
      try {
        if (command.settings.mode !== 'shadow') {
          if (!healthy()) throw new Error('Test the system stop shortcut before enabling Auto.');
          const guard = new AutoSafety(command.settings, command.boxes, command.balance, command.round);
          const unlock = await claimClicks();
          if (armToken !== token) { unlock(); throw new Error('Table changed during activation.'); }
          release = unlock;
          carryOver(history.store(host), guard.limits);
          lastObservation = Date.now();
          safety = guard;
          allowInput = guard.cfg.mode === 'play';
        }
        history.arm(host, command.settings);
        reason = null;
      } catch (err) { stop('interrupted'); throw err; }
      finally { arming = false; }
      return;
    }
    if (!safety) throw new Error('Auto is off.');
    const failure = interlock();
    if (failure) {
      stop(failure);
      throw new Error('Auto stopped · ' + failure);
    }
    if (op === 'observe') {
      lastObservation = Date.now();
      try {
        const result = safety.observe(command);
        const { mode } = safety.cfg;
        allowInput = (mode === 'play' && command.visible.includes('open')) ||
          (mode === 'bet' && !command.visible.includes('open'));
        if (mode === 'play' && command.manualUnits && !history.bet) {
          history.prepare({ ...command, step: { key: 'manual', goal: command.manualUnits, add: command.manualUnits } });
        }
        history.observe({ ...command, hands: command.observed, result });
        if (result) history.note('Balance reconciled', { result, round: command.round - 1 });
        const limit = safety.limits.check();
        return { limit, result, net: safety.limits.last - safety.limits.start, used: safety.limits.used };
      } catch (err) {
        try { history.note('Table or balance verification failed', { failed: true }); }
        finally { stop('verification'); }
        throw err;
      }
    }
    if (op !== 'click') throw new Error('Unknown action.');
    const current = last, guard = safety;
    last = null;
    try {
      const { x, y } = guard.authorize(command);
      const [width, height] = current.size.split(',').map(Number);
      if (x < 0 || x >= width || y < 0 || y >= height || current.size !== await geometry({ x, y }) ||
          epoch !== generation || safety !== guard || Date.now() - current.time > freshness) {
        throw new Error('Stale or invalid click. Check the table.');
      }
      const sent = history.prepare(command);
      if (interlock() || Date.now() - current.time > freshness) throw new Error('History write delayed click. Check the table.');
      const pointer = Promise.withResolvers();
      pendingPointer = pointer;
      const timeout = setTimeout(() => pointer.resolve(false), 1000);
      try {
        await table.mouse.click(x, y);
        if (guard !== safety) return;
        sent();
        if (!await pointer.promise) throw new Error('No pointer acknowledgement. Check the table manually.');
      } finally {
        clearTimeout(timeout);
        if (pendingPointer === pointer) pendingPointer = null;
      }
      if (guard !== safety) return;
      history.note('Clicked ' + command.step.key + (command.step.timing ? ' · ' + command.step.timing : ''), { round: command.round, click: true });
      await table.mouse.move(1, 1);
    } catch (err) {
      if (safety === guard) {
        try { history.note('Click stopped', { failed: true }); }
        finally { stop('interrupted'); }
      }
      throw err;
    }
  }
  return { dispatch, kill: (code = 'kill') => { if (safety || arming || (code === 'kill' && history.session)) stop(code); } };
}
