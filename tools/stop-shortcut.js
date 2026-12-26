import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fromRoot } from '../src/util/paths.js';

/** Register a process-scoped emergency stop and report availability to the paired controller. */
export function stopShortcut(kill, status) {
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'darwin') return;
  const keys = windows ? 'Ctrl + Alt + Shift + X' : 'Control + Option + Command + X';
  const helper = process.env.BJ_STOP || (windows ? fromRoot('desktop','target','release','auto-stop.exe') : '');
  const args = helper ? [] : [fromRoot('tools','auto-stop.swift')];
  status('Checking system stop shortcut…');
  const child = spawn(helper || 'swift', args, { windowsHide: true, stdio: ['pipe','pipe','inherit'] });
  const unavailable = () => status('System shortcut unavailable. Use Stop or Esc in either window.');
  child.on('error', unavailable);
  child.on('exit', unavailable);
  createInterface({ input: child.stdout }).on('line', text => {
    if (text === 'READY') status('System stop · ' + keys);
    if (text === 'STOP') kill();
  });
  return child;
}
