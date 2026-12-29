// Only the worker-owned background tab receives a collection task.
(() => {
  if (chrome.extension.inIncognitoContext) return;
  function metric(article, selector) {
    const node = article.querySelector(selector);
    const match = (node?.getAttribute('aria-label') || node?.innerText || '')
      .replace(/[,，]/g, '').match(/(\d+(?:\.\d+)?)\s*([KMB万萬亿億]?)/i);
    if (!match) return 0;
    const factor = { K: 1e3, M: 1e6, B: 1e9, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
    return Math.round(+match[1] * (factor[match[2].toUpperCase()] || 1));
  }

  function read(article) {
    if (article.closest('[data-testid="placementTracking"],[role="dialog"]') ||
        article.querySelector('[data-testid="icon-lock"],[data-testid="promotedIndicator"]') ||
        /^(Ad|Promoted|广告|廣告|プロモーション)$/im.test(article.innerText)) return;
    const time = article.querySelector('time');
    const status = time?.closest('a')?.getAttribute('href')?.match(/^\/(\w{1,15})\/status\/(\d{1,20})\/?$/);
    const text = article.querySelector('[data-testid="tweetText"]')?.innerText.trim();
    if (!status || !text || !time.dateTime) return;
    const [, authorHandle, id] = status;
    const context = article.querySelector('[data-testid="socialContext"]')?.innerText || '';
    return {
      id, authorHandle, text: text.slice(0, 1000), createdAt: time.dateTime,
      likes: metric(article, '[data-testid="like"],[data-testid="unlike"]'),
      retweets: metric(article, '[data-testid="retweet"],[data-testid="unretweet"]'),
      replies: metric(article, '[data-testid="reply"]'),
      bookmarks: metric(article, '[data-testid="bookmark"],[data-testid="removeBookmark"]'),
      isRetweet: /reposted|retweeted|转帖|转推|轉推|リポスト/i.test(context),
      isReply: /^(Replying to |正在回复|回复 |回覆 |返信先:)/im.test(article.innerText),
    };
  }

  async function collect() {
    let adopted = false;
    const stop = () => { if (!document.hidden) adopted = true; };
    document.addEventListener('visibilitychange', stop);
    const task = await chrome.runtime.sendMessage({ action: 'ready' });
    if (!task?.filters) {
      document.removeEventListener('visibilitychange', stop);
      return;
    }
    const { filters } = task;
    const posts = new Map();
    const deadline = Date.now() + 35_000;

    let scrolls = 0;
    let loaded = false;
    while (!adopted && Date.now() < deadline) {
      if (!/^\/home\/?$/.test(location.pathname) ||
          document.querySelector('a[href*="/i/flow/login"],[data-testid="loginButton"]')) {
        return chrome.runtime.sendMessage({ action: 'login' });
      }
      const articles = document.querySelectorAll('[data-testid="primaryColumn"] article[data-testid="tweet"]');
      if (!articles.length || document.querySelector('[role="dialog"]')) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      loaded = true;
      for (const article of articles) {
        const post = read(article);
        if (!post || post.text.length < 20 || (post.isReply && !filters.includeReplies) ||
            (post.isRetweet && !filters.includeRetweets) ||
            (post.likes < (filters.minLikes ?? 5) && post.retweets < 5 && post.bookmarks < 5) ||
            Date.parse(post.createdAt) < Date.now() - (filters.retentionHours ?? 168) * 3600000) continue;
        posts.set(post.id, post);
        if (posts.size === 12) break;
      }
      if (posts.size >= 12 || scrolls >= 4) break;
      window.scrollBy(0, Math.max(650, innerHeight * 1.4));
      scrolls++;
      await new Promise(resolve => setTimeout(resolve, 1600));
    }
    if (adopted) return;
    return chrome.runtime.sendMessage(loaded
      ? { action: 'done', posts: [...posts.values()] } : { action: 'empty' });
  }
  // Closing the temporary tab or updating the extension can invalidate this context.
  void collect().catch(() => {});
})();
