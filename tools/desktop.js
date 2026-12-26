import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { ROOT, fromRoot } from '../src/util/paths.js';

const cwd = fromRoot('desktop');
const binary = 'blackjack-advisor' + (process.platform === 'win32' ? '.exe' : '');
const cargo = path.join(os.homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const run = (command, args, dir = cwd) => execFileSync(command, args, { cwd: dir, stdio: 'inherit' });
const mode = process.argv[2];
const release = path.join(cwd, 'target', 'release');
const copy = (src, to) => fs.cpSync(src, to, { recursive: true, verbatimSymlinks: true });
run(fs.existsSync(cargo) ? cargo : 'cargo', ['build', '--locked', '--release', '--features', 'app']);
if (mode === 'build') {
  if (process.platform === 'win32') await buildWindows();
  else buildBundle();
}
else if (mode === 'test') {
  if (process.platform === 'win32') testShortcut(path.join(release, 'auto-stop.exe'));
  run(path.join(release, binary), ['--self-test']);
  run(process.execPath, ['test/native-table.js'], ROOT);
  run(process.execPath, ['test/engine-public.js', '--native'], ROOT);
  run(process.execPath, ['test/engine-parity.js', '--native', '--full'], ROOT);
} else run(path.join(release, binary), []);

function stageBridge(bridge) {
  for (const file of ['tools/table-bridge.js','tools/stop-shortcut.js','src','ui/auto-state.js','ui/auto-guards.js','node_modules/playwright','node_modules/playwright-core']) {
    copy(fromRoot(file), path.join(bridge, file));
  }
  fs.writeFileSync(path.join(bridge,'package.json'), '{"type":"module"}');
}

function testShortcut(file) {
  const result = execFileSync(file, ['--self-test'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  if (!/^READY\r?\nSTOP\s*$/.test(result)) throw new Error('Emergency stop test failed');
}

/** Bundle a pinned Windows runtime, the isolated browser and the shortcut helper in a per-user installer. */
async function buildWindows() {
  if (process.arch !== 'x64') throw new Error('Use x64 Node to build the Windows installer.');
  const runtime = path.join(cwd, 'runtime-win');
  run(process.execPath, [process.env.npm_execpath, 'ci', '--ignore-scripts'], runtime);
  const chrome = chromium.executablePath();
  if (!fs.existsSync(chrome)) run(process.execPath, [fromRoot('node_modules/playwright/cli.js'), 'install','chromium']);
  if (path.basename(chrome) !== 'chrome.exe') throw new Error('Unexpected Chromium install layout.');
  const stage = fs.mkdtempSync(path.join(cwd, 'target', 'installer-'));
  const bridge = path.join(stage, 'bridge');
  try {
    stageBridge(bridge);
    copy(path.join(runtime, 'node_modules/node-win-x64/bin/node.exe'), path.join(bridge, 'node.exe'));
    const version = execFileSync(path.join(bridge, 'node.exe'), ['-v'], { encoding: 'utf8' }).trim();
    const license = await fetch('https://raw.githubusercontent.com/nodejs/node/' + version + '/LICENSE');
    if (!license.ok) throw new Error('Cannot include Node license for ' + version);
    fs.writeFileSync(path.join(bridge, 'NODE-LICENSE'), await license.text());
    copy(path.dirname(chrome), path.join(bridge, 'chromium'));
    copy(path.join(release, 'auto-stop.exe'), path.join(bridge, 'auto-stop.exe'));
    copy(path.join(release, binary), path.join(stage, binary));
    const files = fs.readdirSync(bridge, { recursive: true }).filter(file => fs.statSync(path.join(bridge, file)).isFile());
    fs.writeFileSync(path.join(release, 'bridge-files.json'), JSON.stringify(files.map(file => ({
      file, size: fs.statSync(path.join(bridge, file)).size,
    }))));
    testShortcut(path.join(bridge, 'auto-stop.exe'));
    run(path.join(stage, binary), ['--self-test'], stage);
    const resources = { [path.relative(cwd,bridge).replaceAll('\\','/') + '/']: 'bridge/' };
    run(process.execPath, [fromRoot('node_modules/@tauri-apps/cli/tauri.js'), 'bundle', '--ci',
      '--bundles', 'nsis', '--features', 'app', '--config', JSON.stringify({ bundle: { resources } })]);
  } finally { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 10 }); }
}

/** Package and verify the local Apple Silicon application without copying account data or the user's configuration. */
function buildBundle() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Bundling currently supports Apple Silicon Macs.');
  const runtime = path.join(cwd, 'runtime/node_modules/node-bin-darwin-arm64');
  if (!fs.existsSync(path.join(runtime, 'bin/node'))) run('npm', ['ci','--ignore-scripts'], path.join(cwd,'runtime'));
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
    copy(path.join(runtime, 'bin/node'), path.join(bridge, 'node'));
    copy(path.join(runtime, 'LICENSE'), path.join(bridge,'NODE-LICENSE'));
    stageBridge(bridge);
    run('swiftc', [fromRoot('tools/auto-stop.swift'), '-o', path.join(bridge, 'auto-stop')]);
    const chrome = path.resolve(chromium.executablePath(), '../../..');
    if (!chrome.endsWith('/Google Chrome for Testing.app')) throw new Error('Unexpected Chromium install layout.');
    copy(chrome, path.join(bridge, path.basename(chrome)));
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
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleIconFile</key><string>Advisor</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>`);
    run('codesign', ['--force','--sign','-',app]);
    run('codesign', ['--verify','--strict',app]);
    run(exe, ['--self-test']);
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
