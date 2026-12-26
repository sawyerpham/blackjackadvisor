import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fromRoot } from './paths.js';

/** Register a process-scoped emergency stop and report availability to the paired controller. */
export function stopShortcut(kill, status) {
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'darwin') return;
  const keys = windows ? 'Ctrl + Alt + Shift + X' : 'Control + Option + Command + X';
  const helper = process.env.BJ_STOP || (windows ? fromRoot('desktop','target','release','auto-stop.exe') : '');
  const args = helper ? [] : [fromRoot('desktop','macos','auto-stop.swift')];
  status('Checking system stop shortcut…');
  const child = spawn(helper || 'swift', args, { windowsHide: true, stdio: ['pipe','pipe','inherit'] });
  let verified = false, pulse = 0;
  const unavailable = () => {
    verified = false;
    kill('shortcut');
    status('System stop unavailable · Auto disabled');
  };
  child.healthy = () => verified && Date.now() - pulse < 3000;
  child.on('error', unavailable);
  child.on('exit', unavailable);
  createInterface({ input: child.stdout }).on('line', text => {
    if (text === 'PULSE') { pulse = Date.now(); return; }
    if (text === 'SUSPEND') {
      verified = false;
      kill('suspend');
    }
    if (text === 'READY' || text === 'SUSPEND') status('Test system stop before Auto · press ' + keys);
    if (text === 'STOP') {
      kill();
      verified = true;
      pulse = Date.now();
      status('System stop verified · ' + keys);
    }
  });
  return child;
}
