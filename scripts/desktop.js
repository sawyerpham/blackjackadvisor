import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applePublisher, windowsPublisher } from './publisher.js';
import { chromium } from 'playwright';
import { ROOT, fromRoot } from '../bridge/paths.js';

const cwd = fromRoot('desktop');
const binary = 'blackjack-advisor' + (process.platform === 'win32' ? '.exe' : '');
const cargo = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const run = (command, args, dir = cwd) => execFileSync(command, args, { cwd: dir, stdio: 'inherit' });
/** Run a check. On GitHub, keep the end of its error output for the public failure note. */
function check(command, args, dir) {
  try { execFileSync(command, args, { cwd: dir, stdio: ['inherit','inherit', process.env.GITHUB_ACTIONS ? 'pipe' : 'inherit'] }); }
  catch (err) {
    if (!err.stderr) throw err;
    process.stderr.write(err.stderr);
    throw new Error(path.basename(args[0]) + ' failed · ' + (err.signal ?? err.status) + '\n' + String(err.stderr).trim().slice(-2500));
  }
}
const mode = process.argv[2];
if (process.env.GITHUB_ACTIONS) process.on('uncaughtExceptionMonitor', err => {
  console.log('::error::' + String(err.stack).replaceAll('%','%25').replaceAll('\n','%0A'));
});
const release = path.join(cwd, 'target', 'release');
const updates = path.join(release, 'updates');
const { version: appVersion } = JSON.parse(fs.readFileSync(path.join(cwd,'tauri.conf.json')));
const copy = (src, to) => fs.cpSync(src, to, { recursive: true, verbatimSymlinks: true });
run(fs.existsSync(cargo) ? cargo : 'cargo', ['build', '--locked', '--release', '--features', 'app']);
if (mode === 'build') {
  fs.mkdirSync(updates, { recursive: true });
  if (process.platform === 'win32') await buildWindows();
  else buildBundle();
}
else if (mode === 'test') {
  if (process.platform === 'win32') testShortcut(path.join(release, 'auto-stop.exe'));
  check(path.join(release, binary), ['--self-test'], cwd);
  for (const file of fs.readdirSync(fromRoot('test')).filter(file => file.endsWith('.test.js')).sort()) {
    check(process.execPath, ['test/' + file], ROOT);
  }
} else run(path.join(release, binary), []);

function stageBridge(bridge) {
  for (const file of ['bridge','ui/state.js','ui/guards.js','node_modules/playwright','node_modules/playwright-core']) {
    copy(fromRoot(file), path.join(bridge, file));
  }
  fs.writeFileSync(path.join(bridge,'package.json'), '{"type":"module"}');
}

/** Download the license for the packaged Node version, waiting out brief network failures. */
async function nodeLicense(version) {
  let reason;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 3000 * 2 ** attempt));
    try {
      const reply = await fetch('https://raw.githubusercontent.com/nodejs/node/' + version + '/LICENSE', { signal: AbortSignal.timeout(20000) });
      if (reply.ok) return await reply.text();
      reason = reply.status;
    } catch (err) { reason = err.message; }
  }
  throw new Error('Cannot include Node license for ' + version + ' · ' + reason);
}

function stageRuntime(bridge, node, chrome) {
  const dir = path.join(bridge, 'runtime');
  const version = execFileSync(node, ['-v'], { encoding: 'utf8' }).trim();
  const { version: playwright } = JSON.parse(fs.readFileSync(fromRoot('node_modules/playwright/package.json')));
  const marker = path.join(cwd, 'runtime/runtime-id.txt');
  if (fs.readFileSync(marker,'utf8').trim() !== 'node' + version.slice(1) + '-playwright' + playwright) {
    throw new Error('Update desktop/runtime/runtime-id.txt to match the packaged dependencies.');
  }
  copy(node, path.join(dir, path.basename(node)));
  copy(chrome, path.join(dir, process.platform === 'win32' ? 'chromium' : path.basename(chrome)));
  copy(marker, path.join(dir, 'runtime-id.txt'));
  return dir;
}

/** Windows can briefly hold files open after a program exits, so retry before giving up. */
async function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { return fs.renameSync(from, to); }
    catch (err) {
      if (attempt === 40 || !['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

function checkPackage(exe, stage) {
  execFileSync(exe, ['--self-test'], {
    cwd: stage, stdio: ['ignore', 'inherit', 'pipe'], env: { ...process.env, BJ_TEST_RUNTIME: path.join(stage, 'test-data') },
  });
}

function testShortcut(file) {
  const result = execFileSync(file, ['--self-test'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  if (!/^READY\r?\nSTOP\s*$/.test(result)) throw new Error('Emergency stop test failed');
}

/** Bundle a pinned Windows runtime, the isolated browser and the shortcut helper in a per-user installer. */
async function buildWindows() {
  if (process.arch !== 'x64') throw new Error('Use x64 Node to build the Windows installer.');
  const publisher = windowsPublisher(run,process.env.BJ_CERT_THUMBPRINT);
  const runtime = path.join(cwd, 'runtime/windows');
  run(process.execPath, [process.env.npm_execpath, 'ci', '--ignore-scripts'], runtime);
  const chrome = chromium.executablePath();
  if (!fs.existsSync(chrome)) run(process.execPath, [fromRoot('node_modules/playwright/cli.js'), 'install','chromium']);
  if (path.basename(chrome) !== 'chrome.exe') throw new Error('Unexpected Chromium install layout.');
  const stage = fs.mkdtempSync(path.join(cwd, 'target', 'installer-'));
  const bridge = path.join(stage, 'bridge');
  try {
    stageBridge(bridge);
    const dir = stageRuntime(bridge, path.join(runtime, 'node_modules/node-win-x64/bin/node.exe'), path.dirname(chrome));
    const version = execFileSync(path.join(dir, 'node.exe'), ['-v'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(dir, 'NODE-LICENSE'), await nodeLicense(version));
    copy(path.join(release, 'auto-stop.exe'), path.join(bridge, 'auto-stop.exe'));
    publisher?.sign(path.join(bridge,'auto-stop.exe'));
    copy(path.join(release, binary), path.join(stage, binary));
    const files = fs.readdirSync(bridge, { recursive: true }).filter(file => fs.statSync(path.join(bridge, file)).isFile());
    fs.writeFileSync(path.join(release, 'bridge-files.json'), JSON.stringify(files.map(file => ({
      file, size: fs.statSync(path.join(bridge, file)).size,
    }))));
    testShortcut(path.join(bridge, 'auto-stop.exe'));
    checkPackage(path.join(stage, binary), stage);
    const resources = { [path.relative(cwd,bridge).replaceAll('\\','/') + '/']: 'bridge/' };
    function installer(name) {
      run(process.execPath, [fromRoot('node_modules/@tauri-apps/cli/tauri.js'), 'bundle', '--ci',
        '--bundles', 'nsis', '--features', 'app', '--config', JSON.stringify({ bundle: { resources,windows:publisher?.config } })]);
      const nsis = path.join(release, 'bundle/nsis');
      const files = fs.readdirSync(nsis).filter(file => file.endsWith('_' + appVersion + '_x64-setup.exe'));
      if (files.length !== 1) throw new Error('Expected one installer for ' + appVersion);
      publisher?.verify(path.join(nsis,files[0]));
      copy(path.join(nsis, files[0]), path.join(updates, name));
    }
    await move(dir, path.join(stage, 'runtime'));
    checkPackage(path.join(stage, binary), stage);
    installer('Update-Windows-x64.exe');
    await move(path.join(stage, 'runtime'), dir);
    installer('Blackjack-Advisor-Windows-x64-setup.exe');
  } finally { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 10 }); }
}

/** Package and verify the local Apple Silicon application without copying account data or the user's configuration. */
function buildBundle() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Bundling currently supports Apple Silicon Macs.');
  const publisher = applePublisher(run,process.env.BJ_APPLE_IDENTITY,process.env.BJ_NOTARY_PROFILE);
  const runtime = path.join(cwd, 'runtime/macos/node_modules/node-bin-darwin-arm64');
  if (!fs.existsSync(path.join(runtime, 'bin/node'))) run('npm', ['ci','--ignore-scripts'], path.join(cwd,'runtime/macos'));
  if (!fs.existsSync(chromium.executablePath())) run(process.execPath, [fromRoot('node_modules/playwright/cli.js'), 'install','chromium']);
  const output = path.join(release, 'bundle/macos');
  fs.mkdirSync(output, { recursive: true });
  const stage = fs.mkdtempSync(path.join(output, '.stage-'));
  const name = 'Blackjack Advisor.app';
  const app = path.join(stage, name);
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  const bridge = path.join(resources, 'bridge');
  const exe = path.join(contents, 'MacOS', binary);
  try {
    copy(path.join(release, binary), exe);
    stageBridge(bridge);
    run('swiftc', [fromRoot('desktop/macos/auto-stop.swift'), '-o', path.join(bridge, 'auto-stop')]);
    const chrome = path.resolve(chromium.executablePath(), '../../..');
    if (!chrome.endsWith('/Google Chrome for Testing.app')) throw new Error('Unexpected Chromium install layout.');
    const dir = stageRuntime(bridge, path.join(runtime, 'bin/node'), chrome);
    copy(path.join(runtime, 'LICENSE'), path.join(dir, 'NODE-LICENSE'));
    const icons = path.join(stage,'Advisor.iconset');
    fs.mkdirSync(icons);
    for (const size of [16,32,128,256,512]) {
      for (const scale of [1,2]) {
        const file = path.join(icons, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png');
        execFileSync('sips', ['-Z', String(size * scale), 'icons/icon.png', '--out', file], { cwd });
      }
    }
    run('iconutil', ['-c','icns', icons, '-o', path.join(resources, 'Advisor.icns')]);
    fs.writeFileSync(path.join(contents,'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>blackjack-advisor</string>
<key>CFBundleIdentifier</key><string>local.blackjackadvisor.desktop</string>
<key>CFBundleName</key><string>Blackjack Advisor</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${appVersion}</string>
<key>CFBundleVersion</key><string>${appVersion}</string>
<key>CFBundleIconFile</key><string>Advisor</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`);
    publisher?.prepare(bridge);
    function archive(file) {
      if (publisher) publisher.notarize(app,stage);
      else run('codesign', ['--force','--sign','-',app]);
      run('codesign', ['--verify','--strict',app]);
      checkPackage(exe, stage);
      execFileSync('/usr/bin/tar', ['-czf', path.join(updates, file), '-C', stage, name], {
        env: { ...process.env, COPYFILE_DISABLE: '1' },
      });
    }
    archive('Blackjack-Advisor-arm64.app.tar.gz');
    if (publisher) run('ditto',[app,path.join(stage,'signed.app')]);
    fs.renameSync(dir, path.join(stage, 'runtime'));
    archive('Update-macOS-arm64.app.tar.gz');
    if (publisher) {
      fs.renameSync(app,path.join(stage,'compact.app'));
      fs.renameSync(path.join(stage,'signed.app'),app);
    } else {
      fs.renameSync(path.join(stage, 'runtime'), dir);
      run('codesign', ['--force','--sign','-',app]);
    }
    run('codesign', ['--verify','--strict',app]);
    const dest = path.join(output,name);
    if (fs.existsSync(dest)) fs.renameSync(dest,path.join(stage,'previous.app'));
    try { fs.renameSync(app,dest); }
    catch (error) {
      if (fs.existsSync(path.join(stage,'previous.app'))) fs.renameSync(path.join(stage,'previous.app'), dest);
      throw error;
    }
    console.log('Ready · ' + dest);
  } finally { fs.rmSync(stage, { recursive: true }); }
}
