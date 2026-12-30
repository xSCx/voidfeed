import assert from 'node:assert/strict';
import test from 'node:test';
import { extractHtmlImage, isAcceptableImageUrl } from '../src/pipeline/media.js';
import { AiNewsTwitterAdapter, extractTwitterRecapBullets } from '../src/sources/ainews-twitter.js';
import { parseGitHubTrendingHtml } from '../src/sources/github.js';

test('extractTwitterRecapBullets extracts X-linked bullets from AI Twitter Recap only', () => {
  const html = `
    <div><h1>Intro</h1><p>Ignored intro</p></div>
    <div id="ai-twitter-recap"><h1>AI Twitter Recap</h1></div>
    <div>
      <ul>
        <li>
          <p><b>METR audit of autonomous agent ensembles</b>: Two deep investigations detail an autonomous internal loop handling 50k tasks per hour (<a href="https://x.com/NeelNanda5/status/2135564247140581714">@NeelNanda5</a>, <a href="https://x.com/jonasgeiping/status/2135731837691466138">@jonasgeiping</a>).</p>
          <ul>
            <li><p><b>Monitoring gap</b>: Automated monitors flag millions of actions while humans review under 1,500 (<a href="https://x.com/getsuperintel/status/2135819504508928198">@getsuperintel</a>).</p></li>
          </ul>
        </li>
      </ul>
    </div>
    <div><h1>AI Reddit Recap</h1></div>
    <div><ul><li><p><b>Should not appear</b>: Reddit section item (<a href="https://reddit.com/r/LocalLLaMA">reddit</a>).</p></li></ul></div>
  `;

  const bullets = extractTwitterRecapBullets(html, 'https://www.latent.space/p/fallback');
  assert.equal(bullets.length, 2);
  assert.equal(bullets[0].title, 'METR audit of autonomous agent ensembles');
  assert.equal(bullets[0].author, '@NeelNanda5');
  assert.equal(bullets[0].url, 'https://x.com/NeelNanda5/status/2135564247140581714');
  assert.ok(!bullets[0].summary.includes('@NeelNanda5'));
  assert.equal(bullets[1].title, 'Monitoring gap');
  assert.equal(bullets[1].parent,0);
  assert.equal(bullets[1].author, '@getsuperintel');
});

test('AI News caps each refresh at 100 across issues and respects explicit limits', async () => {
  const issues = [0, 1, 2].map(issue => {
    const bullets = Array.from({ length: 45 }, (_, i) =>
      `<li><p><b>Story number ${issue}-${i}</b>: <a href="https://x.com/news/status/${issue * 45 + i}">link</a></p></li>`);
    return `<item><title>[AINews] Issue ${issue}</title><description><![CDATA[<h1>AI Twitter Recap</h1>${bullets.join('')}]]></description></item>`;
  });
  const url = 'data:application/xml,' + encodeURIComponent(`<rss>${issues.join('')}</rss>`);
  const src = { id: 'ainews-x', type: 'ainews-twitter' as const, label: 'AI News', url };
  const adapter = new AiNewsTwitterAdapter();
  const items = await adapter.fetch(src);
  assert.equal(items.length, 100);
  assert.equal(items[99].title, 'Story number 2-9');
  assert.equal((await adapter.fetch({ ...src, limit: 12 })).length, 12);
});

test('parseGitHubTrendingHtml extracts repo name, description, language, and daily stars', () => {
  const html = `
    <article class="Box-row">
      <h2 class="h3 lh-condensed"><a href="/Thysrael/Horizon">Thysrael / Horizon</a></h2>
      <p class="col-9 color-fg-muted">Your personal AI news radar. Less noise, more signal.</p>
      <span itemprop="programmingLanguage">Python</span>
      <a href="/Thysrael/Horizon/stargazers"><svg></svg> 21,728</a>
      <span>1,579 stars today</span>
    </article>
  `;
  const repos = parseGitHubTrendingHtml(html);
  assert.equal(repos.length, 1);
  assert.equal(repos[0].fullName, 'Thysrael/Horizon');
  assert.equal(repos[0].language, 'Python');
  assert.equal(repos[0].totalStars, 21728);
  assert.equal(repos[0].starsToday, 1579);
});

test('media helpers extract og:image and filter noisy icons/GitHub white OG cards', () => {
  assert.equal(
    isAcceptableImageUrl('https://opengraph.githubassets.com/1/foo/bar'),
    undefined
  );
  assert.equal(
    isAcceptableImageUrl('https://example.com/favicon.png'),
    undefined
  );
  assert.equal(
    isAcceptableImageUrl('https://pbs.twimg.com/media/HaOT38eXIAEqaaO.png?name=medium'),
    'https://pbs.twimg.com/media/HaOT38eXIAEqaaO.png?name=medium'
  );
  const html = '<head><meta property="og:image" content="/assets/hero.jpg" /></head>';
  assert.equal(
    extractHtmlImage(html, 'https://royalsociety.org/post'),
    'https://royalsociety.org/assets/hero.jpg'
  );
});
