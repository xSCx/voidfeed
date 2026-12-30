// Intercept generation and terminal launches so the UI regression is side-effect free.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: process.env.VOIDFEED_BROWSER || 'chromium', headless: true, args: ['--no-proxy-server'] });
const base = 'http://127.0.0.1:' + (process.env.VOIDFEED_PORT || '4173');
try {
  const page = await browser.newPage();
  const errors = [];
  const dismissed = [];
  page.on('pageerror', e => errors.push(e.message));
  const points = Array.from({ length: 6 }, (_, i) => ({ label: '小节 ' + i, text: '独立阅读区应当允许滚动长文。'.repeat(9) }));
  // Exercise the optional integration without changing a user's settings.
  await page.route('**/api/feed*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const key of ['breaking','items']) json[key] = json[key].filter(item=>!dismissed.includes(item.id));
    json.reader = { ai:true, ask:'ghostty-agy' };
    json.usageEnabled = true;
    json.musicEnabled = false;
    json.display.showUsage = true;
    await route.fulfill({response,json});
  });
  let calls = 0;
  const asks = [];
  await page.route('**/api/profile', route=>route.fulfill({json:{base:{},effective:{},less:[]}}));
  await page.route('**/api/ask', async route => {
    const req = route.request();
    assert.equal(req.headers()['x-voidfeed-ask'], '1');
    asks.push(req.postDataJSON());
    await new Promise(r => setTimeout(r, 100));
    if (asks.length === 1) return route.fulfill({status:503, json:{ok:false}});
    await route.fulfill({json:{ok:true}});
  });
  await page.route('**/api/brief?*', async route => {
    const call = ++calls;
    const id = new URL(route.request().url()).searchParams.get('id');
    const lead = '测试摘要 ' + id;
    assert.equal(route.request().headers().accept, 'application/x-ndjson');
    if (call === 1) return route.fulfill({status:503, json:{ok:false,reason:'unavailable'}});
    if (call === 3) await new Promise(r=>setTimeout(r,450));
    const messages = [
      { type: 'start' }, { type: 'source', basis: 'article' },
      { type: 'preview', brief: {lead: '测试',points:[]},basis:'article' },
      { type: 'complete', lead, points, basis:'article' },
    ];
    await route.fulfill({contentType:'application/x-ndjson',body:messages.map(m=>JSON.stringify(m)).join('\n')+'\n'}).catch(()=>{});
  });
  for (const [width,height] of [[1280,720],[1470,832],[1920,1080]]) {
    await page.setViewportSize({width,height});
    const url = base + '/?live=0&mode=board&rotate=0';
    await page.goto(url,{waitUntil:'domcontentloaded'});
    const rows = page.locator('#boardList .brief-trigger');
    await rows.first().waitFor({state:'visible'});
    assert(await rows.count() >= 2, 'Test requires a populated feed');
    const firstId = await rows.first().getAttribute('data-brief');
    await rows.first().click();
    if (width===1280) await page.getByRole('button',{name:'重试'}).click();
    await page.waitForSelector('.brief-lead');
    assert.equal(await page.locator('.brief-header kbd, .brief-header [title*="Esc"]').count(),0);
    await page.keyboard.press('ArrowRight');
    assert.equal(await rows.first().isVisible(),false);
    assert(await page.locator('#usageZone').isVisible());
    const size = await page.evaluate(()=>{
      const rect = sel=>document.querySelector(sel).getBoundingClientRect();
      const a=rect('.main-column'), b=rect('.brief-panel');
      return Math.max(...['width','height','left','top'].map(k=>Math.abs(a[k]-b[k])));
    });
    assert(size<5);
    assert.equal(await page.locator('.brief-more').count(), 0);
    await page.locator('.brief-scroll').hover();
    await page.mouse.wheel(0, 500);
    await page.waitForFunction(()=>document.querySelector('.brief-scroll').scrollTop>0);
    const input = page.locator('.brief-query');
    const send = page.locator('.brief-send');
    assert(await send.isDisabled());
    assert((await input.boundingBox()).y > (await page.locator('.brief-footer').boundingBox()).y);
    await input.fill('第一行');
    await input.press('Enter');
    await input.pressSequentially('query');
    assert.equal(await input.inputValue(), '第一行\nquery');
    if (width === 1280) {
      await send.click();
      await page.getByText(/未能打开对话/).waitFor();
      assert.equal(await input.inputValue(), '第一行\nquery');
    }
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.brief-panel').count(),0);
    assert.equal(await rows.first().getAttribute('data-brief'),firstId);
    await rows.first().click();
    assert.equal(await input.inputValue(), '第一行\nquery');
    const before = asks.length;
    await input.press('Meta+Enter');
    await input.press('Meta+Enter');
    await page.getByText(/已在 Ghostty/).waitFor();
    assert.equal(asks.length,before+1);
    assert.deepEqual(asks.at(-1),{id:firstId,query:'第一行\nquery'});
    assert.equal(await input.inputValue(),'');
    await page.keyboard.press('Escape');
    const expected = await rows.last().getAttribute('data-brief');
    await rows.last().click();
    assert.equal(await input.inputValue(),'');
    await input.fill('第二篇');
    await send.click();
    await page.getByText(/已在 Ghostty/).waitFor();
    assert.deepEqual(asks.at(-1),{id:expected,query:'第二篇'});
    await page.waitForSelector('.brief-lead');
    await page.waitForTimeout(520);
    assert.equal(await page.locator('.brief-lead').innerText(), '测试摘要 '+expected);
    assert.equal(await page.locator('.brief-panel').count(),1);
    assert.equal(await page.locator('.brief-action[href]').first().getAttribute('target'),'_blank');
    await page.locator('.brief-close').click();
    assert.equal(page.url(),url);
    assert.equal(page.context().pages().length,1);
    console.log(width,height,'PASS full column, scroll, return, no navigation');
  }
  for (const [mode, selector] of [
    ['spotlight', '#spotlightCard.is-visible .brief-trigger'],
    ['stream', '#streamGroupPrimary .brief-trigger'],
    ['breaking', '.breaking-item .brief-trigger'],
    ['archive', '.archive-item .brief-trigger'],
  ]) {
    await page.goto(base+(mode==='archive'?'/archive':mode==='breaking'?'/?live=0&breaking=demo&images=0':'/?live=0&mode='+mode),{waitUntil:'domcontentloaded'});
    const item=page.locator(selector).first();
    await item.waitFor({state:'visible'});
    if (mode==='breaking') {
      await item.hover();
      assert.equal(await page.locator('.signal-ext').count(),0);
      assert.equal(await item.getAttribute('title'),null);
      assert(await page.locator('.breaking-item .signal-dismiss').first().isVisible());
    }
    if (mode==='stream') await item.dispatchEvent('click');
    else await item.click();
    await page.waitForSelector('.brief-lead');
    assert.equal(await item.isVisible(),false);
    await page.locator('.brief-close').click();
    assert.equal(await item.isVisible(),true);
    console.log(mode,'PASS');
  }
  // Repeated dismissals must refill the board without touching the user's history.
  await page.route('**/api/dismiss', async route => {
    dismissed.push(...route.request().postDataJSON().ids);
    await route.fulfill({json:{ok:true}});
  });
  await page.goto(base+'/?live=0&rotate=0&mode=board&breaking=demo',{waitUntil:'domcontentloaded'});
  const board = page.locator('#boardList .signal-row');
  await board.first().waitFor();
  const ids = () => board.evaluateAll(rows => rows.map(row=>row.dataset.id));
  for (let i=0; i<3; i++) {
    const before=await ids();
    const button=board.first().locator('.signal-dismiss');
    assert(await button.evaluate(el=>getComputedStyle(el).opacity==='1' && getComputedStyle(el).pointerEvents!=='none'));
    await button.click();
    await page.waitForFunction(old=>[...document.querySelectorAll('#boardList .signal-row')].some(el=>!old.includes(el.dataset.id)),before);
    assert(!(await ids()).includes(before[0]));
    assert.equal(await page.locator('.brief-panel').count(),0);
    assert.equal(dismissed[i],before[0]);
  }
  const lead = page.locator('#breakingList .breaking-item');
  const pinned = await lead.getAttribute('data-id');
  await lead.locator('.signal-dismiss').click();
  await page.waitForFunction(id=>document.querySelector('#breakingList .breaking-item')?.dataset.id!==id,pinned);
  assert.equal(dismissed[3],pinned);
  assert(!(await ids()).includes(pinned));
  console.log('PASS repeated board refill and pinned dismissal');
  const postText = 'A test <b>post</b>\n\n' + 'Long text '.repeat(50) + 'https://example.org/story';
  const translationZh = '这是一条测试帖。'.repeat(50);
  await page.route('**/api/feed*', async route => {
    const json = await (await route.fetch()).json();
    json.breaking = [];
    json.items = [{...json.items[0], id:'post', sourceId:'x-watch', postText, translationZh}];
    json.reader = {ai:false, ask:'copy'};
    json.musicEnabled = false;
    await route.fulfill({json});
  });
  const before = calls;
  for (const path of ['/?live=0&rotate=0', '/archive']) {
    await page.goto(base + path, {waitUntil:'domcontentloaded'});
    await page.locator('[data-brief=post]').first().click();
    assert.equal(await page.locator('.post-original').textContent(), postText);
    assert.equal(await page.locator('.post-original a').getAttribute('href'), 'https://example.org/story');
    assert.equal(await page.locator('.post-original b').count(), 0);
    assert.equal(await page.locator('.post-translation').textContent(), translationZh);
    assert.equal(calls, before);
  }
  console.log('PASS full post and translation on board and archive without regenerating a brief');
  // Disconnect during a dismissal, reload offline, then recover on the next feed sync.
  let connected = false, saved = false, refreshes = 0;
  await page.route('**/api/dismiss', route => {
    assert.deepEqual(route.request().postDataJSON().ids, ['queued']);
    if (!connected) return route.abort();
    saved = true;
    return route.fulfill({json:{ok:true}});
  });
  await page.route('**/api/refresh', route => {
    assert.equal(route.request().method(), 'POST');
    refreshes++;
    return route.fulfill({json:{ok:true}});
  });
  await page.route('**/api/feed*', async route => {
    const json = await (await route.fetch()).json();
    json.breaking = [];
    json.items = saved ? [] : [{...json.items[0], id:'queued', sourceId:'x-watch', postText, translationZh}];
    json.headlineOrder = [];
    json.musicEnabled = false;
    await route.fulfill({json});
  });
  await page.goto(base + '/?live=0&rotate=0', {waitUntil:'domcontentloaded'});
  const post = page.locator('#boardList .post-preview');
  assert.equal(await post.textContent(), postText);
  assert(await post.evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  assert.equal(await page.locator('#boardList .post-zh').textContent(), translationZh);
  await page.locator('[data-dismiss=queued]').click();
  const capture = page.getByRole('button', {name:'继续捕获'});
  await capture.waitFor();
  const queue = () => page.evaluate(() => localStorage.getItem('voidfeed.dismiss.unsaved'));
  assert.equal(await queue(), JSON.stringify(['queued']));
  await page.reload({waitUntil:'domcontentloaded'});
  await capture.waitFor();
  assert.equal(await page.locator('[data-dismiss=queued]').count(), 0);
  connected = true;
  await capture.click();
  await page.getByText('暂时没有新内容', {exact:true}).waitFor();
  assert.equal(refreshes, 1);
  assert(saved);
  assert.equal(await queue(), null);
  console.log('PASS full board post, queued dismissal across reload, empty state and manual refresh');
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
