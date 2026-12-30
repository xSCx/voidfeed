// Read-only smoke test against a running local feed. Requires Playwright and Chromium.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = 'http://127.0.0.1:' + (process.env.VOIDFEED_PORT || '4173');
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const snapshot = await (await fetch(base + '/api/feed')).json();
const full = await (await fetch(base + '/api/feed?includeDismissed=1')).json();
assert.equal(snapshot.refreshing, false, 'Wait for the current refresh to finish');
const rows = [...snapshot.breaking, ...snapshot.items];
const watch = full.items.filter(item => item.sourceId === 'x-watch');
assert.equal(new Set(rows.map(i => i.id)).size, rows.length);
assert.equal(new Set(rows.map(i => i.url)).size, rows.length);
assert.equal(full.items.length - full.dismissedCount, rows.length);
assert(rows.every(i => /^https?:$/.test(new URL(i.url).protocol) && Date.parse(i.publishedAt) && i.title.trim()));
if (snapshot.display.lang === 'zh') assert(rows.every(i => i.postText ? i.translationZh : i.titleZh && i.summaryZh));
for (const item of watch) {
  assert(full.xStatus.watch.handles.some(h => h.toLowerCase() === item.author.slice(1).toLowerCase()));
  assert(item.url.startsWith('https://x.com/' + item.author.slice(1) + '/status/'));
}
const browser = await chromium.launch({ channel:process.env.VOIDFEED_BROWSER || 'chromium', headless:true, args:['--no-proxy-server'] });
const problems = [];
async function capture(page, file) {
  if (out) await page.screenshot({path:join(out, file + '.png'), animations:'disabled'});
}
async function open(width, height, path) {
  const p = await browser.newPage({viewport:{width,height}});
  p.on('pageerror', e => problems.push(e.message));
  await p.goto(base + path, {waitUntil:'domcontentloaded'});
  return p;
}
async function board(width,height,lang) {
  const p=await open(width,height,'/?live=0&rotate=0&mode=board&lang='+lang);
  await p.waitForSelector('#boardList .signal-row');
  if (snapshot.display.showUsage && snapshot.usageEnabled) await p.waitForSelector('.provider-block');
  const pages=Number(await p.locator('#boardList').getAttribute('data-pages'));
  const pinned=await p.locator('#breakingList [data-id]').evaluateAll(els=>els.map(el=>el.dataset.id));
  assert.equal(await p.locator('.status-line,.zone-header,.provider-stats').count(),0);
  if (!snapshot.breaking.length && snapshot.headlineOrder) {
    assert.deepEqual(pinned,snapshot.headlineOrder.slice(0,1));
  }
  if (snapshot.display.showUsage && snapshot.usageEnabled) {
    const btn=p.locator('#usageZone #btnUsageRefresh');
    assert(await btn.isVisible());
    assert(await btn.evaluate(el=>{
      const box=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }));
  }
  if (pinned.length) {
    assert.equal(pinned.length, 1);
    assert.equal(await p.locator("#breakingList .breaking-title").count(), 1);
    const marker = p.locator('#breakingList .lead-marker');
    assert.equal(await marker.count(),1);
    assert(await marker.evaluate(el => getComputedStyle(el).color !== getComputedStyle(el.parentElement).color &&
      parseFloat(getComputedStyle(el,'::before').width) > 0));
  }
  for (const bar of await p.locator('.quota-row:has(.quota-bar)').all()) {
    const displayed=parseFloat(await bar.locator('.quota-pct').innerText());
    const remaining=Number(await bar.locator('.quota-bar').getAttribute('aria-valuenow'));
    assert.equal(displayed,remaining);
    assert(Math.abs(remaining-await bar.locator('.quota-bar-fill').evaluate(el=>parseFloat(el.style.width)))<0.01);
  }
  assert(pages >= 1);
  // Check before hover. A transparent button passes Playwright isVisible().
  const buttons=await p.locator('#breakingList .signal-dismiss, #boardList .signal-dismiss').evaluateAll(els=>els.map(el=>{
    const box=el.getBoundingClientRect();
    const css=getComputedStyle(el);
    return Number(css.opacity)>0 && css.pointerEvents!=='none' && box.width>=24 && box.height>=24 &&
      el.previousElementSibling.getBoundingClientRect().right<=box.left &&
      document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===el;
  }));
  assert(buttons.length && buttons.every(Boolean), 'Dismiss controls must be visible and clickable before hover');
  const all=[];
  for(let i=0;i<pages;i++){
    await p.waitForFunction(n=>Number(document.getElementById('boardList').dataset.page)===n &&
      !document.getElementById('boardList').classList.contains('is-switching'),i+1);
    assert.deepEqual(await p.locator('#breakingList [data-id]').evaluateAll(els=>els.map(el=>el.dataset.id)), pinned);
    const check=await p.evaluate(()=>{
      const box=sel=>document.querySelector(sel).getBoundingClientRect();
      const stage=box('.stage'), board=box('#boardStage'), rail=box('.usage-zone');
      const failures=[];
      if(document.documentElement.scrollWidth>innerWidth) failures.push('overflow');
      if(rail.width && (rail.left < board.right || box('#xRailFooter').bottom>stage.bottom+1)) failures.push('usage');
      for (const el of document.querySelectorAll('#boardList .signal-row,.breaking-item,.signal-title,.breaking-title,.signal-sub.is-zh-summary,.breaking-sub')) {
        if(!el.getClientRects().length) continue;
        const r=el.getBoundingClientRect();
        if(r.bottom>stage.bottom+1||r.top<stage.top-1||r.right>stage.right+1||r.left<stage.left-1||
          el.scrollWidth>el.clientWidth+2||(!el.matches(".breaking-item .post-preview, .breaking-item .post-zh") && el.scrollHeight>el.clientHeight+2)) failures.push(el.className);
      }
      return {failures, ids:[...document.querySelectorAll('#boardList .signal-row')].map(el=>el.dataset.id)};
    });
    if(check.failures.length) problems.push([width,height,lang,i+1,check.failures]);
    all.push(...check.ids);
    if(i===0 && lang==='zh') {
      await p.evaluate(()=>Promise.all([...document.images].map(img=>img.decode().catch(()=>{}))));
      await capture(p,'board-'+width+'x'+height);
    }
    if(i+1<pages) await p.keyboard.press('ArrowRight');
  }
  assert.deepEqual(all,rows.filter(item=>!pinned.includes(item.id)).map(item=>item.id));
  assert.deepEqual([...all,...pinned].sort(),rows.map(item=>item.id).sort());
  console.log('Board',width,height,lang,pages,'pages',all.length,'regular posts');
  await p.close();
}
try {
  console.log('Content',rows.length,'visible',full.items.length,'total',full.sources.filter(s=>s.ok).length,'healthy',watch.length,'X');
  for (const lang of ['zh','bilingual','original']) {
    await Promise.all([[1280,720],[1470,832],[1470,956],[1920,1080]].map(([w,h])=>board(w,h,lang)));
  }
  const archive=await open(1470,900,'/archive');
  await archive.waitForSelector('.archive-item');
  assert.equal(await archive.locator('.archive-item').count(),full.items.length);
  if(watch.length) {
    await archive.locator('#watchedAccounts summary').click();
    await archive.locator('[data-src="X · WATCH"]').click();
    assert.equal(await archive.locator('.archive-item').count(),watch.length);
    await capture(archive,'x-watch');
    await archive.locator('#searchInput').fill(watch[0].author);
    assert.equal(await archive.locator('.archive-item').count(),watch.filter(i=>i.author===watch[0].author).length);
    await archive.locator('#searchInput').fill('');
  }
  await archive.locator('#healthSummary').click();
  assert.equal(await archive.locator('.health-chip').count(),full.sources.length);
  await archive.close();
  for (const mode of ['spotlight','stream']) {
    const p=await open(1280,720,'/?live=0&mode='+mode);
    await p.waitForSelector(mode==='spotlight'?'#spotlightCard.is-visible':'#streamGroupPrimary');
    if(mode==='stream') assert.equal(await p.locator('#streamGroupPrimary .signal-row').count(),rows.length - await p.locator('#breakingList [data-id]').count());
    else {
      const overlap=await p.evaluate(()=>document.querySelector('.spotlight-progress-wrap').getBoundingClientRect().bottom-document.querySelector('.stage').getBoundingClientRect().bottom);
      if(overlap>1) problems.push(['spotlight',overlap]);
    }
    await capture(p,mode);
    await p.close();
  }
  assert.deepEqual(problems,[]);
  console.log('PASS archive, source filter, author lookup, spotlight, stream, safe area, pagination, no JS errors');
} finally { await browser.close(); }
