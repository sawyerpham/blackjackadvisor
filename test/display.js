import assert from 'node:assert/strict';
import { autoLayout, physicalController, selectDisplay } from '../src/screen/auto-workspace.js';

for (const scale of [1, 1.25, 1.5, 2]) {
  for (const portrait of [true, false]) {
    const width = portrait ? 960 : 1600;
    const height = portrait ? 1440 : 860;
    const screen = { left: -width, top: -240, availLeft: -width, availTop: -200, availWidth: width,
      availHeight: height, isPrimary: false, devicePixelRatio: scale };
    const screens = [{ isPrimary: true }, screen];
    const layout = autoLayout(screens, 'secondary');
    const native = { x: -width * scale, y: -300, left: -width * scale, top: -300 + 40 * scale,
      width: width * scale, height: height * scale, scale, primary: false };
    const display = selectDisplay(screens, 'secondary');
    const bounds = physicalController(display, layout.controller, [{ ...native, primary: true }, native]);
    assert.equal(bounds.left + bounds.width, native.left + native.width);
    assert.equal(bounds.top + bounds.height, native.top + native.height);
    if (portrait) assert.equal(bounds.top, native.top + Math.round(layout.table.height * scale));
    else assert.equal(bounds.left, native.left + Math.round(layout.table.width * scale));
    assert.equal(physicalController(display, layout.controller, []), null);
    assert.equal(physicalController(display, layout.controller, [native,native]), null);
  }
}
console.log('PASS — physical controller placement at 100%, 125%, 150% and 200% with negative origins and taskbar insets.');
