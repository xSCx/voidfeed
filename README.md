# Voidfeed

[简体中文](./README.zh-CN.md) · [Setup guide for AI assistants](./AGENTS.md)

Voidfeed puts AI research, product releases and developer news on your Mac desktop. It refreshes 27 public sources every 15 minutes. Open a story to read an excerpt, follow the original link or copy a question into any assistant. **No account, model or Plash installation is required for the native feed.**

## Ask your assistant to install it

Paste this into a coding assistant with access to your Mac.

> Install https://github.com/xSCx/voidfeed on this Mac. Read AGENTS.md first and run the read-only setup check. Ask me which display, language, AI provider, usage stats, synced lyrics, X sync and startup options I want. Preview the settings before writing them, preserve existing settings and verify the result.

The assistant can run `node scripts/setup.mjs --json` before installing dependencies. It checks available displays and CLI executables without reading session logs or signing in. Personal X, model calls, usage collection, music and login startup are off by default.

![Board with public headlines and images disabled](docs/preview-board.png)

## Start it yourself

For the desktop app use macOS 13 or later, Node.js 22.12+ with npm, and Apple Command Line Tools (`xcode-select --install` if needed). The app builds for the current Mac's architecture. Keep the terminal running during a foreground session.

```sh
git clone https://github.com/xSCx/voidfeed.git
cd voidfeed
npm ci
npm run desktop
```

The app starts a local service, a wallpaper and a reader. Close the reader to leave the desktop visible. Use ⌘1 to reopen it, ⌘2 to toggle the desktop and ⌘Q to quit. Select a display under **窗口 → 显示器**. The wallpaper follows the available area around the menu bar and Dock. The interface is primarily Chinese. Article titles stay in their original language by default.

- For a browser or [Plash](https://sindresorhus.com/plash), run `npm run build && npm start` and open [the feed](http://127.0.0.1:4173/) or [the archive](http://127.0.0.1:4173/archive).
- If a Voidfeed server is already running, use `npm run desktop -- --attach`. Quitting the app leaves that server running.
- Use `npm run desktop -- --wallpaper` to start with the reader closed. To avoid rebuilding, run `node scripts/desktop.mjs` after the first build.
- The feed shows up to 100 unread items from the last seven days. Dismissing a story fills its slot immediately when another item fits. Use **N** to advance, **←** to go back, **X** to dismiss a page, **M** to change modes and **Esc** to leave a story. Try [spotlight](http://127.0.0.1:4173/?mode=spotlight) or [manual paging](http://127.0.0.1:4173/?mode=board&rotate=0).

## Event coverage, preferences and history

Public stories are grouped by canonical references, release versions and event stage. With noise filtering enabled, the configured model compares multilingual headlines and summaries. Open a story to see other reports, discussion links and relevant prior coverage. The model may receive bounded excerpts of public articles, READMEs, abstracts and HN comments with the screening request. The ranking uses editorial value (45%), interests (25%), freshness (15%), source quality (10%) and popularity (5%), with additional variety across sources.

Use `/archive` to adjust topic weights, reduce similar recommendations and search up to 90 days of public history, starting with the existing cache. Opening briefs and original links affects preferences locally. Paging and rotation leave stories unread. Dismissing a story hides it and its linked reports until you restore them in the archive. The browser retries unsaved dismissals on the next feed sync. Once you run out of unread items, use **继续捕获** to refresh public sources without triggering a paid X query. Personal X Home content is excluded from long-term public history. Records and preferences live next to the cache in `.history.sqlite`, with a JSON fallback for runtimes without built-in SQLite.

On macOS, Board prioritizes up to three highlights in the regular feed after the first active session each day or after 90 minutes away. Set `recap.enabled: false` to disable automatic highlights. Use `/?recap=1` to view today's highlights.

## Choose features independently

Run `npm run setup` to inspect the Mac. The first command below previews an example with Claude Code summaries and Codex usage. The second creates a private file only if no config exists.

```sh
npm run -s configure -- --agent claude --lang bilingual --usage codex --ask inline
npm run -s configure -- --agent claude --lang bilingual --usage codex --ask inline --write
```

Edit `~/.voidfeed/config.yaml` and restart to apply changes. Local `voidfeed.yaml` or `voidfeed.yml` takes precedence. Only use trusted config files. [All settings and source templates](voidfeed.example.yaml) are available in the repository. A custom sources list replaces the built-in list.

| Feature | How to select it |
| --- | --- |
| Desktop | `--screen 2 --mode board` selects the second display. Set `display.safeMargin.right` for icons or `left` for Stage Manager. |
| Original articles | `--agent off` keeps local ranking, excerpts and original links. |
| Chinese summaries | `--agent codex`, `--agent claude` or `--agent agy --model NAME`, with `--lang zh` or `--lang bilingual`. Sign in to the chosen CLI first. |
| Other agents | `--agent command --binary /absolute/path/to/wrapper`. The wrapper reads one prompt on stdin and returns only the requested JSON on stdout. Optional `llm.args` is a list of literal arguments. |
| Chat Completions | `--agent openai-compatible --base-url https://api.openai.com/v1 --model NAME`. Set `VOIDFEED_LLM_API_KEY` in the service environment. The endpoint must support JSON object responses. |
| Questions | `--ask copy` copies the question and original URL. `inline` sends the question, title and excerpt to the selected model. `ghostty-agy` sends the URL and question to an interactive agy tab in Ghostty. |
| Usage | `--usage codex,claude,agy` accepts any subset. Codex and agy support quota queries. Claude Code shows local tokens only. Cost estimates are approximate API equivalents. |
| Music | `--music` enables synced lyrics and playback controls independently of usage tracking. Requires a compatible local YouTube Music bridge. |
| X Home | `--x` enables the bridge. Load `chrome-extension/` unpacked in Chrome developer mode and opt in at [X settings](http://127.0.0.1:4173/archive#x). Only port 4173 is supported. |

## Optional music panel

Music is off by default. If you already have a compatible Pear Desktop bridge, add the following to your configuration and restart Voidfeed. Adjust the loopback port and token file path to match your bridge. Keep the token itself out of YAML.

```yaml
music:
  enabled: true
  port: 26538
  tokenFile: ~/youtube-music-bridge/.auth-token
```

The sidebar shows the player directly or offers a choice of usage and lyrics when both are enabled. Press **U** to hide or show it. Voidfeed polls the local bridge only while the player is visible. Artwork may load from external image hosts. Synced lyrics and translations depend on the bridge's `/api/v1/bridge/now-playing` endpoint. Older versions may only support playback controls. When disabled, Voidfeed skips the token file and rejects playback requests.

## Data and costs

- Public mode contacts publishers and image hosts. Settings, cache and read history normally live in `~/.voidfeed/`. The service listens on loopback. Other local processes can read it. Keep it off public networks.
- Enabling AI sends headlines and excerpts to the chosen provider on refresh and article text on demand. CLIs can retain history and consume quota. CLI flags vary by version. Check local help before enabling. There is no automatic provider fallback. Run trusted, tool-restricted adapters only. External article text is untrusted.
- Usage collection reads selected local session files and returns aggregates. Codex and agy also request quota through their CLIs. Enable `usage.onlyWhenActive` to pause on a locked or sleeping Mac.
- The Chrome extension checks the signed-in X Home in a temporary tab every 15 minutes while Chrome is open. Automation carries account risk. With AI enabled, selected excerpts go to the model. Pause on the settings page. The separate `xWatch` feature uses the paid X API. Review [pricing](https://docs.x.com/x-api/getting-started/pricing) and set a platform spending cap before enabling it. Local read counters reset if their file is removed. List up to 50 accounts in `xWatch.handles`.
- Each UTC day, Voidfeed checks `xWatch.verbatimHandles` first, then resumes polling the least recently checked accounts. Regular board rows show their full posts. With AI enabled, the selected model receives the full text for Chinese translation. Posts remain available if the model rejects them or translation fails.
- Optional `xWatch.verbatimCatchUp` raises the daily limit for full posts only, on one UTC day until the specified `until` time. Set `dailyLimit` to the daily ceiling including regular reads. The overall `totalReads` limit still applies. Leave this option unset to keep the regular budget.

## Login, diagnostics and development

Stop the foreground session first. Run `scripts/install-launchd.sh --desktop` to start the wallpaper at login or omit `--desktop` for just the server. This replaces the current user's com.voidfeed.agent job. It does not copy shell API keys or proxy settings. Logs are in `~/.voidfeed/logs`. Remove the job with `scripts/install-launchd.sh --uninstall`. This keeps your data.

Check [health](http://127.0.0.1:4173/api/health) or the archive for source failures. `node dist/cli.js doctor` refreshes enabled sources and can use model quota. Use `npm run typecheck && npm test` for offline tests and `npm run build:desktop` to build the local app. The app in dist needs the Node service.

[MIT](LICENSE) © 2026 xSCx
