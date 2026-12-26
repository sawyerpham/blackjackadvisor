import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const binary = fileURLToPath(new URL('../desktop/target/release/compare' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));

export function compareNative(cases) {
  const { results, ms } = JSON.parse(execFileSync(binary, [], {
    input: JSON.stringify(cases.map(c => c.position)), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  }));
  assert.equal(results.length, cases.length);
  let worst = 0;
  for (const [i, actual] of results.entries()) {
    const { expected, position } = cases[i];
    const label = JSON.stringify(position);
    assert.equal(actual.best, expected.best, label);
    assert.equal(actual.isBlackjack, expected.isBlackjack, label);
    assert.deepEqual(Object.keys(actual.ev).sort(), Object.keys(expected.ev).sort(), label);
    for (const [key, value] of Object.entries(expected.ev)) {
      const gap = Math.abs(actual.ev[key] - value);
      assert.ok(gap < 1e-12, key + ' differs by ' + gap + ' for ' + label);
      worst = Math.max(worst, gap);
    }
  }
  console.log(`PASS — Rust ${results.length} positions, worst difference ${worst.toExponential(2)}, ${ms.toFixed(1)} ms.`);
}
