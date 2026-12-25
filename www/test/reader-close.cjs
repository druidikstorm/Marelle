// SPDX-License-Identifier: Apache-2.0
// Avec serve.py lancé et Playwright installé, exécuter node www/test/reader-close.cjs.
// Le profil de test est temporaire. BROWSER_PATH permet de choisir un Chromium local.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function run(browser) {
  const page = await browser.newPage({ locale: 'fr-FR' });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(process.env.MARELLE_TEST_URL || 'http://127.0.0.1:5173/');
  await page.check('#welcome-accept');
  await page.click('#welcome-start');
  await page.evaluate(async () => {
    const { importFile, render } = await import('/js/library.js');
    const { makeDemoAlbum } = await import('/js/demo/album.js');
    const { makeFixtures } = await import('/test/formats.js');
    const { db } = await import('/js/db.js');
    const { setSetting } = await import('/js/settings.js');
    setSetting('readerMode', 'page');
    const books = [];
    for (const file of [await makeDemoAlbum(), ...await makeFixtures()]) books.push(await importFile(file));
    render();
    window.failures = [];
    new MutationObserver((changes) => {
      for (const change of changes) for (const el of change.addedNodes) {
        if (el.classList?.contains('toast-error')) failures.push(el.textContent);
      }
    }).observe(document.querySelector('#toasts'), { childList: true });

    // Suspendre la consultation du cache rend la course reproductible même sur un Mac rapide.
    const getAnalysis = db.getAnalysis;
    window.startSlow = async (index, position) => {
      const { openReader } = await import('/js/reader.js');
      const book = books[index];
      await db.putBook({ ...book, page: position });
      const gate = new Promise((resolve) => { window.release = resolve; });
      db.getAnalysis = async (key) => {
        if (key.startsWith(book.id + ':')) await gate;
        return getAnalysis(key);
      };
      window.opening = openReader(book.id).catch((err) => failures.push(err.message));
    };
    window.resume = async () => {
      db.getAnalysis = getAnalysis;
      release();
      await opening;
    };
  });
  const slow = async (i, p) => {
    await page.evaluate(([i, p]) => startSlow(i, p), [i, p]);
    await page.waitForSelector('#busy:not([hidden])');
  };
  const clean = async () => {
    assert.deepEqual(await page.evaluate(() => failures), []);
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('#busy').isHidden(), true);
  };
  for (const [index, position, action] of [[0, 0, 'Escape'], [1, 1, 'button'], [2, 1, 'android'], [3, 1, 'android']]) {
    await slow(index, position);
    if (action === 'Escape') await page.keyboard.press('Escape');
    if (action === 'button') await page.click('#reader-back');
    if (action === 'android') assert.equal(await page.evaluate(() => window.marelleBack()), true);
    await page.evaluate(() => resume());
    assert.equal(await page.locator('#reader').isHidden(), true);
    await clean();
    console.log('OK fermeture', index, action);
  }

  await slow(0, 4);
  await page.click('#reader-back');
  await page.locator('#grid .card-open', { hasText: 'Essai RAR5' }).click();
  await page.waitForFunction(() => document.querySelector('#reader-pos').textContent === '2 / 3');
  await page.evaluate(() => resume());
  await clean();
  assert.equal(await page.locator('#reader-title').textContent(), 'Essai RAR5');
  assert.equal(await page.locator('#reader-pos').textContent(), '2 / 3');
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('#reader-pos').textContent === '3 / 3');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('#reader-pos').textContent === '2 / 3');
  await clean();
  console.log('OK passage A → B, navigation et reprise');

  // Deux extractions CBR, dont une en attente. Toutes deux doivent se terminer après fermeture.
  const states = await page.evaluate(async () => {
    const { openBookFile } = await import('/js/formats/index.js');
    const { makeFixtures } = await import('/test/formats.js');
    const source = await openBookFile((await makeFixtures())[0]);
    const reading = Promise.allSettled([source.getPage(0), source.getPage(1)]);
    await Promise.resolve();
    source.close();
    return Promise.race([
      reading.then((results) => results.map((r) => r.status)),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
    ]);
  });
  assert.deepEqual(states, ['rejected', 'rejected']);
  await clean();
  console.log('OK arrêt des extractions CBR');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
  try { await run(browser); } finally { await browser.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
