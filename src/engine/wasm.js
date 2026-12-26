import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import compiler from 'assemblyscript/package.json' with { type: 'json' };

/** Compile the solver on first use and reuse its binary until the source or compiler changes. */
async function solverBinary() {
  const source = await readFile(new URL('./solver.ts', import.meta.url), 'utf8');
  const options = { optimizeLevel: 3, runtime: 'stub' };
  const id = createHash('sha256').update(JSON.stringify([compiler.version, options, source])).digest('hex');
  const cache = new URL('../../node_modules/.cache/blackjack/', import.meta.url);
  const file = new URL(id + '.wasm', cache);
  try { return await readFile(file); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }

  const { compileString } = await import('assemblyscript/asc');
  const { binary, error, stderr } = await compileString(source, options);
  if (error) throw new Error(stderr.toString(), { cause: error });
  const temp = new URL(randomUUID() + '.tmp', cache);
  try {
    await mkdir(cache, { recursive: true });
    await writeFile(temp, binary);
    await rename(temp, file);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {});
    console.warn('Engine compiled in memory. Failed to cache it:', err.message);
  }
  return binary;
}

const { instance } = await WebAssembly.instantiate(await solverBinary(), {
  env: { abort() { throw new Error('Invalid solver state'); } },
});
export default instance.exports;
