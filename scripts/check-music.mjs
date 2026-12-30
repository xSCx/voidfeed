// Browser regression for the desktop controls. All player requests are mocked.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = 'http://127.0.0.1:' + (process.env.VOIDFEED_PORT || '4173');
const browser = await chromium.launch({ channel: process.env.VOIDFEED_BROWSER || 'chrome', headless: true });
const commands = [], errors = [];
let reads = 0, connected = true;
const song = {
  videoId: 'demo', title: 'Evening train', artist: 'Test', duration: 125, elapsed: 30,
  rate: 1, paused: true, lines: Array.from({length:25}, (_, i) => ({
    timeInMs: i * 5000, text: 'Station ' + i, translation: '第 ' + i + ' 站',
  })),
};
try {
  const page = await browser.newPage({ viewport: { width: 1470, height: 832 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(() => {
    window.webkit = {messageHandlers:{desktopRegions:{postMessage: msg => window.boxes = msg.boxes}}};
  });
  await page.route('**/api/music', route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({status: connected ? 200 : 503, json: {song}});
    }
    const body = route.request().postDataJSON();
    commands.push(body);
    if (body.action === 'play') song.paused = false;
    if (body.action === 'pause') song.paused = true;
    if (body.action === 'seek') song.elapsed = body.seconds;
    if (body.action === 'next') song.lines = [];
    return route.fulfill({json:{ok:true}});
  });
  let usageEnabled = false, musicEnabled = false;
  await page.route('**/api/feed*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.usageEnabled = usageEnabled;
    json.musicEnabled = musicEnabled;
    json.display.showUsage = usageEnabled || musicEnabled;
    await route.fulfill({response, json});
  });
  await page.route('**/api/usage*', route => route.fulfill({json:{enabled:false}}));
  async function open(query) {
    await page.goto(base + '/?live=0&rotate=0' + query, {waitUntil:'networkidle'});
  }
  await open('&usage=1&panel=lyrics');
  await page.keyboard.press('u');
  assert(await page.locator('#usageZone').isHidden());
  assert(await page.locator('#btnUsage').isHidden());
  await page.evaluate(() => localStorage.setItem('voidfeed.rail', 'musicPanel'));
  usageEnabled = true;
  await open('');
  assert(await page.locator('#usagePanel').isVisible());
  assert(await page.locator('.rail-switch').isHidden());
  assert(await page.locator('#musicPanel').isHidden());
  assert.equal(reads, 0);
  usageEnabled = false;
  musicEnabled = true;
  await open('');
  await page.waitForSelector('#lyricLines [aria-current]');
  assert(await page.locator('#usagePanel').isHidden());
  assert(await page.locator('.rail-switch').isHidden());
  await page.evaluate(() => localStorage.removeItem('voidfeed.rail'));
  usageEnabled = true;
  reads = 0;
  await open('');
  assert.equal(reads, 0);
  const click = id => page.locator('#' + id).click();
  await page.locator('[aria-controls=musicPanel]').click();
  const row = page.locator('#lyricLines [aria-current]');
  const slider = page.locator('#musicSeek');
  async function preview(seconds, edge) {
    await slider.evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }, seconds);
    await page.waitForFunction(edge => {
      const list = document.getElementById('lyricLines'), viewport = list.parentElement;
      return Math.abs(list.getBoundingClientRect()[edge] - viewport.getBoundingClientRect()[edge]) < 1 &&
        viewport.style.getPropertyValue('--fade-' + edge) === '#000';
    }, edge);
  }
  await page.waitForSelector('#lyricLines [aria-current]');
  await preview(0, 'top');
  await preview(5, 'top');
  await preview(124, 'bottom');
  await preview(0, 'top');
  await slider.dispatchEvent('pointercancel');
  assert.equal(await row.locator('span').textContent(), '第 6 站');
  await page.waitForTimeout(500);
  assert(await row.evaluate(el => {
    const r = el.getBoundingClientRect(), box = el.closest('.lyric-window').getBoundingClientRect();
    return Math.abs(r.y + r.height/2 - box.y - box.height/2) < 2;
  }));
  assert(await page.evaluate(() => [...document.querySelectorAll('.rail-switch button, .music-buttons button, #musicSeek')].every(el => {
    const r = el.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
    return window.boxes.some(([a,b,w,h]) => a<=x && x<=a+w && b<=y && y<=b+h) && el.contains(document.elementFromPoint(x,y));
  })));
  const box = await slider.boundingBox();
  await page.mouse.move(box.x + box.width * .24, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .7, box.y + 12, {steps:8});
  await page.waitForTimeout(1200);
  assert.equal(commands.length, 0);
  assert.equal(await row.locator('span').textContent(), '第 17 站');
  await page.mouse.up();
  await page.waitForTimeout(350);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].videoId, 'demo');
  assert(Math.abs(commands[0].seconds - 88) < 2);
  await click('musicToggle');
  await page.waitForSelector('#musicToggle[aria-label=暂停]');
  await click('musicToggle');
  await page.waitForSelector('#musicToggle[aria-label=播放]');
  await click('musicPrevious');
  await page.waitForTimeout(300);
  await click('musicNext');
  await page.waitForSelector('#musicStatus:visible');
  assert.equal(await row.count(), 0);
  assert.deepEqual(commands.map(c => c.action), ['seek','play','pause','previous','next']);
  connected = false;
  await page.waitForSelector('#musicToggle:disabled');
  connected = true;
  await page.waitForSelector('#musicToggle:enabled');
  await page.locator('[aria-controls=usagePanel]').click();
  await page.waitForSelector('#btnUsageRefresh');
  const before = reads;
  await page.waitForTimeout(1200);
  assert.equal(reads, before);
  assert.deepEqual(errors, []);
  console.log('PASS panel, bounded bilingual scrolling, hit regions, seek, play, pause, previous, next, reconnect and idle');
} finally {
  await browser.close();
}
