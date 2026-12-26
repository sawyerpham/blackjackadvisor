import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { practicePage } from '../bridge/practice.js';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({offline:true});
  await page.setContent(practicePage);
  for (const [i,cards] of ['56','A7','88'].entries()) {
    await page.selectOption('#variant',{index:i});
    await page.click('#next');
    assert.equal((await page.innerText('#player')).replace(/[^A2-9]/g,''),cards);
    await page.getByText('Stand',{exact:true}).click();
    assert.ok(await page.locator('#dealer span').count()>1);
    await page.click('#next');
    assert.equal(await page.innerText('#state'),'Betting open');
  }
  console.log('PASS — all offline practice deals, dealer reveals and reset.');
} finally { await browser.close(); }
