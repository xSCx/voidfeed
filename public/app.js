(() => {
  const params = new URLSearchParams(window.location.search);

  const state = {
    items: [],
    updatedAt: null,
    mode: 'stream',
    theme: 'editorial',
    lang: 'original',
    align: 'center',
    speed: 1.0,
    spotlightSeconds: 14,
    showStatusBar: true,
    showImages: true,
    paused: false,
    spotlightIndex: 0,
    spotlightTimer: null,
    spotlightHover: false,
    safeMargin: { top: 56, bottom: 84, left: 64, right: 64 },
  };

  const els = {
    streamViewport: document.getElementById('streamViewport'),
    streamTrack: document.getElementById('streamTrack'),
    spotlightStage: document.getElementById('spotlightStage'),
    spotlightCard: document.getElementById('spotlightCard'),
    spotlightMeta: document.getElementById('spotlightMeta'),
    spotlightTitle: document.getElementById('spotlightTitle'),
    spotlightSummary: document.getElementById('spotlightSummary'),
    spotlightOriginal: document.getElementById('spotlightOriginal'),
    spotlightMedia: document.getElementById('spotlightMedia'),
    spotlightImg: document.getElementById('spotlightImg'),
    spotlightBarFill: document.getElementById('spotlightBarFill'),
    spotlightCounter: document.getElementById('spotlightCounter'),
    emptyState: document.getElementById('emptyState'),
    ambientHud: document.getElementById('ambientHud'),
    statusClock: document.getElementById('statusClock'),
    statusMeta: document.getElementById('statusMeta'),
    btnMode: document.getElementById('btnMode'),
    btnLang: document.getElementById('btnLang'),
    btnImages: document.getElementById('btnImages'),
    btnTheme: document.getElementById('btnTheme'),
    btnPause: document.getElementById('btnPause'),
    btnRefresh: document.getElementById('btnRefresh'),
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

  function proxyImageUrl(raw) {
    return `/api/image?url=${encodeURIComponent(raw)}`;
  }

  function applyDisplayClasses() {
    document.body.classList.remove('mode-stream', 'mode-spotlight', 'theme-editorial', 'theme-terminal', 'align-center', 'align-left', 'align-right');
    document.body.classList.add(`mode-${state.mode}`, `theme-${state.theme}`, `align-${state.align}`);
    document.body.classList.toggle('is-paused', state.paused);

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--safe-top', `${state.safeMargin.top}px`);
    rootStyle.setProperty('--safe-bottom', `${state.safeMargin.bottom}px`);
    rootStyle.setProperty('--safe-left', `${state.safeMargin.left}px`);
    rootStyle.setProperty('--safe-right', `${state.safeMargin.right}px`);

    els.ambientHud.classList.toggle('is-hidden', !state.showStatusBar);
    els.btnMode.textContent = state.mode === 'stream' ? 'Spotlight' : 'Stream';
    const langLabels = { zh: '中文', bilingual: '双语', original: 'EN' };
    els.btnLang.textContent = langLabels[state.lang] || 'EN';
    els.btnImages.textContent = state.showImages ? 'Img: On' : 'Img: Off';
    els.btnTheme.textContent = state.theme === 'editorial' ? 'Terminal' : 'Editorial';
    els.btnPause.textContent = state.paused ? 'Resume' : 'Pause';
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
      <a class="signal-row ${item.hot ? 'is-hot' : ''}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
        <div class="signal-main">
          <div class="signal-meta">${buildMetaHtml(item, false)}</div>
          <h2 class="signal-title">${escapeHtml(copy.primary)}</h2>
          ${subHtml}
          ${origHtml}
        </div>
        ${imgHtml}
      </a>
    `;
  }

  function wireThumbFallbacks(container) {
    container.querySelectorAll('img.signal-thumb').forEach((img) => {
      const wrap = img.closest('.signal-thumb-wrap');
      const hide = () => {
        if (wrap) wrap.remove();
      };
      const onLoaded = () => {
        if (img.naturalWidth < 110 || img.naturalHeight < 70) {
          hide();
        } else if (wrap) {
          wrap.classList.add('is-loaded');
        }
      };
      img.addEventListener('error', hide, { once: true });
      img.addEventListener('load', onLoaded, { once: true });
      if (img.complete && img.naturalWidth > 0) {
        onLoaded();
      }
    });
  }

  function renderStream() {
    if (state.items.length === 0) {
      els.streamTrack.innerHTML = '';
      return;
    }

    const rowsHtml = state.items.map(renderRowHtml).join('');
    // Duplicate group so translating -50% loops seamlessly with zero jump
    els.streamTrack.innerHTML = `
      <div class="stream-group" id="streamGroupPrimary">${rowsHtml}</div>
      <div class="stream-group" aria-hidden="true">${rowsHtml}</div>
    `;
    wireThumbFallbacks(els.streamTrack);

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
    if (state.items.length === 0) return;

    const total = state.items.length;
    state.spotlightIndex = ((index % total) + total) % total;
    const item = state.items[state.spotlightIndex];
    const copy = pickCopy(item);

    els.spotlightCard.classList.remove('is-visible');
    els.spotlightCard.classList.add('is-leaving');

    setTimeout(() => {
      els.spotlightCard.href = item.url;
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
    }, 320);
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

  function updateClockAndStatus() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    els.statusClock.textContent = `${hh}:${mm}`;

    const count = state.items.length;
    const age = state.updatedAt ? relativeTime(state.updatedAt) : '';
    els.statusMeta.textContent = age && count > 0 ? `${count} SIGNALS · ${age}` : `${count} SIGNALS`;
  }

  function render() {
    const hasItems = state.items.length > 0;
    els.emptyState.classList.toggle('is-hidden', hasItems);
    applyDisplayClasses();
    updateClockAndStatus();

    if (!hasItems) return;

    if (state.mode === 'stream') {
      clearSpotlightTimer();
      renderStream();
    } else {
      renderSpotlightItem(state.spotlightIndex);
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
      state.updatedAt = data.updatedAt;
      render();
    } catch {
      // Keep existing rendered items on transient disconnect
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
  els.btnMode.addEventListener('click', () => {
    state.mode = state.mode === 'stream' ? 'spotlight' : 'stream';
    render();
  });

  els.btnLang.addEventListener('click', () => {
    const order = ['zh', 'bilingual', 'original'];
    const idx = order.indexOf(state.lang);
    state.lang = order[(idx + 1) % order.length];
    render();
  });

  els.btnImages.addEventListener('click', () => {
    state.showImages = !state.showImages;
    render();
  });

  els.btnTheme.addEventListener('click', () => {
    state.theme = state.theme === 'editorial' ? 'terminal' : 'editorial';
    applyDisplayClasses();
  });

  els.btnPause.addEventListener('click', () => {
    state.paused = !state.paused;
    applyDisplayClasses();
    if (state.mode === 'spotlight') {
      if (state.paused) clearSpotlightTimer();
      else startSpotlightCountdown();
    }
  });

  els.btnRefresh.addEventListener('click', async () => {
    els.btnRefresh.textContent = 'Syncing…';
    try {
      await fetch('/api/refresh', { method: 'POST' });
      await loadFeed(true);
    } finally {
      els.btnRefresh.textContent = 'Refresh';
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
      els.btnTheme.click();
    } else if (e.key === ' ') {
      e.preventDefault();
      els.btnPause.click();
    } else if (e.key === 'r' || e.key === 'R') {
      els.btnRefresh.click();
    } else if (state.mode === 'spotlight' && e.key === 'ArrowRight') {
      renderSpotlightItem(state.spotlightIndex + 1);
    } else if (state.mode === 'spotlight' && e.key === 'ArrowLeft') {
      renderSpotlightItem(state.spotlightIndex - 1);
    }
  });

  window.addEventListener('resize', () => {
    if (state.mode === 'stream' && state.items.length > 0) {
      renderStream();
    }
  });

  setInterval(updateClockAndStatus, 30_000);
  void loadFeed(false);
  if (params.get('live') !== '0') {
    connectEvents();
  }
})();
