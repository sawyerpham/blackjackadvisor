import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fromRoot } from '../bridge/paths.js';

const REPO = 'https://github.com/sawyerpham/blackjackadvisor';
const [dir, tag] = process.argv.slice(2);
if (!dir || !tag) throw new Error('Usage: node scripts/release.js <package directory> <tag>');
const read = file => fs.readFileSync(fromRoot(file), 'utf8');
const { version, plugins } = JSON.parse(read('desktop/tauri.conf.json'));
const crate = read('desktop/Cargo.toml').match(/^version = "(.+)"$/m)[1];
for (const found of [tag.replace(/^v/, ''), JSON.parse(read('package.json')).version, crate]) {
  if (found !== version) throw new Error('Version mismatch: ' + found + ' and ' + version);
}

// Installed apps look for these filenames. Keep them in step with release_url in desktop/src/updates.rs.
const runtime = read('desktop/runtime/runtime-id.txt').trim();
const packages = {
  'darwin-aarch64': 'Blackjack-Advisor-arm64.app.tar.gz',
  ['darwin-aarch64-' + runtime]: 'Update-macOS-arm64.app.tar.gz',
  'windows-x86_64': 'Blackjack-Advisor-Windows-x64-setup.exe',
  ['windows-x86_64-' + runtime]: 'Update-Windows-x64.exe',
};

const lines = text => Buffer.from(text, 'base64').toString().split('\n');
const publicKey = Buffer.from(lines(plugins.updater.pubkey)[1], 'base64');
const key = createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey.subarray(10)]),
  format: 'der', type: 'spki',
});

/** Check a minisign signature against the key that installed apps trust, including the signed version. */
function check(file, signature) {
  const [, encoded, comment, global] = lines(signature);
  const packet = Buffer.from(encoded, 'base64');
  const trusted = comment.slice('trusted comment: '.length);
  const digest = createHash('blake2b512').update(fs.readFileSync(file)).digest();
  if (packet.subarray(0, 2).toString() !== 'ED'
    || !packet.subarray(2, 10).equals(publicKey.subarray(2, 10))
    || !verify(null, digest, key, packet.subarray(10))
    || !verify(null, Buffer.concat([packet.subarray(10), Buffer.from(trusted)]), key, Buffer.from(global, 'base64'))
    || !trusted.split('\t').includes('version:' + version)) throw new Error('Invalid signature for ' + file);
}

const platforms = {};
for (const [target, name] of Object.entries(packages)) {
  const file = path.resolve(dir, name);
  execFileSync(process.execPath, [fromRoot('node_modules/@tauri-apps/cli/tauri.js'), 'signer', 'sign', '--app-version', version, file],
    { stdio: ['ignore', 'ignore', 'inherit'], env: { TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '', ...process.env } });
  const signature = fs.readFileSync(file + '.sig', 'utf8').trim();
  check(file, signature);
  fs.rmSync(file + '.sig');
  platforms[target] = { url: REPO + '/releases/download/' + tag + '/' + name, signature };
}
fs.writeFileSync(path.join(dir, 'latest.json'),
  JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2) + '\n');
console.log('Signed ' + Object.keys(platforms).length + ' packages for ' + version);
