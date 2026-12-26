import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fromRoot } from '../bridge/paths.js';

const binary = fromRoot('desktop/target/release/compare' + (process.platform === 'win32' ? '.exe' : ''));
const run = (args, input) => JSON.parse(execFileSync(binary, args, {
  input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
}));

/** Evaluate positions in Rust and return the results with the total solving time. */
export const solve = positions => run([], positions);

/** Score table readings and plan the next controls in Rust. */
export const table = (reads, steps = []) => run(['--table'], [reads, steps]);

/** Keep one Rust process open for a controller test, including rank recognition. */
export function serve() {
  const child = spawn(binary, ['--serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let queue = Promise.resolve();
  return {
    request(command, bytes = Buffer.alloc(0)) {
      const reply = queue.then(async () => {
        child.stdin.write(JSON.stringify({ ...command, size: bytes.length }) + '\n');
        if (bytes.length) child.stdin.write(bytes);
        const { value, done } = await lines.next();
        if (done) throw new Error('Rust test process closed');
        const { error, result } = JSON.parse(value);
        if (error) throw new Error(error);
        return result;
      });
      queue = reply.catch(() => {});
      return reply;
    },
    async close() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, 'exit');
    },
  };
}
