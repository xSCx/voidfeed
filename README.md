# voidfeed

**Minimalist pitch-black ambient AI & X/Twitter signal wallpaper for macOS [Plash](https://sindresorhus.com/plash).**

[English](./README.md) · [简体中文](./README.zh-CN.md)

`voidfeed` turns your desktop into a calm, pure-black (`#000000`) editorial stream of high-signal AI updates—curated X/Twitter recaps, frontier papers, Hacker News engineering threads, and fast-rising AI GitHub repos—without card clutter, avatars, engagement bait, or X scraping fragility.

| Board Mode (Calm Static Page · Default) | Spotlight Mode (Single-Item Breathing) |
| --- | --- |
| ![voidfeed board preview](./docs/preview-board.png) | ![voidfeed spotlight preview](./docs/preview-spotlight.png) |

---

## Design Philosophy

- **Quiet Tech / Ambient First** — Pure `#000000` canvas, muted monochrome typography, smooth top/bottom void fade masks, zero cards or borders. Only cross-source breaking signals earn a subtle amber dot (`●`).
- **Curated Signal over Raw Firehose** — Instead of fighting X anti-scraping for noisy timelines, `voidfeed` pulls from high-signal curators (including extracting individual `x.com` links from Latent Space's daily **AI Twitter Recap**), deduplicates across sources, and boosts multi-source consensus.
- **Zero-Key Out of the Box** — Runs locally with zero paid API keys. Optionally enable any OpenAI-compatible model to distill headlines into crisp Chinese and filter low-substance chatter.
- **Calm Static Page by Default (`board`)** — Instead of restless text scrolling out of reach, `voidfeed` displays a still, full-height page of 5 signals that quietly rotates on a gentle schedule (e.g. every 45s) and pauses on hover. Hover any item to dismiss (`×`) what you've read (persisted locally), or hover the bottom-right corner to step to the next batch.
- **Plash Native** — Zero visual chrome until you hover in Plash Browsing Mode, configurable safe margins for macOS Menu Bar & Dock, muted darkroom post thumbnails, plus a local `/archive` page to search history or restore dismissed items.

---

## Quick Start

Requires **Node.js >= 20** and **[Plash](https://sindresorhus.com/plash)** (free on the Mac App Store).

```bash
git clone https://github.com/xSCx/voidfeed.git
cd voidfeed
npm install
npm run build
npm start
```

Open **Plash → Add Website…** and enter:

```text
http://127.0.0.1:4173/
```

Open the searchable 7-day signal history anytime in your browser:

```text
http://127.0.0.1:4173/archive
```

### Recommended Plash Settings

- Enable **Deactivate while on battery** to preserve MacBook battery life.
- Bind a global shortcut for **Browsing Mode**: toggle it whenever a signal catches your eye, hover to freeze scrolling, and click to open the original X post or paper.

---

## Display Modes & URL Parameters

Override layout per Plash wallpaper directly via query string:

| Parameter | Values | Default | Notes |
| --- | --- | --- | --- |
| `mode` | `board`, `spotlight`, `stream` | `board` | Calm static page with periodic rotation, single-item focus, or slow continuous drift |
| `size` | `2` – `10` | `5` | Number of signals shown per page (`board` mode) |
| `rotate` | `0` or seconds | `45` | Auto-advance interval in `board` mode (`0` = manual batch switching only) |
| `theme` | `editorial`, `terminal` | `editorial` | Refined monochrome editorial vs. full-monospace hacker look |
| `lang` | `original`, `zh`, `bilingual` | `original` | `zh` renders Chinese headline + summary; `bilingual` adds faint original title |
| `images` | `1`, `0` | `1` | Show/hide muted editorial thumbnails for posts that carry real images |
| `align` | `center`, `left`, `right` | `center` | Shift the column away from your macOS desktop icons |
| `speed` | `0.5` – `2.0` | `1.0` | Physical drift velocity multiplier (`stream` mode) |
| `seconds` | `>= 4` | `14` | Dwell time per item (`spotlight` mode) |
| `status` | `1`, `0` | `1` | Show or hide the faint bottom-right status anchor |

Example URLs:

```text
http://127.0.0.1:4173/?mode=board&size=5&rotate=60
http://127.0.0.1:4173/?mode=board&rotate=0&align=left
http://127.0.0.1:4173/?mode=spotlight&theme=editorial
http://127.0.0.1:4173/?mode=stream&theme=terminal&status=0
```

**Keyboard shortcuts (in Browsing Mode or browser):** `→ / N` next batch · `←` previous batch · `X` dismiss current batch/item · `Space` pause/resume · `M` cycle mode · `L` cycle Chinese/bilingual/original · `I` toggle thumbnails · `T` toggle theme · `R` refresh now.

---

## Built-in Sources & Custom Adapters

Built-in default sources (all verified live, zero API key required):

| Source ID | Type | What it captures |
| --- | --- | --- |
| `ainews-x` | `ainews-twitter` | Parses Latent Space `[AINews]` **AI Twitter Recap** into individual `x.com` signals |
| `hn-ai` | `hackernews` | High-point AI/LLM/Agent stories from Hacker News (`x.com` links auto-tagged `X · HN`) |
| `hf-papers` | `huggingface` | Community-upvoted daily AI papers trending across X and researchers |
| `tldr-ai` | `rss` | Crisp daily AI digest headlines |
| `simon-willison` | `rss` | High-signal practical AI & agent engineering notes |
| `github-ai` | `github` | Fast-rising AI/Agent repositories from GitHub Trending (zero API rate limits) |

### Customize Configuration

Generate a personal config file at `~/.voidfeed/config.yaml`:

```bash
node dist/cli.js init
```

You can plug in any **RSS / Atom / self-hosted RSSHub X List** or any **third-party X / AI aggregator JSON API** without writing code—see [`voidfeed.example.yaml`](./voidfeed.example.yaml) for ready-to-use templates.

### Optional Chinese One-Line Summary & Noise Filtering (LLM)

In `~/.voidfeed/config.yaml`, enable `llm.enabled: true`, point `baseUrl` / `model` at any OpenAI-compatible endpoint (e.g., OpenAI, DeepSeek `https://api.deepseek.com/v1` + `deepseek-chat`, OpenRouter, or Ollama), and export the configured API key env var:

```bash
export VOIDFEED_LLM_API_KEY="sk-..."
node dist/cli.js start
```

Set `display.lang: bilingual` (original headline + crisp Chinese one-line summary) or `zh` (Chinese headline + summary), or press `L` in the browser to switch live. Distilled summaries are cached locally in `~/.voidfeed/cache.json` so items are never re-processed twice.

---

## CLI Commands

```bash
node dist/cli.js start     # Start HTTP server + background refresh scheduler
node dist/cli.js fetch     # One-shot fetch across enabled sources and write cache
node dist/cli.js doctor    # Check proxy, config, and live latency of every source
node dist/cli.js init      # Create ~/.voidfeed/config.yaml from template
```

> **Proxy support:** `voidfeed` automatically honors standard `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` environment variables.

---

## Run on Login (macOS LaunchAgent)

Keep `voidfeed` silently running in the background whenever you log in:

```bash
chmod +x scripts/install-launchd.sh
./scripts/install-launchd.sh
```

To uninstall:

```bash
./scripts/install-launchd.sh --uninstall
```

---

## Architecture

```text
[Pluggable Sources: AINews X / HN / HF Papers / GitHub / RSS / Custom JSON]
                                   │
                                   ▼
      [Cross-Source Dedupe & Consensus Ranking + Optional LLM Pass]
                                   │
                                   ▼
        [Atomic Local Cache (~/.voidfeed/cache.json) + HTTP + SSE]
                                   │
                    ┌──────────────┴──────────────┐
                    ▼                             ▼
      Plash Wallpaper (/)                Archive Search (/archive)
  Pure #000000 CSS Drift / Spotlight     7-Day History & Source Telemetry
```

---

## License

[MIT](./LICENSE) © 2026 xSCx
