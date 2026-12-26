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
run(fs.existsSync(cargo) ? cargo : 'cargo', ['build', '--locked', '--release', '--features', 'app']);
if (mode === 'build') buildBundle();
else if (mode === 'test') {
  run(path.join(release, binary), ['--self-test']);
  run(process.execPath, ['test/native-table.js'], ROOT);
  run(process.execPath, ['test/engine-public.js', '--native'], ROOT);
  run(process.execPath, ['test/engine-parity.js', '--native', '--full'], ROOT);
} else run(path.join(release, binary), []);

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
  const copy = (src, to) => fs.cpSync(src, to, { recursive: true, verbatimSymlinks: true });
  try {
    copy(path.join(release, binary), exe);
    copy(path.join(runtime, 'bin/node'), path.join(bridge, 'node'));
    copy(path.join(runtime, 'LICENSE'), path.join(bridge,'NODE-LICENSE'));
    for (const file of ['tools/table-bridge.js','src','ui/auto-state.js','ui/auto-guards.js','node_modules/playwright','node_modules/playwright-core']) {
      copy(fromRoot(file), path.join(bridge, file));
    }
    fs.writeFileSync(path.join(bridge,'package.json'), '{"type":"module"}');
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
