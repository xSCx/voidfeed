import { boardPages, nextRotation, prioritizeHighlights, refillRecap, selectBoard } from './board.js';
import { initMusicRail } from './music.js';
import { enableDesktopClicks } from './desktop.js';

(() => {
  const params = new URLSearchParams(window.location.search);

  const state = {
    breaking: [],
    breakingHours: 36,
    headlineOrder: undefined,
    board: null,
    items: [],
    totalCount: 0,
    updatedAt: null,
    usage: null,
    usageEnabled: false,
    musicEnabled: false,
    xStatus: null,
    mode: 'board',
    theme: 'editorial',
    lang: 'zh',
    align: 'center',
    speed: 1.0,
    pageSize: 5,
    rotateSeconds: 45,
    spotlightSeconds: 14,
    showStatusBar: true,
    showImages: true,
    showUsage: false,
    paused: false,
    boardPage: 0,
    boardPages: [],
    boardHover: false,
    boardTimer: null,
    spotlightIndex: 0,
    spotlightHover: false,
    spotlightTimer: null,
    safeMargin: { top: 32, bottom: 44, left: 40, right: 40 },
  };

  const els = {
    breakingZone: document.getElementById('breakingZone'),
    breakingList: document.getElementById('breakingList'),
    boardStage: document.getElementById('boardStage'),
    boardList: document.getElementById('boardList'),
    streamViewport: document.getElementById('streamViewport'),
    streamTrack: document.getElementById('streamTrack'),
    spotlightStage: document.getElementById('spotlightStage'),
    spotlightCard: document.getElementById('spotlightCard'),
    spotlightLink: document.getElementById('spotlightLink'),
    spotlightDismiss: document.getElementById('spotlightDismiss'),
    spotlightMeta: document.getElementById('spotlightMeta'),
    spotlightTitle: document.getElementById('spotlightTitle'),
    spotlightSummary: document.getElementById('spotlightSummary'),
    spotlightOriginal: document.getElementById('spotlightOriginal'),
    spotlightMedia: document.getElementById('spotlightMedia'),
    spotlightImg: document.getElementById('spotlightImg'),
    spotlightBarFill: document.getElementById('spotlightBarFill'),
    spotlightCounter: document.getElementById('spotlightCounter'),
    emptyState: document.getElementById('emptyState'),
    emptyLabel: document.getElementById('emptyLabel'),
    emptyActions: document.getElementById('emptyActions'),
    btnEmptyRefresh: document.getElementById('btnEmptyRefresh'),
    ambientHud: document.getElementById('ambientHud'),
    btnNextBatch: document.getElementById('btnNextBatch'),
    btnDismissBatch: document.getElementById('btnDismissBatch'),
    btnPause: document.getElementById('btnPause'),
    btnMode: document.getElementById('btnMode'),
    btnLang: document.getElementById('btnLang'),
    btnImages: document.getElementById('btnImages'),
    btnUsage: document.getElementById('btnUsage'),
    btnXAuth: document.getElementById('btnXAuth'),
    usageZone: document.getElementById('usageZone'),
    btnUsageRefresh: document.getElementById('btnUsageRefresh'),
    totalTodayUsd: document.getElementById('totalTodayUsd'),
    totalTodayTok: document.getElementById('totalTodayTok'),
    total30dUsd: document.getElementById('total30dUsd'),
    total30dTok: document.getElementById('total30dTok'),
    usageProviders: document.getElementById('usageProviders'),
    xRailDot: document.getElementById('xRailDot'),
    xRailText: document.getElementById('xRailText'),
    xRailAction: document.getElementById('xRailAction'),
    safeGuide: document.getElementById('safeGuide'),
  };

  // Exposure limits automatic repeats. Explicit dismissals belong to the server.
  const shown = new Map();
  const shownKey = 'voidfeed.board.shown.v1';
  try {
    for (const [id, time] of JSON.parse(localStorage.getItem(shownKey) || '[]')) {
      if (typeof id === 'string' && time > Date.now() - 7 * 86400_000) shown.set(id, time);
    }
  } catch { /* Storage may be unavailable in a WebView. */ }

  function rememberScreen(items) {
    const now = Date.now();
    for (const item of items) {
      for (const id of [item.id, ...(item.relatedIds ?? [])]) {
        shown.delete(id);
        shown.set(id, now);
      }
    }
    while (shown.size > 512) shown.delete(shown.keys().next().value);
    try { localStorage.setItem(shownKey, JSON.stringify([...shown])); } catch { /* In-memory only. */ }
  }

  let recap = null;
  let upcomingHighlights = [];
  let lastRecap = '';
  const recapRequested = params.get('recap') === '1';
  function acceptRecap(data) {
    if (state.mode !== 'board' || !data || (!recapRequested && params.get('live') === '0')) return;
    const key = recapRequested ? 'manual' : data.daily ? new Date(data.at).toDateString() : String(data.at);
    if (key === lastRecap || (!data.ids.length && !recapRequested)) return;
    lastRecap = key;
    if (recapRequested) {
      recap = data;
      return;
    }
    try {
      if (localStorage.getItem('voidfeed.lastRecap') === key) return;
      localStorage.setItem('voidfeed.lastRecap',key);
    } catch { /* Session only. */ }
    // An incoming recap must not replace the screen under a pending click.
    upcomingHighlights = data.ids;
  }

  function leaveRecap() {
    recap = null;
    render(false);
  }

  const pendingDismissals = new Set();
  // Only queue clicks awaiting acknowledgement. Once saved, the server
  // owns read state, including any explicit restore from the archive.
  const unsavedKey = 'voidfeed.dismiss.unsaved';
  const unsaved = new Set();
  try {
    for (const id of JSON.parse(localStorage.getItem(unsavedKey) || '[]')) {
      if (typeof id === 'string' && id) unsaved.add(id);
    }
  } catch { /* In-memory only. */ }
  function saveQueue() {
    try {
      if (unsaved.size) localStorage.setItem(unsavedKey, JSON.stringify([...unsaved]));
      else localStorage.removeItem(unsavedKey);
    } catch { /* In-memory only. */ }
  }
  async function saveDismissals(ids) {
    try {
      const response = await fetch('/api/dismiss', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      if (!response.ok) return false;
      for (const id of ids) unsaved.delete(id);
      saveQueue();
      return true;
    } catch { return false; }
  }
  let feedRequest = 0;
  let deferredFeed = false;
  let deferredResize = false;
  const reader = window.createBriefReader(
    id => [...state.breaking, ...state.items].find(item => item.id === id),
    open => {
      if (open) {
        clearBoardTimer();
        clearSpotlightTimer();
        els.spotlightBarFill.style.transition = 'none';
        els.spotlightBarFill.style.width = '0%';
        return;
      }
      if (deferredFeed) {
        deferredFeed = false;
        void loadFeed(true);
      }
      if (deferredResize) {
        deferredResize = false;
        render(false);
      } else if (state.mode === 'board') startBoardCountdown();
      else if (state.mode === 'spotlight') startSpotlightCountdown();
    }
  );

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function relativeTime(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'NOW';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}M`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}H`;
    const days = Math.floor(hours / 24);
    return `${days}D`;
  }

  function formatTokens(n) {
    const val = Number(n) || 0;
    if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
    if (val >= 1e6) return `${(val / 1e6).toFixed(val >= 1e8 ? 0 : 1)}M`;
    if (val >= 1e3) return `${(val / 1e3).toFixed(val >= 1e5 ? 0 : 1)}K`;
    return String(Math.round(val));
  }

  function formatUsd(n) {
    const val = Number(n) || 0;
    if (val >= 1000) return `$${Math.round(val).toLocaleString('en-US')}`;
    if (val >= 100) return `$${val.toFixed(0)}`;
    if (val >= 10) return `$${val.toFixed(1)}`;
    return `$${val.toFixed(2)}`;
  }

  function formatResetTime(iso) {
    const d = new Date(iso);
    if (!iso || !Number.isFinite(d.getTime())) return '';
    if (d.getTime() <= Date.now()) return '等待同步';
    const date = d.toDateString() === new Date().toDateString() ? '今天' : (d.getMonth() + 1) + '月' + d.getDate() + '日';
    const pad = x => String(x).padStart(2, '0');
    return date + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' 重置';
  }

  function proxyImageUrl(raw) {
    return `/api/image?url=${encodeURIComponent(raw)}`;
  }

  function pickCopy(item) {
    const post = window.voidfeedPost(item);
    if (post) return { ...post, subClass: 'post-zh', originalRef: '' };
    const hasZhSummary = Boolean(item.summaryZh);
    const shortPost = item.sourceId === 'x-watch' && !item.summary && item.title.length <= 70;
    const hasZhTitle = Boolean(item.titleZh);
    if (state.lang === 'zh' && (hasZhTitle || hasZhSummary)) {
      return {
        primary: item.titleZh || item.summaryZh,
        secondary: shortPost ? item.title : hasZhTitle && hasZhSummary ? item.summaryZh : '',
        subClass: 'is-zh-summary',
        originalRef: '',
      };
    }
    if (state.lang === 'bilingual' && (hasZhTitle || hasZhSummary)) {
      return {
        primary: item.titleZh || item.summaryZh,
        secondary: hasZhTitle && hasZhSummary && !shortPost ? item.summaryZh : '',
        subClass: 'is-zh-summary',
        originalRef: item.title,
      };
    }
    return {
      primary: item.title,
      secondary: item.summary || '',
      subClass: '',
      originalRef: '',
    };
  }

  // Measure the actual rows in this font, language, and safe area. A fixed
  // item count used to put the last headline below the Dock on short displays.
  function paginateBoard(fillTo) {
    const measure = document.createElement('div');
    measure.className = 'board-list board-measure';
    measure.setAttribute('aria-hidden', 'true');
    const rows = prioritizeHighlights(state.board.rows, upcomingHighlights);
    upcomingHighlights = [];
    const limit = Math.max(1, state.pageSize - Number(!!state.board.lead));
    measure.innerHTML = rows.map(item => renderRowHtml(item, true)).join('');
    els.boardStage.append(measure);
    const room = els.boardStage.clientHeight - 2;
    const heights = new Map(Array.from(measure.children, (el, i) =>
      [rows[i].id, el.getBoundingClientRect().height]));
    measure.remove();
    const plan = boardPages(rows, heights, room, limit, state.boardPages, state.boardPage, shown, Date.now(), fillTo);
    state.boardPages = plan.pages;
    state.boardPage = plan.index;
  }

  function totalBoardPages() {
    return Math.max(1, state.boardPages.length);
  }

  function currentBoardItems() {
    return state.boardPages[state.boardPage] || [];
  }

  function applyDisplayClasses() {
    document.body.classList.remove(
      'mode-board',
      'mode-stream',
      'mode-spotlight',
      'theme-editorial',
      'theme-terminal',
      'align-center',
      'align-left',
      'align-right'
    );
    document.body.classList.add(`mode-${state.mode}`, `theme-${state.theme}`, `align-${state.align}`);
    document.body.classList.toggle('is-paused', state.paused);
    document.body.classList.toggle('has-usage', state.showUsage);

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--safe-top', `${state.safeMargin.top}px`);
    rootStyle.setProperty('--safe-bottom', `${state.safeMargin.bottom}px`);
    rootStyle.setProperty('--safe-left', `${state.safeMargin.left}px`);
    rootStyle.setProperty('--safe-right', `${state.safeMargin.right}px`);

    els.ambientHud.classList.toggle('is-hidden', !state.showStatusBar);
    els.safeGuide.hidden = params.get('safeGuide') !== '1';

    const modeLabels = { board: '分页', spotlight: '单条', stream: '滚动' };
    const langLabels = { zh: '中文', bilingual: '双语', original: 'EN' };
    els.btnMode.textContent = modeLabels[state.mode] || '分页';
    els.btnLang.textContent = langLabels[state.lang] || '中文';
    els.btnImages.textContent = state.showImages ? '配图:开' : '配图:关';
    els.btnUsage.textContent = state.showUsage ? '侧栏:开' : '侧栏:关';
    els.btnPause.textContent = state.paused ? '继续' : '暂停';

    const showBatchControls = state.mode === 'board' || state.mode === 'spotlight';
    els.btnNextBatch.style.display = showBatchControls ? 'inline-block' : 'none';
    els.btnNextBatch.textContent = state.mode === 'spotlight' ? '下一条' : '换一批';
    els.btnDismissBatch.style.display = state.mode === 'board' ? 'inline-block' : 'none';
  }

  function buildMetaHtml(item, includeDot, isLead) {
    const parts = [];
    if (includeDot) {
      parts.push(`<span class="spotlight-dot ${item.hot || item.breaking ? 'is-hot' : ''}"></span>`);
    }
    const isX = String(item.sourceLabel || '').startsWith('X');
    parts.push(`<span class="signal-source ${isX ? 'is-x' : ''}">${escapeHtml(item.sourceLabel)}</span>`);
    if (isLead) {
      const label = state.board.kind === 'digest' ? '过去 24 小时' : '重点';
      parts.unshift(`<span class="lead-marker">${label}</span>`, '<span class="signal-sep">·</span>');
    }
    if (item.postText) parts.push('<span class="signal-sep">·</span>', '<span>原帖</span>');
    if (item.alsoOn && item.alsoOn.length > 0) {
      const sources = item.alsoOn.slice(0,2).join(' · ') + (item.alsoOn.length > 2 ? ' 等' + item.alsoOn.length + ' 家' : '');
      parts.push(`<span class="signal-also">+${escapeHtml(sources)}</span>`);
    }
    if (item.author && item.sourceId !== 'hn-ai') {
      parts.push('<span class="signal-sep">·</span>');
      parts.push(`<span class="signal-author">${escapeHtml(item.author)}</span>`);
    }
    const rel = item.sourceId === 'github-ai' ? '今日趋势' : relativeTime(item.publishedAt);
    if (rel) {
      parts.push('<span class="signal-sep">·</span>');
      parts.push(`<span>${escapeHtml(rel)}</span>`);
    }
    return parts.join('');
  }

  function renderRowHtml(item, measuring = false) {
    const copy = pickCopy(item);
    const subHtml = copy.secondary
      ? `<p class="signal-sub ${copy.subClass}">${escapeHtml(copy.secondary)}</p>`
      : '';
    const origHtml = copy.originalRef
      ? `<p class="signal-sub is-original-sub">${escapeHtml(copy.originalRef)}</p>`
      : '';
    const thumbnail = measuring ? '' : `<img class="signal-thumb" src="${escapeHtml(proxyImageUrl(item.imageUrl || ''))}" alt="" />`;
    const imgHtml = state.showImages && item.imageUrl ? `<div class="signal-thumb-wrap">${thumbnail}</div>` : '';
    return `
      <article class="signal-row ${item.hot ? 'is-hot' : ''}" data-id="${escapeHtml(item.id)}">
        <button type="button" class="signal-link brief-trigger" data-brief="${escapeHtml(item.id)}" aria-expanded="false">
          <div class="signal-main">
            <div class="signal-meta">${buildMetaHtml(item, false, false)}</div>
            <h2 class="signal-title${item.postText ? ' post-preview' : ''}">${escapeHtml(copy.primary)}</h2>
            ${subHtml}
            ${origHtml}
          </div>
          ${imgHtml}
        </button>
        <button class="signal-dismiss" type="button" data-dismiss="${escapeHtml(item.id)}" title="标为已看" aria-label="Mark as read">×</button>
      </article>
    `;
  }

  function renderBreakingRowHtml(item) {
    const copy = pickCopy(item);
    const subHtml = copy.secondary
      ? `<p class="breaking-sub${item.postText ? ' post-zh' : ''}">${escapeHtml(copy.secondary)}</p>`
      : '';
    const imgHtml =
      state.showImages && item.imageUrl
        ? `<div class="signal-thumb-wrap"><img class="signal-thumb" src="${escapeHtml(proxyImageUrl(item.imageUrl))}" alt="" /></div>`
        : '';
    return `
      <article class="breaking-item" data-id="${escapeHtml(item.id)}">
        <button type="button" class="breaking-link brief-trigger" data-brief="${escapeHtml(item.id)}" aria-expanded="false">
          <div class="breaking-main">
            <div class="signal-meta">${buildMetaHtml(item, false, true)}</div>
            <h2 class="breaking-title${item.postText ? ' post-preview' : ''}">${escapeHtml(copy.primary)}</h2>
            ${subHtml}
          </div>
          ${imgHtml}
        </button>
        <button class="signal-dismiss" type="button" data-dismiss="${escapeHtml(item.id)}" title="标为已看" aria-label="Mark as read">×</button>
      </article>
    `;
  }

  function wireRowInteractions(container) {
    container.querySelectorAll('img.signal-thumb').forEach((img) => {
      const wrap = img.closest('.signal-thumb-wrap');
      const hide = () => {
        if (wrap) wrap.remove();
      };
      img.addEventListener('error', hide, { once: true });
      img.addEventListener(
        'load',
        () => {
          if (img.naturalWidth < 110 || img.naturalHeight < 70) hide();
        },
        { once: true }
      );
    });

    container.querySelectorAll('button[data-dismiss]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = btn.dataset.dismiss;
        const row = btn.closest('.signal-row, .breaking-item');
        if (!id || btn.disabled) return;
        btn.disabled = true;
        if (row) row.classList.add('is-dismissing');
        void dismissIds([id], true);
      });
    });
  }

  /* ---------- Zone 1: Breaking News ---------- */

  function renderBreaking() {
    const { lead, kind } = state.board;
    els.breakingZone.hidden = !lead;
    els.breakingZone.dataset.kind = kind || '';
    els.breakingList.innerHTML = lead ? renderBreakingRowHtml(lead) : '';
    if (lead) wireRowInteractions(els.breakingList);
  }

  /* ---------- Zone 2: Feed Modes ---------- */

  function clearBoardTimer() {
    if (state.boardTimer) {
      clearTimeout(state.boardTimer);
      state.boardTimer = null;
    }
  }

  function startBoardCountdown() {
    clearBoardTimer();
    const canAutoRotate =
      state.mode === 'board' &&
      state.rotateSeconds > 0 &&
      (recap || totalBoardPages() > 1) &&
      !state.paused &&
      !state.boardHover && !reader.active;

    if (!canAutoRotate) return;

    const ms = Math.max(8, state.rotateSeconds) * 1000;
    const next = recap ? null : nextRotation(state.boardPages, state.boardPage, shown, ms);
    state.boardTimer = setTimeout(() => {
      if (state.mode === 'board' && !reader.active && !state.paused && !state.boardHover) {
        if (recap) leaveRecap();
        else if (next) advanceBoardPage(next.page - state.boardPage);
      }
    }, next?.delay ?? ms);
  }

  let boardMarkup;
  function renderBoard(animate = false) {
    clearBoardTimer();
    if (recap) {
      boardMarkup = undefined;
      const batch = state.board.rows;
      const label = recap.refilled ? '今日回顾' : '过去 24 小时';
      els.boardList.innerHTML = '<div class="recap-title"><span>' + label + ' · ' +
        (batch.length ? batch.length + (recap.refilled ? ' 条' : ' 件值得关注的事') : '暂无重要更新') +
        ' · 共 ' + (state.breaking.length + state.items.length) + ' 条未读' +
        '</span><button class="brief-action" id="endRecap">返回信息流 →</button></div>' +
        batch.map(item=>renderRowHtml(item)).join('');
      document.getElementById('endRecap').onclick = leaveRecap;
      rememberScreen(batch);
      wireRowInteractions(els.boardList);
      startBoardCountdown();
      return;
    }
    if (!state.boardPages.length) {
      els.boardList.innerHTML = '';
      return;
    }

    const paint = () => {
      if (reader.active) return;
      const batch = currentBoardItems();
      rememberScreen(state.board.lead ? [state.board.lead, ...batch] : batch);
      // The server often confirms the exact screen already painted on ×.
      // Keep its click targets alive while the user dismisses the next row.
      const markup = batch.map(item => renderRowHtml(item)).join('');
      if (markup !== boardMarkup || !els.boardList.childElementCount) {
        els.boardList.innerHTML = markup;
        boardMarkup = markup;
        wireRowInteractions(els.boardList);
      }
      els.boardList.dataset.page = String(state.boardPage + 1);
      els.boardList.dataset.pages = String(totalBoardPages());
      startBoardCountdown();
    };

    if (!animate) {
      paint();
      return;
    }

    els.boardList.classList.add('is-switching');
    setTimeout(() => {
      paint();
      requestAnimationFrame(() => {
        els.boardList.classList.remove('is-switching');
      });
    }, 240);
  }

  function advanceBoardPage(delta = 1) {
    if (recap) return leaveRecap();
    const pages = totalBoardPages();
    if (pages <= 1) return;
    rememberScreen(currentBoardItems());
    state.boardPage = (state.boardPage + delta + pages) % pages;
    renderBoard(true);
  }

  function renderStream() {
    if (state.board.rows.length === 0) {
      els.streamTrack.innerHTML = '';
      return;
    }

    const rowsHtml = state.board.rows.map(item => renderRowHtml(item)).join('');
    els.streamTrack.innerHTML = `
      <div class="stream-group" id="streamGroupPrimary">${rowsHtml}</div>
      <div class="stream-group" aria-hidden="true">${rowsHtml}</div>
    `;
    wireRowInteractions(els.streamTrack);

    requestAnimationFrame(() => {
      const primary = document.getElementById('streamGroupPrimary');
      if (!primary) return;
      const heightPx = primary.getBoundingClientRect().height;
      const pxPerSec = Math.max(6, Math.min(48, 15 * state.speed));
      const durationSec = Math.max(24, Math.round(heightPx / pxPerSec));
      document.documentElement.style.setProperty('--stream-duration', `${durationSec}s`);
    });
  }

  function clearSpotlightTimer() {
    if (state.spotlightTimer) {
      clearTimeout(state.spotlightTimer);
      state.spotlightTimer = null;
    }
  }

  function renderSpotlightItem(index) {
    clearSpotlightTimer();
    if (state.board.rows.length === 0) return;

    const total = state.board.rows.length;
    state.spotlightIndex = ((index % total) + total) % total;
    const item = state.board.rows[state.spotlightIndex];
    const copy = pickCopy(item);

    els.spotlightCard.classList.remove('is-visible');
    els.spotlightCard.classList.add('is-leaving');

    setTimeout(() => {
      if (reader.active || state.mode !== 'spotlight') return;
      els.spotlightLink.dataset.brief = item.id;
      els.spotlightDismiss.dataset.id = item.id;
      els.spotlightMeta.innerHTML = buildMetaHtml(item, true, false);
      els.spotlightTitle.textContent = copy.primary;
      els.spotlightTitle.classList.toggle('post-preview', !!item.postText);
      els.spotlightSummary.classList.toggle('post-zh', !!item.postText);
      els.spotlightSummary.textContent = copy.secondary;
      els.spotlightSummary.style.display = copy.secondary ? (item.postText ? '-webkit-box' : 'block') : 'none';
      els.spotlightOriginal.textContent = copy.originalRef;
      els.spotlightOriginal.style.display = copy.originalRef ? 'block' : 'none';

      if (state.showImages && item.imageUrl) {
        els.spotlightImg.onload = () => {
          if (els.spotlightImg.naturalWidth < 120 || els.spotlightImg.naturalHeight < 80) {
            els.spotlightMedia.classList.remove('has-img');
          } else {
            els.spotlightMedia.classList.add('has-img');
          }
        };
        els.spotlightImg.onerror = () => {
          els.spotlightMedia.classList.remove('has-img');
        };
        els.spotlightImg.src = proxyImageUrl(item.imageUrl);
        els.spotlightMedia.classList.add('has-img');
      } else {
        els.spotlightMedia.classList.remove('has-img');
        els.spotlightImg.removeAttribute('src');
      }

      els.spotlightCounter.textContent = `${String(state.spotlightIndex + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;

      els.spotlightCard.classList.remove('is-leaving');
      requestAnimationFrame(() => {
        els.spotlightCard.classList.add('is-visible');
      });

      startSpotlightCountdown();
    }, 260);
  }

  function startSpotlightCountdown() {
    clearSpotlightTimer();
    const ms = Math.max(4, state.spotlightSeconds) * 1000;
    els.spotlightBarFill.style.transition = 'none';
    els.spotlightBarFill.style.width = '0%';

    if (reader.active || state.paused || state.spotlightHover) return;

    requestAnimationFrame(() => {
      els.spotlightBarFill.style.transition = `width ${ms}ms linear`;
      els.spotlightBarFill.style.width = '100%';
    });

    state.spotlightTimer = setTimeout(() => {
      if (state.mode === 'spotlight' && !state.paused && !state.spotlightHover) {
        renderSpotlightItem(state.spotlightIndex + 1);
      }
    }, ms);
  }

  /* ---------- Zone 3: AI Usage Rail ---------- */

  function remainingQuota(win) {
    if (!win) return null;
    const value = Number.isFinite(win.remainingPercent) ? win.remainingPercent
      : Number.isFinite(win.usedPercent) ? 100 - win.usedPercent : null;
    return value === null ? null : Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
  }

  function buildProviderTooltip(provider) {
    const models = Object.entries(provider.last30d?.byModel || {})
      .sort((a, b) => (b[1].estimatedCostUsd || 0) - (a[1].estimatedCostUsd || 0))
      .slice(0, 4)
      .map(([m, v]) => `${m}: ${formatTokens(v.totalTokens)} (${formatUsd(v.estimatedCostUsd)})`)
      .join('\n');
    const todayIn = formatTokens(provider.today?.uncachedInputTokens || 0);
    const todayCache = formatTokens(provider.today?.cachedInputTokens || 0);
    const todayOut = formatTokens(provider.today?.outputTokens || 0);
    const costs = [provider.today, provider.last30d].map(stat => formatUsd(stat?.estimatedCostUsd) + ' / ' + formatTokens(stat?.totalTokens) + ' tokens');
    return `今日 ≈ ${costs[0]}\n近 30 天 ≈ ${costs[1]}\n今日明细: 新输入 ${todayIn} / 缓存 ${todayCache} / 输出 ${todayOut}${models ? `\n近30天主力模型:\n${models}` : ''}`;
  }

  function renderQuotaBarRow(label, win, fallbackText) {
    const remaining = remainingQuota(win);
    if (remaining === null) {
      if (!fallbackText) return '';
      return `
        <div class="quota-row">
          <div class="quota-row-top">
            <span class="quota-label">${escapeHtml(label)}</span>
            <span class="quota-note">${escapeHtml(fallbackText)}</span>
          </div>
        </div>
      `;
    }
    const sev = remaining <= 10 ? 'is-high' : remaining <= 30 ? 'is-warn' : '';
    const reset = formatResetTime(win.resetsAt);
    return `
      <div class="quota-row">
        <div class="quota-row-top">
          <span class="quota-label">${escapeHtml(label)}</span>
          <span class="quota-pct ${sev}">${remaining}%</span>
          <span class="quota-reset">${escapeHtml(reset)}</span>
        </div>
        <div class="quota-bar" role="meter" aria-label="${escapeHtml(label)}剩余额度"
             aria-valuemin="0" aria-valuemax="100" aria-valuenow="${remaining}" title="剩余 ${remaining}%">
          <div class="quota-bar-fill ${sev}" style="width: ${remaining}%"></div>
        </div>
      </div>
    `;
  }

  function renderUsage() {
    const data = state.usage;
    if (!data || data.enabled === false) return;

    const providers = [...(data.providers || [])].sort((a, b) => Number(b.id === 'codex') - Number(a.id === 'codex'));
    const age = relativeTime(data.updatedAt);
    els.btnUsageRefresh.title = age ? '刷新额度 · 上次同步 ' + age : '刷新额度';

    if (data.totals) {
      els.totalTodayUsd.textContent = `≈ ${formatUsd(data.totals.today?.estimatedCostUsd || 0)}`;
      els.totalTodayTok.textContent = `${formatTokens(data.totals.today?.totalTokens || 0)} tokens`;
      els.total30dUsd.textContent = `≈ ${formatUsd(data.totals.last30d?.estimatedCostUsd || 0)}`;
      els.total30dTok.textContent = `${formatTokens(data.totals.last30d?.totalTokens || 0)} tokens`;
    }

    if (!providers.length) {
      els.usageProviders.innerHTML = '<div class="usage-loading">正在读取用量…</div>';
      return;
    }

    els.usageProviders.innerHTML = providers
      .map((p) => {
        const tag = p.plan ? p.plan.toUpperCase() : p.id === 'agy' ? 'GEMINI' : 'CLI';
        const dotClass = !p.ok ? 'is-err' : p.quotaSource === 'cache' ? 'is-cache' : '';
        const stateText = !p.ok ? 'OFFLINE' : p.quotaSource === 'live' ? 'LIVE' : p.quotaSource === 'cache' ? 'CACHED' : 'LOCAL';
        const weeklyFallback = p.error ? '暂不可用' : '暂无额度';

        const extraQuota = (p.extraGroups || [])
          .flatMap((g) => {
            const name = g.name.replace(/\s+models?/i, '');
            const h5 = remainingQuota(g.fiveHour), wk = remainingQuota(g.weekly);
            if ((h5 ?? 100) === 100 && (wk ?? 100) === 100) return [];
            const parts = [h5 !== null && `5H ${h5}%`, wk !== null && `7D ${wk}%`];
            return [`${name} ${parts.filter(Boolean).join(' · ')}`];
          })
          .join(' / ');

        return `
          <section class="provider-block" title="${escapeHtml(buildProviderTooltip(p))}">
            <div class="provider-head">
              <div class="provider-title-wrap">
                <span class="provider-name">${escapeHtml(p.name)}</span>
                <span class="provider-tag">${escapeHtml(tag)}</span>
              </div>
              <span class="provider-state" ${p.ok && p.quotaSource === 'live' ? 'hidden' : ''}>
                <span class="provider-dot ${dotClass}"></span>
                <span>${escapeHtml(stateText)}</span>
              </span>
            </div>
            ${p.id === 'claude'
              ? `<div class="provider-extra">今日 ${formatTokens(p.today.totalTokens)} · 近 30 天 ${formatTokens(p.last30d.totalTokens)} tokens</div>`
              : renderQuotaBarRow('5 小时', p.fiveHour) + renderQuotaBarRow('周额度', p.weekly, weeklyFallback)}
            ${extraQuota ? `<div class="provider-extra">${escapeHtml(extraQuota)}</div>` : ''}
          </section>
        `;
      })
      .join('');
  }

  /* ---------- X Auth Status Display ---------- */

  function renderXStatus() {
    const st = state.xStatus;
    if (!st) return;

    els.xRailDot.classList.remove('is-live', 'is-busy');
    els.xRailAction.hidden = st.mode === 'watch';
    if (st.mode === 'watch') {
      els.xRailDot.classList.toggle('is-live', !st.error && st.watch.state === 'active' &&
        (!st.session || ['active', 'always'].includes(st.session)));
      els.xRailText.textContent = st.error || st.watch.error ? 'X API · 查询失败' :
        `X API · 入选 ${st.count} 条`;
      els.btnXAuth.textContent = 'X API';
      return;
    }
    if (st.mode === 'extension') {
      els.xRailText.textContent = st.count ? `X · ${st.count} 条` : 'X · Chrome 扩展';
      els.xRailAction.textContent = st.count ? '管理' : '连接 X';
      els.btnXAuth.textContent = st.count ? '管理 X' : '连接 X';
      return;
    }
    if (st.loggingIn) {
      els.xRailDot.classList.add('is-busy');
      els.xRailText.textContent = 'X · 等待 Chrome 登录…';
      els.xRailAction.textContent = '登录中';
      els.btnXAuth.textContent = 'X 登录中…';
    } else if (st.loggedIn) {
      els.xRailDot.classList.add('is-live');
      const handle = st.handle || '已连接';
      els.xRailText.textContent = `X · ${handle}`;
      els.xRailAction.textContent = '管理';
      els.btnXAuth.textContent = `X ${handle}`;
    } else {
      els.xRailText.textContent = st.lastError ? 'X · 登录已失效' : 'X · 未登录';
      els.xRailAction.textContent = '登录 X';
      els.btnXAuth.textContent = '登录 X';
    }
  }

  function triggerXAction() {
    window.open('/archive#x', '_blank', 'noopener,noreferrer');
  }

  /* ---------- Status & Dismiss Actions ---------- */

  function render(animateBoard = false, fillTo = 0) {
    if (reader.active) reader.close();
    applyDisplayClasses();
    const exposure = state.mode === 'board' && state.board ? { seen: shown, leadId: state.board.lead?.id } : undefined;
    state.board = selectBoard(state.breaking, state.items, state.breakingHours, Date.now(),
      state.mode === 'board', state.headlineOrder, exposure);
    if (state.mode !== 'board') recap = null;
    if (recap) {
      const all = [...state.breaking,...state.items];
      const { recap: updated, rows } = refillRecap(recap, all, shown);
      recap = updated;
      if (rows.length || (recapRequested && !recap.ids.length && all.length)) {
        state.board = { rows, expiresAt:Infinity };
      } else recap = null;
    }
    renderBreaking();

    const hasFeedItems = state.board.rows.length > 0;
    const hasAnyItems = !!recap || hasFeedItems || !els.breakingZone.hidden;
    els.emptyState.classList.toggle('is-hidden', hasAnyItems);
    els.emptyActions.classList.toggle('is-visible', !hasAnyItems);
    if (!hasAnyItems) els.emptyLabel.textContent = '暂无新内容';

    if (state.mode === 'board' && !recap) paginateBoard(fillTo);
    renderXStatus();

    clearBoardTimer();
    clearSpotlightTimer();
    if (!hasFeedItems && !recap) {
      els.boardList.innerHTML = '';
      els.streamTrack.innerHTML = '';
      els.spotlightCard.classList.remove('is-visible');
      return;
    }

    if (state.mode === 'board') {
      renderBoard(animateBoard);
    } else if (state.mode === 'stream') {
      renderStream();
    } else {
      renderSpotlightItem(state.spotlightIndex);
    }
  }

  async function dismissIds(ids, animate = false) {
    ids = [...new Set(ids)].filter(id => !pendingDismissals.has(id));
    if (!ids.length) return;
    for (const id of ids) {
      pendingDismissals.add(id);
      unsaved.add(id);
    }
    saveQueue();
    clearBoardTimer();
    // An old feed response must not undo local clicks, even during the fade.
    feedRequest++;
    const saving = saveDismissals(ids);
    if (animate) await new Promise(resolve => setTimeout(resolve, 180));
    const fillTo = animate && state.mode === 'board' ? state.pageSize : 0;
    state.breaking = state.breaking.filter(it => !pendingDismissals.has(it.id));
    state.items = state.items.filter(it => !pendingDismissals.has(it.id));
    if (!reader.active) render(state.mode === 'board' && ids.length > 1, fillTo);
    else deferredFeed = true;

    try {
      if (await saving) return;
      for (const delay of [500, 1000]) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (await saveDismissals(ids)) return;
      }
      console.warn('Read status queued for the next feed sync.');
    } finally {
      for (const id of ids) pendingDismissals.delete(id);
      if (!pendingDismissals.size) void loadFeed(true);
    }
  }

  function parseSafeInt(paramKey, fallback) {
    const v = Number.parseInt(params.get(paramKey) ?? '', 10);
    return Number.isFinite(v) && v >= 0 && v <= 600 ? v : fallback;
  }

  function mergeDisplayConfig(display) {
    if (!display) return;
    state.breakingHours = display.breakingMaxAgeHours ?? 36;
    state.mode = params.get('mode') || display.mode || state.mode;
    state.theme = params.get('theme') || display.theme || state.theme;
    state.lang = params.get('lang') || display.lang || state.lang;
    state.align = params.get('align') || display.alignment || state.align;

    const speedParam = Number.parseFloat(params.get('speed') ?? '');
    state.speed = Number.isFinite(speedParam) && speedParam > 0 ? speedParam : display.speed ?? 1.0;

    const sizeParam = Number.parseInt(params.get('size') ?? '', 10);
    state.pageSize =
      Number.isFinite(sizeParam) && sizeParam >= 2 && sizeParam <= 10
        ? sizeParam
        : display.pageSize ?? 5;

    const rotateParam = Number.parseInt(params.get('rotate') ?? '', 10);
    state.rotateSeconds =
      Number.isFinite(rotateParam) && rotateParam >= 0
        ? rotateParam
        : display.rotateSeconds ?? 45;

    const spotParam = Number.parseInt(params.get('seconds') ?? '', 10);
    state.spotlightSeconds =
      Number.isFinite(spotParam) && spotParam >= 4 ? spotParam : display.spotlightSeconds ?? 14;

    if (params.has('status')) {
      state.showStatusBar = params.get('status') !== '0' && params.get('status') !== 'false';
    } else if (typeof display.showStatusBar === 'boolean') {
      state.showStatusBar = display.showStatusBar;
    }

    if (params.has('images')) {
      state.showImages = params.get('images') !== '0' && params.get('images') !== 'false';
    } else if (typeof display.showImages === 'boolean') {
      state.showImages = display.showImages;
    }

    if (params.has('usage')) {
      state.showUsage = params.get('usage') !== '0' && params.get('usage') !== 'false';
    } else if (typeof display.showUsage === 'boolean') {
      state.showUsage = display.showUsage;
    }

    if (display.safeMargin) {
      state.safeMargin = {
        top: parseSafeInt('safeTop', display.safeMargin.top ?? 32),
        bottom: parseSafeInt('safeBottom', display.safeMargin.bottom ?? 44),
        left: parseSafeInt('safeLeft', display.safeMargin.left ?? 40),
        right: parseSafeInt('safeRight', display.safeMargin.right ?? 40),
      };
    }
  }

  let stopMusic;
  async function loadFeed(preserveMode = false) {
    if (pendingDismissals.size) return;
    const request = ++feedRequest;
    if (reader.active) { deferredFeed = true; return; }
    try {
      if (unsaved.size) await saveDismissals([...unsaved]);
      if (request !== feedRequest) return;
      const res = await fetch(recapRequested && !lastRecap ? '/api/feed?recap=1' : '/api/feed', { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      if (request !== feedRequest) return;
      if (reader.active) { deferredFeed = true; return; }
      const usageEnabled = data.usageEnabled === true;
      const musicEnabled = data.musicEnabled === true;
      const changed = usageEnabled !== state.usageEnabled || musicEnabled !== state.musicEnabled;
      if (!preserveMode || state.version == null || changed) mergeDisplayConfig(data.display);
      els.btnUsage.hidden = !usageEnabled && !musicEnabled;
      if (els.btnUsage.hidden) state.showUsage = false;
      if (changed) {
        state.usageEnabled = usageEnabled;
        state.musicEnabled = musicEnabled;
        if (usageEnabled) void loadUsage();
        stopMusic?.();
        stopMusic = musicEnabled ? initMusicRail(usageEnabled) : undefined;
      }
      acceptRecap(data.recap);
      reader.configure(data.reader);
      state.headlineOrder = data.headlineOrder;
      const unread = item => !unsaved.has(item.id) && !item.relatedIds?.some(id => unsaved.has(id));
      state.breaking = Array.isArray(data.breaking) ? data.breaking.filter(unread) : [];
      state.items = Array.isArray(data.items) ? data.items.filter(unread) : [];

      // Optional preview mode (?breaking=demo) when user wants to test Breaking layout on quiet days
      if (params.get('breaking') === 'demo' && state.breaking.length === 0 && state.items.length > 0) {
        const sample = { ...state.items[0], breaking: true, breakingReason: '重点演示' };
        state.breaking = [sample];
        state.items = state.items.slice(1);
      }

      state.version = data.version;
      state.totalCount = data.totalCount ?? state.items.length;
      state.updatedAt = data.updatedAt;
      if (data.xStatus) state.xStatus = data.xStatus;
      render(false);
      return true;
    } catch {
      // keep existing items on transient disconnect
      return false;
    }
  }

  async function loadUsage(force = false) {
    if (!state.usageEnabled) return;
    try {
      if (force) els.btnUsageRefresh.disabled = true;
      const res = await fetch(force ? '/api/usage/refresh' : '/api/usage', {
        method: force ? 'POST' : 'GET',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      state.usage = data;
      renderUsage();
      if (!force && !data.paused && data.enabled !== false && (!data.providers || data.providers.length === 0)) {
        setTimeout(() => void loadUsage(false), 3000);
      }
    } catch {
      // ignore transient error
    } finally {
      if (force) els.btnUsageRefresh.disabled = false;
    }
  }

  function connectEvents() {
    const es = new EventSource('/api/events');
    es.addEventListener('connected', ev => {
      if (state.version != null && state.version !== JSON.parse(ev.data).version) void loadFeed(true);
    });
    es.addEventListener('update', () => {
      void loadFeed(true);
    });
    es.addEventListener('usage', () => {
      void loadUsage(false);
    });
    es.addEventListener('x-status', (ev) => {
      try {
        state.xStatus = JSON.parse(ev.data);
        renderXStatus();
      } catch {
        // ignore
      }
    });
    es.onerror = () => {
      es.close();
      setTimeout(connectEvents, 5000);
    };
  }

  // Controls
  els.ambientHud.addEventListener('click', () => reader.close(), true);
  els.btnNextBatch.addEventListener('click', () => {
    if (state.mode === 'board') {
      advanceBoardPage(1);
    } else if (state.mode === 'spotlight') {
      renderSpotlightItem(state.spotlightIndex + 1);
    }
  });

  els.btnDismissBatch.addEventListener('click', () => {
    if (state.mode !== 'board') return;
    const ids = (recap ? state.board.rows : currentBoardItems()).map((it) => it.id);
    if (ids.length > 0) {
      recap = null;
      void dismissIds(ids);
    }
  });

  els.btnPause.addEventListener('click', () => {
    state.paused = !state.paused;
    applyDisplayClasses();
    if (state.mode === 'board') {
      if (state.paused) clearBoardTimer();
      else startBoardCountdown();
    } else if (state.mode === 'spotlight') {
      if (state.paused) clearSpotlightTimer();
      else startSpotlightCountdown();
    }
  });

  els.btnMode.addEventListener('click', () => {
    const order = ['board', 'spotlight', 'stream'];
    const idx = order.indexOf(state.mode);
    state.mode = order[(idx + 1) % order.length];
    render(false);
  });

  els.btnLang.addEventListener('click', () => {
    const order = ['zh', 'bilingual', 'original'];
    const idx = order.indexOf(state.lang);
    state.lang = order[(idx + 1) % order.length];
    render(false);
  });

  els.btnImages.addEventListener('click', () => {
    state.showImages = !state.showImages;
    render(false);
  });

  els.btnUsage.addEventListener('click', () => {
    if (els.btnUsage.hidden) return;
    state.showUsage = !state.showUsage;
    render(false);
    if (state.showUsage && !state.usage) void loadUsage(false);
  });

  els.btnXAuth.addEventListener('click', () => {
    void triggerXAction();
  });

  els.xRailAction.addEventListener('click', () => {
    void triggerXAction();
  });

  els.btnUsageRefresh.addEventListener('click', () => {
    void loadUsage(true);
  });

  els.spotlightDismiss.addEventListener('click', () => {
    const id = els.spotlightDismiss.dataset.id;
    if (id) void dismissIds([id]);
  });

  els.btnEmptyRefresh.addEventListener('click', async () => {
    const button = els.btnEmptyRefresh;
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '捕获中…';
    try {
      const res = await fetch('/api/refresh', { method: 'POST' });
      if (!res.ok) throw new Error('Refresh failed');
      if (await loadFeed(true) === false) throw new Error('Feed unavailable');
      if (els.emptyActions.classList.contains('is-visible')) els.emptyLabel.textContent = '暂时没有新内容';
    } catch {
      els.emptyLabel.textContent = '捕获失败，请稍后重试';
    } finally {
      button.disabled = false;
      button.textContent = '继续捕获';
    }
  });

  els.boardStage.addEventListener('mouseenter', () => {
    state.boardHover = true;
    clearBoardTimer();
  });

  els.boardStage.addEventListener('mouseleave', () => {
    state.boardHover = false;
    if (state.mode === 'board' && !state.paused) {
      startBoardCountdown();
    }
  });

  els.spotlightStage.addEventListener('mouseenter', () => {
    state.spotlightHover = true;
    clearSpotlightTimer();
  });

  els.spotlightStage.addEventListener('mouseleave', () => {
    state.spotlightHover = false;
    if (state.mode === 'spotlight' && !state.paused) {
      startSpotlightCountdown();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (reader.active || e.defaultPrevented || e.target.matches?.('input') || (e.key === ' ' && e.target.closest?.('button, a'))) return;
    if (e.key === 'm' || e.key === 'M') {
      els.btnMode.click();
    } else if (e.key === 'l' || e.key === 'L') {
      els.btnLang.click();
    } else if (e.key === 'i' || e.key === 'I') {
      els.btnImages.click();
    } else if (e.key === 'u' || e.key === 'U') {
      els.btnUsage.click();
    } else if (e.key === 't' || e.key === 'T') {
      state.theme = state.theme === 'editorial' ? 'terminal' : 'editorial';
      render(false);
    } else if (e.key === ' ') {
      e.preventDefault();
      els.btnPause.click();
    } else if (e.key === 'n' || e.key === 'N' || e.key === 'ArrowRight') {
      if (state.mode === 'board') advanceBoardPage(1);
      else if (state.mode === 'spotlight') renderSpotlightItem(state.spotlightIndex + 1);
    } else if (e.key === 'ArrowLeft') {
      if (state.mode === 'board') advanceBoardPage(-1);
      else if (state.mode === 'spotlight') renderSpotlightItem(state.spotlightIndex - 1);
    } else if (e.key === 'x' || e.key === 'X') {
      if (state.mode === 'board') els.btnDismissBatch.click();
      else if (state.mode === 'spotlight') els.spotlightDismiss.click();
    } else if (e.key === 'r' || e.key === 'R') {
      void fetch('/api/refresh', { method: 'POST' }).then(() => loadFeed(true));
      void loadUsage(true);
    }
  });

  window.addEventListener('resize', () => {
    if (reader.active) { deferredResize = true; return; }
    if (state.mode === 'board' || state.mode === 'stream') {
      render(false);
    }
  });

  setInterval(() => {
    // A lead can expire between source refreshes, including after sleep.
    if (state.board && Date.now() >= state.board.expiresAt) {
      if (reader.active) deferredFeed = true;
      else render(false);
    }
    if (state.usage) renderUsage();
  }, 30_000);

  enableDesktopClicks();
  void loadFeed(false);
  if (params.get('live') !== '0') {
    connectEvents();
  }
})();
