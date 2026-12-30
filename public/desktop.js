// Only the native wallpaper registers this bridge. Send geometry, never the
// text being read or typed. Coordinates are CSS pixels / AppKit points.
export function enableDesktopClicks() {
  const bridge = window.webkit?.messageHandlers?.desktopRegions;
  if (!bridge) return;
  document.documentElement.classList.add('desktop-wallpaper');
  let pending = false;
  let previous = '';
  const report = () => {
    pending = false;
    const boxes = [];
    const hud = document.querySelector('.ambient-hud').getBoundingClientRect();
    const controls = document.body.classList.contains('reading-brief') ? [] : [hud.x, hud.y, hud.width, hud.height];
    const add = (rect, pad = 0) => {
      if (rect.width && rect.height) boxes.push([
        rect.left - pad, rect.top - pad, rect.width + pad * 2, rect.height + pad * 2,
      ]);
    };
    const include = selector => document.querySelectorAll(selector).forEach(el => add(el.getBoundingClientRect()));
    include('.rail-switch button, .music-buttons button, #musicSeek');
    include('.usage-refresh, .x-rail-action, .usage-zone .quota-bar, .provider-head');
    if (document.body.classList.contains('reading-brief')) {
      include('.brief-panel');
    } else {
      include('#endRecap, .empty-actions.is-visible button, .spotlight-dismiss, .spotlight-link');
      // The animated stream is clipped to its viewport; the static board
      // leaves the gaps between stories, columns and buttons to Finder.
      include('.mode-stream .stream-viewport:has(.signal-row)');
      for (const el of document.querySelectorAll('#boardList .signal-link, .breaking-link, .signal-dismiss')) {
        add(el.getBoundingClientRect(), 2);
      }
    }
    const signature = JSON.stringify([controls,...boxes]);
    if (previous === signature) return;
    previous = signature;
    bridge.postMessage({controls, boxes});
  };
  const schedule = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(report);
  };
  new MutationObserver(records => {
    if (records.some(record => !record.target.closest?.('#musicPanel'))) schedule();
  }).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class','hidden'],
  });
  const resize = new ResizeObserver(schedule);
  for (const el of document.querySelectorAll('.main-column, .usage-zone, .ambient-hud, #boardList, .music-player')) resize.observe(el);
  addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);
  document.addEventListener('transitionend', schedule);
  document.fonts.ready.then(schedule);
  schedule();
}
