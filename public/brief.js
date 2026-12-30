window.voidfeedFeedback = async function(action, id, preferences) {
  const response = await fetch('/api/profile', { method:'POST', keepalive:true,
    headers:{'Content-Type':'application/json','X-Voidfeed-Profile':'1'},
    body:JSON.stringify({action,id,preferences}) });
  if (!response.ok) throw new Error('无法保存偏好');
  return response.json();
};

window.voidfeedPost = function(item) {
  if (item.sourceId !== 'x-watch' || !item.postText) return null;
  const translation = item.translationZh || '';
  return { primary: item.postText, secondary: translation.trim() === item.postText.trim() ? '' : translation };
};

// Only original URLs become links. Post markup and translations stay plain text.
function postParagraph(text) {
  const p = document.createElement('p');
  p.className = 'post-original';
  p.dir = 'auto';
  let start = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const url = match[0].replace(/[.,!?。，！？、）)]+$/, '');
    const a = document.createElement('a');
    a.href = url;
    a.textContent = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    p.append(text.slice(start, match.index), a);
    start = match.index + url.length;
  }
  p.append(text.slice(start));
  return p;
}

// The list stays mounted behind the reader so its page, filters and focus survive.
window.createBriefReader = function createBriefReader(findItem, onChange) {
  let current = null;
  let options = { ai: false, ask: 'copy' };
  let currentResize = null;
  const drafts = new Map();
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text || '';
    return el;
  };

  function close() {
    if (!current) return;
    const { host, trigger, panel, controller, scrollTop, siblings } = current;
    const draft = drafts.get(current.item.id);
    if (draft) delete draft.update;
    current = null;
    controller?.abort();
    currentResize?.disconnect();
    currentResize = null;
    panel.remove();
    siblings.forEach(el => { el.inert = false; });
    host.classList.remove('has-reader');
    document.body.classList.remove('reading-brief');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    if (scrollTop != null) window.scrollTo(0, scrollTop);
    trigger.focus({ preventScroll: true });
    onChange(false);
  }

  function paint(entry, brief) {
    const { body, lead, sections } = entry;
    if (!lead.isConnected) body.replaceChildren(lead, sections);
    if (lead.textContent !== brief.lead) lead.textContent = brief.lead;
    brief.points.forEach((point, index) => {
      let part = sections.children[index];
      if (!part) {
        part = node('section', 'brief-section');
        part.append(node('h3', '', point.label), node('p', ''));
        sections.append(part);
      }
      if (part.firstChild.textContent !== point.label) part.firstChild.textContent = point.label;
      if (part.lastChild.textContent !== point.text) part.lastChild.textContent = point.text;
    });
    while (sections.children.length > brief.points.length) sections.lastChild.remove();

  }

  function showBasis(entry, basis) {
    entry.basis.textContent = {
      article: '依据原文', post: '依据已收录的帖子', excerpt: '仅依据标题和摘录', abstract: '依据论文摘要',
      discussion: '原文不可用 · 仅依据 HN 讨论',
    }[basis] || '';
  }

  async function readStream(res, entry) {
    const stream = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
      const { value, done } = await stream.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = done ? '' : lines.pop();
      for (const line of lines) {
        if (current !== entry) return;
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'error') throw new Error(msg.reason);
        if (msg.type === 'complete') return msg;
        if (msg.type === 'source' || msg.type === 'preview') {
          showBasis(entry, msg.basis);
          entry.status.textContent = msg.type === 'source' ? '正在梳理材料…' : '正在生成…';
          if (msg.type === 'preview') paint(entry, msg.brief);
        }
      }
      if (done) throw new Error('incomplete');
    }
  }

  async function load(entry) {
    const { item, panel, status, retry } = entry;
    const controller = new AbortController();
    entry.controller = controller;
    retry.hidden = true;
    panel.setAttribute('aria-busy', 'true');
    status.textContent = '正在读取内容…';
    const timeout = setTimeout(() => controller.abort(), 130000);
    try {
      const res = await fetch('/api/brief?id=' + encodeURIComponent(item.id), {
        method: 'POST', headers: { 'X-Voidfeed-Brief': '1', Accept: 'application/x-ndjson' }, signal: controller.signal,
      });
      const stream = res.headers.get('content-type')?.includes('application/x-ndjson');
      const data = stream ? await readStream(res, entry) : await res.json();
      if (current !== entry) return;
      if (!res.ok || (!stream && !data.ok)) throw new Error(data.reason || 'unavailable');
      showBasis(entry, data.basis);
      paint(entry, data);
      if (data.related?.length) entry.addReferences('此前进展', data.related.map(r=>[r.url,r.date+' · '+r.source+' · '+r.title]));
      const count = [data.lead, ...data.points.map(p => p.text)].join('').replace(/\s/g, '').length;
      status.textContent = count + ' 字';
    } catch (err) {
      if (current !== entry) return;
      status.textContent = ({
        busy: '其他简报正在生成，请稍后重试',
        disabled: '尚未配置摘要模型',
        expired: '这条内容已不在当前信息流中',
      })[err.message] || (entry.lead.isConnected ? '生成中断，内容不完整' : '简报暂时无法生成');
      retry.hidden = ['disabled', 'expired'].includes(err.message);
    } finally {
      clearTimeout(timeout);
      panel.setAttribute('aria-busy', 'false');
    }
  }

  function createReply(item, scroll) {
    const { id } = item;
    const copy = options.ask === 'copy';
    const inline = options.ask === 'inline';
    const form = node('form', 'brief-reply');
    const input = node('textarea', 'brief-query');
    input.rows = 2;
    input.maxLength = 4000;
    input.placeholder = copy ? '输入问题，复制后可粘贴到任意 AI 助手' : inline ? '根据标题和摘要提问' : '问 agy，发送时会附上原文链接';
    input.setAttribute('aria-label', input.placeholder);
    const send = node('button', 'brief-send');
    send.type = 'submit';
    send.title = copy ? '复制问题和原文链接' : inline ? '向当前配置的模型提问' : '在 Ghostty 新标签页中提问';
    send.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
    const hint = node('kbd', 'brief-shortcut', '⌘ ↵');
    const notice = node('span', 'brief-notice');
    notice.setAttribute('role', 'status');
    form.append(input, hint, send, notice);

    // A pending launch can outlive the reader. Keep its state with this article.
    const draft = drafts.get(id) || { text: '', pending: false, notice: '' };
    input.value = draft.text;
    function update() {
      if (input.value !== draft.text) input.value = draft.text;
      input.readOnly = draft.pending;
      send.disabled = draft.pending || !draft.text.trim();
      send.textContent = draft.pending ? '处理中…' : copy ? '复制' : '发送';
      notice.textContent = draft.notice;
      if (draft.text || draft.pending) drafts.set(id, draft);
      else drafts.delete(id);
    }
    draft.update = update;
    update();
    input.addEventListener('input', () => {
      draft.text = input.value;
      draft.notice = '';
      update();
    });
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (!e.repeat && !send.disabled) form.requestSubmit();
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (draft.pending || !draft.text.trim()) return;
      draft.pending = true;
      draft.notice = '';
      update();
      try {
        if (copy) {
          await navigator.clipboard.writeText(item.url + '\n\n' + draft.text.trim());
          draft.notice = '已复制问题和原文链接';
          return;
        }
        const res = await fetch('/api/ask', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Voidfeed-Ask': '1' },
          body: JSON.stringify({ id, query: draft.text.trim() }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.reason);
        if (inline) {
          if (!data.answer) throw new Error('unavailable');
          scroll.append(node('h3', 'brief-question', draft.text), node('p', 'brief-answer', data.answer));
          scroll.lastElementChild.previousElementSibling.scrollIntoView({ block: 'start' });
        } else draft.notice = '已在 Ghostty 新标签页中打开 agy';
        draft.text = '';
      } catch (err) {
        draft.notice = copy ? '复制失败，请允许访问剪贴板' : inline ? '回答失败，请稍后重试' : ({
          expired: '文章已过期，无法附上原文链接',
          invalid: '请检查原文链接和问题内容',
          permission: '请在系统设置的「隐私与安全性 → 自动化」中允许控制 Ghostty',
        })[err.message] || '未能打开对话，请检查 Ghostty 和 agy 后重试';
      } finally {
        draft.pending = false;
        if (draft.update) draft.update();
        else if (!draft.text) drafts.delete(id);
      }
    });
    return form;
  }

  function open(trigger) {
    const item = findItem(trigger.dataset.brief);
    if (!item || current) return;
    const column = trigger.closest('.main-column');
    const host = column || trigger.closest('.archive-wrap');
    if (!host) return;
    const panel = node('article', 'brief-panel');
    panel.id = 'activeBrief';
    panel.setAttribute('aria-labelledby', 'briefTitle');
    const header = node('header', 'brief-header');
    const back = node('button', 'brief-action brief-close', column ? '← 返回信息流' : '← 返回归档');
    back.type = 'button';
    const status = node('span', 'brief-status');
    status.setAttribute('role', 'status');
    header.append(back, options.ai || item.postText ? status : node('span', 'brief-label', '原文摘录'));
    const scroll = node('div', 'brief-scroll');
    scroll.tabIndex = 0;
    const title = node('h2', 'brief-title', item.titleZh || item.title);
    title.id = 'briefTitle';
    const meta = node('div', 'brief-meta');
    const date = new Date(item.publishedAt);
    meta.append(node('span', 'brief-source',item.sourceLabel));
    if (item.author && item.sourceId !== 'hn-ai') meta.append(node('span', '', item.author));
    if (Number.isFinite(date.getTime())) meta.append(node('time', '', date.toLocaleString('zh-CN',{
      month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,
    })));
    const body = node('div', 'brief-body');
    const post = window.voidfeedPost(item);
    if (post) {
      title.textContent = item.author || 'X';
      title.hidden = true;
      body.append(postParagraph(post.primary));
      if (post.secondary) {
        body.append(node('h3', 'post-label', '中文翻译'), node('p', 'post-translation', post.secondary));
      } else if (options.ai && !item.translationZh) {
        status.textContent = '译文暂不可用';
      }
    } else {
      if (item.summaryZh) body.append(node('p', 'brief-preview', item.summaryZh));
      const loading = node('div', 'brief-loading');
      loading.setAttribute('aria-hidden','true');
      loading.append(node('i',''), node('i',''), node('i',''));
      body.append(loading);
    }
    scroll.append(meta, title, body);
    const footer = node('footer', 'brief-footer');
    const retry = node('button', 'brief-action', '重试');
    retry.type = 'button';
    const link = (url, label, parent=footer) => {
      if (!/^https?:\/\//i.test(url || '')) return;
      const a = node('a', 'brief-action', label);
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.addEventListener('click',()=>void window.voidfeedFeedback('original',item.id).catch(()=>{}));
      parent.append(a);
    };
    link(item.url, '查看原文 ↗');
    if (item.discussionUrl !== item.url) link(item.discussionUrl, item.sourceId === 'hn-ai' ? 'HN 讨论 ↗' : '相关链接 ↗');
    const linked = new Set([item.url,item.discussionUrl]);
    const addReferences = (title, pairs) => {
      const list = node('section','brief-references');
      list.append(node('h3','',title));
      for (const [url,label] of pairs) {
        if (!url || linked.has(url)) continue;
        linked.add(url);
        link(url,label+' ↗',list);
      }
      if (list.children.length>1) scroll.append(list);
    };
    addReferences('其他报道与讨论', (item.reports || []).flatMap(r=>[
      [r.discussionUrl, r.sourceId==='hn-ai' ? 'HN 讨论' : r.sourceLabel+' · 相关链接'],
      [r.url,r.sourceLabel+' · '+r.title],
    ]));
    if (!item.fromExtension && !item.privateTimeline) void window.voidfeedFeedback('open',item.id).catch(()=>{});
    const basis = node('span','brief-basis');
    const bar = node('span','brief-progress');
    if (!post) footer.append(retry);
    footer.append(basis, bar);
    panel.append(header, scroll, footer, createReply(item, scroll));
    const progress = () => {
      const range = scroll.scrollHeight - scroll.clientHeight;
      bar.style.width = range > 1 ? Math.min(100, scroll.scrollTop / range * 100) + '%' : '0';
    };
    const siblings = Array.from(host.children).filter(el => !el.inert);
    const entry = { item, trigger, panel, host, body, status, addReferences, basis, retry, siblings,
      lead: node('p','brief-lead'), sections: node('div','brief-sections'),
      scrollTop: column ? null : window.scrollY };
    current = entry;
    back.addEventListener('click', close);
    retry.addEventListener('click', () => void load(entry));
    scroll.addEventListener('scroll', progress, { passive:true });
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', panel.id);
    siblings.forEach(el => { el.inert = true; });
    host.classList.add('has-reader');
    document.body.classList.add('reading-brief');
    host.append(panel);
    currentResize = new ResizeObserver(progress);
    currentResize.observe(scroll);
    currentResize.observe(body);
    onChange(true);
    if (!column) window.scrollTo(0,0);
    scroll.focus({preventScroll:true});
    if (post) return;
    if (options.ai) void load(entry);
    else {
      retry.hidden = true;
      body.replaceChildren(node('p', 'brief-lead', item.summary || item.summaryZh || '点击下方链接查看原文。'));
    }
  }

  document.addEventListener('click', e => {
    const row = e.target.closest('article');
    if (!row || e.target.closest('.brief-panel, a, [data-interest], [data-dismiss], [data-restore], .signal-dismiss')) return;
    const trigger = row.querySelector('[data-brief]');
    if (trigger) open(trigger);
  });
  window.addEventListener('keydown', e => {
    if (!current || e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    close();
  });
  return { configure(value) { if (value) options = value; }, get active() { return !!current; }, close };
};
