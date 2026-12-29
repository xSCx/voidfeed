const local = 'http://127.0.0.1:4173';
const home = 'https://x.com/home';
const periodic = 'voidfeed-refresh';
const watchdog = 'voidfeed-timeout';
const interval = 15;
const manage = () => chrome.tabs.create({ url: local + '/archive#x' });

// Serialize creation, completion and cancellation. Keep ownership across MV3 worker sleeps.
let tasks = Promise.resolve();
function enqueue(fn) {
  const result = tasks.then(fn);
  tasks = result.catch(() => {});
  return result;
}
const current = async () => (await chrome.storage.session.get('job')).job;
const record = (result, count = 0) =>
  chrome.storage.local.set({ last: { result, count, at: Date.now() } });

async function send(body) {
  const res = await fetch(local + '/api/x/extension', {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
  return res.ok;
}

async function finish(job, result, count = 0) {
  await chrome.storage.session.remove('job');
  await chrome.alarms.clear(watchdog);
  await record(result, count);
  // Once a user takes this tab, ownership is relinquished permanently.
  if (result === 'adopted' || result === 'closed') return;
  const tab = await chrome.tabs.get(job.id).catch(() => null);
  if (tab && !tab.active && !tab.pinned && !tab.incognito) {
    await chrome.tabs.remove(job.id).catch(() => {});
  }
}

async function start() {
  const { enabled, screening } = await chrome.storage.local.get(['enabled', 'screening']);
  if (!enabled || await current()) return;
  try {
    const res = await fetch(local + '/api/x/status', {
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    const { status } = await res.json();
    if (!status?.enabled || status.screening !== screening) return record('settings');
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const win = windows.find(w => w.focused && !w.incognito) ?? windows.find(w => !w.incognito);
    if (!win) return record('window');
    const tab = await chrome.tabs.create({ windowId: win.id, active: false, url: home });
    if (tab.active || tab.incognito) return record('adopted');
    const job = { id: tab.id, started: Date.now(), filters: status.filters, screening };
    await chrome.storage.session.set({ job });
    await chrome.alarms.create(watchdog, { when: Date.now() + 60_000 });
  } catch {
    await record('offline');
  }
}

async function schedule() {
  if (!await chrome.alarms.get(periodic)) {
    await chrome.alarms.create(periodic, { periodInMinutes: interval });
  }
}

async function restore() {
  if (!(await chrome.storage.local.get('enabled')).enabled) return;
  await schedule();
  await start();
}

chrome.action.onClicked.addListener(manage);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') void manage();
  else void enqueue(restore);
});
chrome.runtime.onStartup.addListener(() => void enqueue(restore));
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === periodic) void enqueue(start);
  if (name === watchdog) void enqueue(async () => {
    const job = await current();
    if (job && Date.now() - job.started >= 55_000) await finish(job, 'timeout');
  });
});

function release(tabId, reason) {
  void enqueue(async () => {
    const job = await current();
    if (job?.id === tabId) await finish(job, reason);
  });
}
chrome.tabs.onActivated.addListener(({ tabId }) => release(tabId, 'adopted'));
chrome.tabs.onRemoved.addListener(tabId => release(tabId, 'closed'));

// Only the local control page can start or stop sync. Never accept a target URL.
chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  if (!sender.url || sender.frameId !== 0 || sender.tab?.incognito) return;
  const page = new URL(sender.url);
  if (page.origin !== local || !['/archive', '/archive.html'].includes(page.pathname)) return;
  enqueue(async () => {
    if (message?.action === 'connect') {
      if (!message.screening) return { ok: false };
      await chrome.storage.local.set({ enabled: true, screening: message.screening });
      await schedule();
      await start();
    } else if (message?.action === 'pause') {
      await chrome.storage.local.set({ enabled: false });
      await chrome.alarms.clear(periodic);
      const job = await current();
      if (job) await finish(job, 'paused');
      await send({ pause: true }).catch(() => false);
    } else if (message?.action !== 'status') return { ok: false };
    const { enabled, screening, last } = await chrome.storage.local.get(['enabled', 'screening', 'last']);
    if (enabled) await schedule();
    const alarm = await chrome.alarms.get(periodic);
    return {
      ok: true, enabled: !!enabled && screening === message.screening, interval,
      running: !!await current(), next: alarm?.scheduledTime, last,
    };
  }).then(reply, () => reply({ ok: false }));
  return true;
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab ||
      sender.tab.incognito || !sender.url?.startsWith('https://x.com/')) return;
  enqueue(async () => {
    const job = await current();
    if (!job || sender.tab.id !== job.id) return;
    const tab = await chrome.tabs.get(job.id).catch(() => null);
    if (!tab || tab.active || tab.pinned) return finish(job, 'adopted');
    const path = new URL(sender.url).pathname;
    if (!/^\/home\/?$/.test(path)) return finish(job, 'login');
    if (message?.action === 'ready') return { filters: job.filters };
    if (message?.action === 'login') return finish(job, 'login');
    if (message?.action === 'empty') return finish(job, 'empty');
    if (message?.action === 'done' && Array.isArray(message.posts) && message.posts.length <= 12) {
      const posts = message.posts;
      const ok = !posts.length || await send({ posts, screening: job.screening }).catch(() => false);
      await finish(job, ok ? 'done' : 'offline', ok ? posts.length : 0);
    }
  }).then(reply, () => reply(null));
  return true;
});
