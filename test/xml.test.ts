import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFeedXml } from '../src/utils/xml.js';
import { extractXHandle, normalizeUrl } from '../src/utils/text.js';

test('parseFeedXml parses RSS 2.0 items with CDATA and content:encoded', () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
    <channel>
      <item>
        <title><![CDATA[DeepSeek & Qwen Benchmark Update]]></title>
        <link>https://example.com/post?utm_source=rss&id=1</link>
        <pubDate>Mon, 28 Dec 2026 07:00:00 GMT</pubDate>
        <description><![CDATA[Short summary here.]]></description>
        <content:encoded><![CDATA[<p>Full HTML content</p>]]></content:encoded>
      </item>
    </channel>
  </rss>`;

  const entries = parseFeedXml(rss);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, 'DeepSeek & Qwen Benchmark Update');
  assert.equal(entries[0].link, 'https://example.com/post?utm_source=rss&id=1');
  assert.equal(entries[0].contentHtml, '<p>Full HTML content</p>');
});

test('parseFeedXml parses Atom entries and alternate links', () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <title>Agent Harness Patterns</title>
      <link href="https://simonwillison.net/2026/Dec/27/agents/" rel="alternate"/>
      <published>2026-12-27T12:25:25+00:00</published>
      <author><name>Simon Willison</name></author>
      <summary type="html">&lt;p&gt;Practical notes on tool loops.&lt;/p&gt;</summary>
    </entry>
  </feed>`;

  const entries = parseFeedXml(atom);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, 'Agent Harness Patterns');
  assert.equal(entries[0].link, 'https://simonwillison.net/2026/Dec/27/agents/');
  assert.equal(entries[0].author, 'Simon Willison');
});

test('normalizeUrl strips tracking params and normalizes twitter.com to x.com', () => {
  assert.equal(
    normalizeUrl('https://twitter.com/AnthropicAI/status/12345?s=20&t=abc&utm_source=test'),
    'https://x.com/AnthropicAI/status/12345'
  );
  assert.equal(
    extractXHandle('https://twitter.com/karpathy/status/999'),
    '@karpathy'
  );
  assert.equal(extractXHandle('https://x.com/i/lists/12345'), undefined);
});
