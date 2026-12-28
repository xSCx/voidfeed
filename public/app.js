(() => {
  const params = new URLSearchParams(window.location.search);

  const state = {
    items: [],
    totalCount: 0,
    dismissedCount: 0,
    updatedAt: null,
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
    paused: false,
    boardPage: 0,
    boardHover: false,
    boardTimer: null,
    spotlightIndex: 0,
    spotlightHover: false,
    spotlightTimer: null,
    safeMargin: { top: 56, bottom: 84, left: 64, right: 64 },
  };

  const els = {
    boardStage: document.getElementById('boardStage'),
    boardList: document.getElementById('boardList'),
    boardTimerBar: document.getElementById('boardTimerBar'),
    boardTimerFill: document.getElementById('boardTimerFill'),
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
    btnEmptyRestore: document.getElementById('btnEmptyRestore'),
    ambientHud: document.getElementById('ambientHud'),
    statusClock: document.getElementById('statusClock'),
    statusMeta: document.getElementById('statusMeta'),
    btnNextBatch: document.getElementById('btnNextBatch'),
    btnDismissBatch: document.getElementById('btnDismissBatch'),
    btnPause: document.getElementById('btnPause'),
    btnMode: document.getElementById('btnMode'),
    btnLang: document.getElementById('btnLang'),
    btnImages: document.getElementById('btnImages'),
  };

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
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return 'NOW';
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}M`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}H`;
    const days = Math.floor(hours / 24);
    return `${days}D`;
  }

  function proxyImageUrl(raw) {
    return `/api/image?url=${encodeURIComponent(raw)}`;
  }

  function pickCopy(item) {
    const hasZhSummary = Boolean(item.summaryZh);
    const hasZhTitle = Boolean(item.titleZh);
    if (state.lang === 'zh' && (hasZhTitle || hasZhSummary)) {
      return {
        primary: item.titleZh || item.summaryZh,
        secondary: hasZhTitle && hasZhSummary ? item.summaryZh : '',
        subClass: 'is-zh-summary',
        originalRef: '',
      };
    }
    if (state.lang === 'bilingual' && (hasZhTitle || hasZhSummary)) {
      return {
        primary: item.titleZh || item.summaryZh,
        secondary: hasZhTitle && hasZhSummary ? item.summaryZh : '',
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

  function effectivePageSize() {
    const h = window.innerHeight;
    if (h < 680) return Math.min(state.pageSize, 3);
    if (h < 820) return Math.min(state.pageSize, 4);
    return state.pageSize;
  }

  function totalBoardPages() {
    const size = Math.max(1, effectivePageSize());
    return Math.max(1, Math.ceil(state.items.length / size));
  }

  function currentBoardItems() {
    const size = Math.max(1, effectivePageSize());
    const pages = totalBoardPages();
    state.boardPage = ((state.boardPage % pages) + pages) % pages;
    const start = state.boardPage * size;
    return state.items.slice(start, start + size);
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

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--safe-top', `${state.safeMargin.top}px`);
    rootStyle.setProperty('--safe-bottom', `${state.safeMargin.bottom}px`);
    rootStyle.setProperty('--safe-left', `${state.safeMargin.left}px`);
    rootStyle.setProperty('--safe-right', `${state.safeMargin.right}px`);

    els.ambientHud.classList.toggle('is-hidden', !state.showStatusBar);

    const modeLabels = { board: '分页', spotlight: '单条', stream: '滚动' };
    const langLabels = { zh: '中文', bilingual: '双语', original: 'EN' };
    els.btnMode.textContent = modeLabels[state.mode] || '分页';
    els.btnLang.textContent = langLabels[state.lang] || '中文';
    els.btnImages.textContent = state.showImages ? '配图:开' : '配图:关';
    els.btnPause.textContent = state.paused ? '继续' : '暂停';

    const showBatchControls = state.mode === 'board' || state.mode === 'spotlight';
    els.btnNextBatch.style.display = showBatchControls ? 'inline-block' : 'none';
    els.btnNextBatch.textContent = state.mode === 'spotlight' ? '下一条' : '换一批';
    els.btnDismissBatch.style.display = state.mode === 'board' ? 'inline-block' : 'none';
  }

  function buildMetaHtml(item, includeDot) {
    const parts = [];
    if (includeDot) {
      parts.push(`<span class="spotlight-dot ${item.hot ? 'is-hot' : ''}"></span>`);
    }
    parts.push(`<span class="signal-source">${escapeHtml(item.sourceLabel)}</span>`);
    if (item.alsoOn && item.alsoOn.length > 0) {
      parts.push(`<span class="signal-also">+${escapeHtml(item.alsoOn.join(' · '))}</span>`);
    }
    if (item.author) {
      parts.push('<span class="signal-sep">·</span>');
      parts.push(`<span class="signal-author">${escapeHtml(item.author)}</span>`);
    }
    const rel = relativeTime(item.publishedAt);
    if (rel) {
      parts.push('<span class="signal-sep">·</span>');
      parts.push(`<span>${escapeHtml(rel)}</span>`);
    }
    if (!includeDot) {
      parts.push('<span class="signal-ext">↗</span>');
    }
    return parts.join('');
  }

  function renderRowHtml(item) {
    const copy = pickCopy(item);
    const subHtml = copy.secondary
      ? `<p class="signal-sub ${copy.subClass}">${escapeHtml(copy.secondary)}</p>`
      : '';
    const origHtml = copy.originalRef
      ? `<p class="signal-sub is-original-sub">${escapeHtml(copy.originalRef)}</p>`
      : '';
    const imgHtml =
      state.showImages && item.imageUrl
        ? `<div class="signal-thumb-wrap"><img class="signal-thumb" src="${escapeHtml(proxyImageUrl(item.imageUrl))}" alt="" /></div>`
        : '';
    return `
      <article class="signal-row ${item.hot ? 'is-hot' : ''}" data-id="${escapeHtml(item.id)}">
        <a class="signal-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
          <div class="signal-main">
            <div class="signal-meta">${buildMetaHtml(item, false)}</div>
            <h2 class="signal-title">${escapeHtml(copy.primary)}</h2>
            ${subHtml}
            ${origHtml}
          </div>
          ${imgHtml}
        </a>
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
        const row = btn.closest('.signal-row');
        if (!id) return;
        if (row) row.classList.add('is-dismissing');
        setTimeout(() => {
          void dismissIds([id]);
        }, 180);
      });
    });
  }

  /* ---------- Board Mode ---------- */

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
      totalBoardPages() > 1 &&
      !state.paused &&
      !state.boardHover;

    els.boardTimerBar.classList.toggle('is-active', state.rotateSeconds > 0 && totalBoardPages() > 1);
    els.boardTimerFill.style.transition = 'none';
    els.boardTimerFill.style.width = '0%';

    if (!canAutoRotate) return;

    const ms = Math.max(8, state.rotateSeconds) * 1000;
    requestAnimationFrame(() => {
      els.boardTimerFill.style.transition = `width ${ms}ms linear`;
      els.boardTimerFill.style.width = '100%';
    });

    state.boardTimer = setTimeout(() => {
      if (state.mode === 'board' && !state.paused && !state.boardHover) {
        advanceBoardPage(1);
      }
    }, ms);
  }

  function renderBoard(animate = false) {
    clearBoardTimer();
    if (state.items.length === 0) {
      els.boardList.innerHTML = '';
      els.boardTimerBar.classList.remove('is-active');
      return;
    }

    const paint = () => {
      const batch = currentBoardItems();
      els.boardList.innerHTML = batch.map(renderRowHtml).join('');
      wireRowInteractions(els.boardList);
      updateClockAndStatus();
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
    const pages = totalBoardPages();
    if (pages <= 1) return;
    state.boardPage = (state.boardPage + delta + pages) % pages;
    renderBoard(true);
  }

  /* ---------- Stream Mode ---------- */

  function renderStream() {
    if (state.items.length === 0) {
      els.streamTrack.innerHTML = '';
      return;
    }

    const rowsHtml = state.items.map(renderRowHtml).join('');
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

  /* ---------- Spotlight Mode ---------- */

  function clearSpotlightTimer() {
    if (state.spotlightTimer) {
      clearTimeout(state.spotlightTimer);
      state.spotlightTimer = null;
    }
  }

  function renderSpotlightItem(index) {
    clearSpotlightTimer();
    if (state.items.length === 0) return;

    const total = state.items.length;
    state.spotlightIndex = ((index % total) + total) % total;
    const item = state.items[state.spotlightIndex];
    const copy = pickCopy(item);

    els.spotlightCard.classList.remove('is-visible');
    els.spotlightCard.classList.add('is-leaving');

    setTimeout(() => {
      els.spotlightLink.href = item.url;
      els.spotlightDismiss.dataset.id = item.id;
      els.spotlightMeta.innerHTML = buildMetaHtml(item, true);
      els.spotlightTitle.textContent = copy.primary;
      els.spotlightSummary.textContent = copy.secondary;
      els.spotlightSummary.style.display = copy.secondary ? 'block' : 'none';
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

    if (state.paused || state.spotlightHover) return;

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

  /* ---------- Status & Dismiss Actions ---------- */

  function updateClockAndStatus() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    els.statusClock.textContent = `${hh}:${mm}`;

    const count = state.items.length;
    if (state.mode === 'board' && count > 0) {
      const p = String(state.boardPage + 1).padStart(2, '0');
      const totalP = String(totalBoardPages()).padStart(2, '0');
      els.statusMeta.textContent = `${p}/${totalP} · ${count} UNREAD`;
      return;
    }
    const age = state.updatedAt ? relativeTime(state.updatedAt) : '';
    els.statusMeta.textContent = age && count > 0 ? `${count} SIGNALS · ${age}` : `${count} SIGNALS`;
  }

  function render(animateBoard = false) {
    const hasItems = state.items.length > 0;
    els.emptyState.classList.toggle('is-hidden', hasItems);
    if (!hasItems) {
      if (state.dismissedCount > 0) {
        els.emptyLabel.textContent = `ALL CAUGHT UP · ${state.dismissedCount} READ`;
        els.emptyActions.classList.add('is-visible');
      } else {
        els.emptyLabel.textContent = 'VOIDFEED · LISTENING FOR SIGNALS';
        els.emptyActions.classList.remove('is-visible');
      }
    }

    applyDisplayClasses();
    updateClockAndStatus();

    clearBoardTimer();
    clearSpotlightTimer();
    if (!hasItems) return;

    if (state.mode === 'board') {
      renderBoard(animateBoard);
    } else if (state.mode === 'stream') {
      renderStream();
    } else {
      renderSpotlightItem(state.spotlightIndex);
    }
  }

  async function dismissIds(ids) {
    if (!ids.length) return;
    const idSet = new Set(ids);
    state.items = state.items.filter((it) => !idSet.has(it.id));
    state.dismissedCount += ids.length;
    render(state.mode === 'board' && ids.length > 1);

    try {
      await fetch('/api/dismiss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
    } catch {
      // ignore transient error
    }
  }

  async function restoreAll() {
    try {
      await fetch('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      state.boardPage = 0;
      await loadFeed(true);
    } catch {
      // ignore
    }
  }

  function mergeDisplayConfig(display) {
    if (!display) return;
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

    if (display.safeMargin) {
      state.safeMargin = { ...state.safeMargin, ...display.safeMargin };
    }
  }

  async function loadFeed(preserveMode = false) {
    try {
      const res = await fetch('/api/feed', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!preserveMode) {
        mergeDisplayConfig(data.display);
      }
      state.items = Array.isArray(data.items) ? data.items : [];
      state.totalCount = data.totalCount ?? state.items.length;
      state.dismissedCount = data.dismissedCount ?? 0;
      state.updatedAt = data.updatedAt;
      render(false);
    } catch {
      // keep existing items on transient disconnect
    }
  }

  function connectEvents() {
    const es = new EventSource('/api/events');
    es.addEventListener('update', () => {
      void loadFeed(true);
    });
    es.onerror = () => {
      es.close();
      setTimeout(connectEvents, 5000);
    };
  }

  // Controls
  els.btnNextBatch.addEventListener('click', () => {
    if (state.mode === 'board') {
      advanceBoardPage(1);
    } else if (state.mode === 'spotlight') {
      renderSpotlightItem(state.spotlightIndex + 1);
    }
  });

  els.btnDismissBatch.addEventListener('click', () => {
    if (state.mode !== 'board') return;
    const ids = currentBoardItems().map((it) => it.id);
    if (ids.length > 0) {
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

  els.spotlightDismiss.addEventListener('click', () => {
    const id = els.spotlightDismiss.dataset.id;
    if (id) void dismissIds([id]);
  });

  els.btnEmptyRefresh.addEventListener('click', async () => {
    els.btnEmptyRefresh.textContent = '同步中…';
    try {
      await fetch('/api/refresh', { method: 'POST' });
      await loadFeed(true);
    } finally {
      els.btnEmptyRefresh.textContent = '刷新信号';
    }
  });

  els.btnEmptyRestore.addEventListener('click', () => {
    void restoreAll();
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
    if (e.key === 'm' || e.key === 'M') {
      els.btnMode.click();
    } else if (e.key === 'l' || e.key === 'L') {
      els.btnLang.click();
    } else if (e.key === 'i' || e.key === 'I') {
      els.btnImages.click();
    } else if (e.key === 't' || e.key === 'T') {
      state.theme = state.theme === 'editorial' ? 'terminal' : 'editorial';
      applyDisplayClasses();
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
    }
  });

  window.addEventListener('resize', () => {
    if (state.items.length > 0 && (state.mode === 'board' || state.mode === 'stream')) {
      render(false);
    }
  });

  setInterval(updateClockAndStatus, 30_000);
  void loadFeed(false);
  if (params.get('live') !== '0') {
    connectEvents();
  }
})();
