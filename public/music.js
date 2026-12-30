export function lineAt(lines, seconds) {
  let low = 0, high = lines.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (lines[mid].timeInMs <= seconds * 1000) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function clock(seconds) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

async function playerRequest(command) {
  const response = await fetch('/api/music', {
    method: command ? 'POST' : 'GET',
    headers: { 'X-Voidfeed-Music': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(command), cache: 'no-store', signal: AbortSignal.timeout(5500),
  });
  if (!response.ok) throw new Error('Player unavailable');
  return response.json();
}

export function initMusicRail(usageEnabled) {
  const byId = id => document.getElementById(id);
  const tabs = document.querySelectorAll('.rail-switch button');
  const panel = byId('musicPanel');
  const lines = byId('lyricLines');
  const viewport = lines.parentElement;
  const status = byId('musicStatus');
  const cover = byId('musicCover');
  const seek = byId('musicSeek');
  const toggle = byId('musicToggle');
  const error = byId('musicError');
  let active = false, dragging = false, sending = false;
  let song = null, sampled = 0, selected = -1;
  let timer, ticker, requestId = 0;
  let dragTrack = null;

  function positionLyrics() {
    const height = viewport.clientHeight;
    if (!height) return;
    // Match the player's bounded scroll. Only follow the active line once
    // it reaches the middle, and stop as soon as the last line fits.
    const row = lines.children[selected];
    const target = selected > 0 && row ? row.offsetTop + (row.offsetHeight - height) / 2 : 0;
    const limit = Math.max(0, lines.offsetHeight - height);
    const offset = Math.min(limit, Math.max(0, target));
    lines.style.transform = `translateY(${-offset}px)`;
    viewport.style.setProperty('--fade-top', offset > 0 ? 'transparent' : '#000');
    viewport.style.setProperty('--fade-bottom', offset < limit ? 'transparent' : '#000');
  }

  function draw() {
    const duration = song?.duration || 0;
    const elapsed = (performance.now() - sampled) / 1000;
    const position = dragging ? seek.valueAsNumber : !song ? 0 :
      Math.min(duration, song.elapsed + (song.paused ? 0 : Math.min(elapsed, 2) * song.rate));
    if (!dragging) seek.value = String(position);
    seek.style.setProperty('--filled', (duration ? position / duration * 100 : 0) + '%');
    const time = clock(position);
    if (byId('musicElapsed').textContent !== time) {
      byId('musicElapsed').textContent = time;
      seek.setAttribute('aria-valuetext', time);
    }
    const index = song ? lineAt(song.lines, position) : -1;
    if (selected === index) return;
    lines.children[selected]?.removeAttribute('aria-current');
    selected = index;
    lines.children[index]?.setAttribute('aria-current', 'true');
    positionLyrics();
  }

  function render(next, message) {
    const changed = song?.videoId !== next?.videoId;
    if (changed) {
      dragging = false;
      error.textContent = '';
    }
    const refreshed = changed || JSON.stringify(song?.lines) !== JSON.stringify(next?.lines);
    if (refreshed) {
      // A new track or a late translation can change every row height.
      // Reposition immediately instead of scrolling through the entire song.
      lines.style.transition = 'none';
      selected = -1;
      lines.replaceChildren(...(next?.lines || []).map(line => {
        const p = document.createElement('p');
        p.textContent = line.text.trim() || '···';
        if (line.translation) {
          const translation = document.createElement('span');
          translation.textContent = line.translation;
          p.append(translation);
        }
        return p;
      }));
    }
    song = next;
    sampled = performance.now();
    const title = byId('musicTitle'), artist = byId('musicArtist');
    title.title = title.textContent = song?.title || 'YouTube Music';
    artist.title = artist.textContent = song?.artist || '';
    if (song?.cover && cover.getAttribute('src') !== song.cover) {
      cover.src = song.cover;
      cover.hidden = false;
    } else if (!song?.cover) {
      cover.hidden = true;
      cover.removeAttribute('src');
    }
    status.hidden = !!song?.lines.length;
    status.textContent = message || (song?.lyricState === 'fetching' ? '正在同步歌词…' :
      song?.lyricState === 'unsupported' ? '当前音乐桥接仅支持播放控制' : '这首歌暂无同步歌词');
    const paused = !song || song.paused;
    toggle.title = paused ? '播放' : '暂停';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.querySelector('path').setAttribute('d', paused ? 'M7 4v16l13-8z' : 'M5 4h5v16H5zM14 4h5v16h-5z');
    for (const button of panel.querySelectorAll('button')) button.disabled = !song;
    seek.disabled = !song?.duration;
    seek.max = String(song?.duration || 1);
    byId('musicDuration').textContent = clock(song?.duration || 0);
    draw();
    if (refreshed) {
      if (selected === -1) positionLyrics();
      void lines.offsetHeight;
      lines.style.removeProperty('transition');
    }
    clearInterval(ticker);
    if (song && !paused) ticker = setInterval(draw, 100);
  }

  async function sync() {
    if (!active || sending) return;
    const id = ++requestId;
    try {
      const { song: next } = await playerRequest();
      if (id !== requestId) return;
      render(next, next ? '' : '请在 YouTube Music 中播放歌曲');
    } catch {
      if (id !== requestId) return;
      render(null, '未连接到 YouTube Music，正在重试…');
    }
    timer = setTimeout(sync, song ? 1000 : 4000);
  }

  async function send(command) {
    if (!active || !song || sending) return;
    sending = true;
    requestId++;
    clearTimeout(timer);
    error.textContent = '';
    try {
      await playerRequest(command);
      if (command.action === 'seek') {
        song.elapsed = command.seconds;
        sampled = performance.now();
      }
    } catch {
      error.textContent = '操作未生效，请重试';
    } finally {
      sending = false;
      dragging = false;
      if (active) timer = setTimeout(sync, 120);
    }
  }

  byId('musicPrevious').onclick = () => send({ action: 'previous' });
  byId('musicNext').onclick = () => send({ action: 'next' });
  toggle.onclick = () => send({ action: song?.paused ? 'play' : 'pause' });
  cover.onerror = () => { cover.hidden = true; };
  seek.onpointerdown = () => { dragTrack = song?.videoId; };
  seek.oninput = () => { dragging = true; draw(); };
  seek.onchange = () => {
    if (dragging && song && !sending && (!dragTrack || dragTrack === song.videoId)) {
      void send({ action: 'seek', videoId: song.videoId, seconds: seek.valueAsNumber });
    } else {
      dragging = false;
      draw();
    }
    dragTrack = null;
  };
  seek.onpointercancel = () => { dragTrack = null; dragging = false; draw(); };
  seek.onkeydown = () => { dragTrack = null; };

  function updateVisibility() {
    const visible = !document.hidden && panel.getClientRects().length > 0;
    if (visible === active) return;
    active = visible;
    requestId++;
    clearTimeout(timer);
    clearInterval(ticker);
    dragging = false;
    if (active) void sync();
  }

  function select(id) {
    for (const tab of tabs) {
      const target = tab.getAttribute('aria-controls');
      tab.setAttribute('aria-pressed', String(id === target));
      byId(target).hidden = id !== target;
    }
    byId('usageZone').scrollTop = 0;
    updateVisibility();
  }

  document.querySelector('.rail-switch').hidden = !usageEnabled;
  for (const tab of tabs) tab.onclick = () => {
    const id = tab.getAttribute('aria-controls');
    select(id);
    try { localStorage.setItem('voidfeed.rail', id); } catch {}
  };
  let initial = new URLSearchParams(location.search).get('panel');
  if (!initial) {
    try { initial = localStorage.getItem('voidfeed.rail'); } catch {}
  }
  select(!usageEnabled || initial === 'lyrics' || initial === 'musicPanel' ? 'musicPanel' : 'usagePanel');
  document.addEventListener('visibilitychange', updateVisibility);
  const resize = new ResizeObserver(() => { updateVisibility(); positionLyrics(); });
  resize.observe(viewport);
  resize.observe(lines);
  return () => {
    resize.disconnect();
    document.removeEventListener('visibilitychange', updateVisibility);
    document.querySelector('.rail-switch').hidden = true;
    select('usagePanel');
    render(null, '');
  };
}
