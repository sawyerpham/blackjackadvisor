import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { serve } from '../test/native.js';

const browser = await chromium.launch({args:['--disable-gpu']});
const rust = serve();
const readings = { full:[], region:[], solver:[] };
try {
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  await page.setContent('<canvas width="1366" height="768"></canvas>');
  for (let i = 0; i < 33; i++) {
    await page.evaluate(i => {
      const c = document.querySelector('canvas').getContext('2d');
      c.fillStyle = '#164837';
      c.fillRect(0,0,1366,768);
      c.font = 'bold 28px Arial';
      c.fillStyle = 'white';
      c.fillText('A   K   10   9   2   ' + i, 332,336);
    }, i);
    for (const key of ['full','region','solver']) {
      const t = performance.now();
      if (key === 'solver') {
        await rust.request({op:'score',counts:{5:1,6:2,8:i},dealer:['6'],cards:['5','6'],seated:false,playAnyway:false,limit:2,settings:{decks:8,cut:200}});
      } else await page.screenshot({ clip:key === 'region' ? {x:288,y:250,width:720,height:310} : undefined });
      if (i >= 3) readings[key].push(performance.now()-t);
    }
  }
  console.log(process.platform, os.cpus()[0].model, os.availableParallelism(), 'available processors');
  for (const [key,series] of Object.entries(readings)) {
    series.sort((a,b)=>a-b);
    console.log(key, 'ms · 30 samples · median',series[15].toFixed(2),'p95',series[28].toFixed(2));
  }
} finally {
  await browser.close();
  await rust.close();
}
