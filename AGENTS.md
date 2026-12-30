# Helping someone set up Voidfeed

Use this guide when the user asks to install, configure or upgrade Voidfeed. For code changes, run `npm run typecheck`, `npm test` and the relevant build. Keep personal YAML, caches, logs and credentials out of Git.

## First check the Mac

- Reply in the user's language. Read the matching README. Explain that the basic feed works with no model, login or subscription.
- Check `node -v` and `npm -v`. Run `node scripts/setup.mjs --json` from the checkout. It reports OS, CPU, Swift availability, visible display sizes, known CLI executables, config presence and whether port 4173 is free. Executable presence does not establish login, model access or consent.
- If a config exists, preserve it. Explain the effective settings without displaying secrets. A project-local voidfeed.yaml or voidfeed.yml takes precedence over ~/.voidfeed/config.yaml. Check whether an existing service owns the port before proposing a second instance. Never stop another service or replace an existing login item silently.

## Ask before configuring

Ask once in a short, personalized message and wait for the user's choices. Skip answered questions. Offer a public-feed-only preset and explain what it includes. Prefer the actual detected displays and CLIs. For example, on a Mac with two screens and Codex installed, ask in the user's language:

> I found a built-in display, an external display and Codex. You can reply “basic” for the main desktop, original headlines, no AI, no usage tracking, no music, no personal X and manual startup. Or pick your preferences.
>
> 1. Where should the feed appear? Main display, second display, browser or Plash? Should I leave room for desktop icons or Stage Manager?
> 2. Keep original articles, or enable Chinese headlines and briefs with Codex or another provider? AI sends article text to the chosen model and can consume quota. Questions can be copied into any assistant or answered here by the chosen model.
> 3. Show usage for any agents? This reads selected local session logs. Codex and agy can also contact their services for quota.
> 4. Include personal X Home? The optional Chrome extension opens background tabs with your signed-in account. Automation carries account risk. With AI on, filtered excerpts also go to the chosen model.
> 5. Show lyrics and playback controls from an existing local Pear Desktop bridge? This is optional and independent of usage.
> 6. Start manually, or register a login item for the desktop or service alone?

If the user selects AI, clarify only missing choices, including endpoint and model when required. Avoid asking for keys, tokens, cookies or pasted transcripts. Use the user's local sign-in or environment. Never silently enable a paid API, switch providers, run a comparison or use an assistant's own account. X API watch is separate and requires a user-approved account list and budget.

## Preview, apply and verify

1. Run `npm ci`. For a fresh install run `npm run -s configure` with the chosen flags, without `--write`. Show the proposed settings in plain language. If the choices are confirmed, repeat with `--write`. For existing files, change only the approved fields and preserve unrelated keys and comments.
2. Supported flags are `--screen 1` (one-based), `--mode board|spotlight|stream`, `--lang original|zh|bilingual`, `--port 4173`, `--agent off|codex|claude|agy|command|openai-compatible`, `--model NAME`, `--binary PATH`, `--base-url URL`, `--ask copy|inline|ghostty-agy`, `--usage codex,claude,agy` (choose a subset or off), `--music` for the local player, and `--x` for the extension bridge. Music is off by default. Configure `music.port` and `music.tokenFile` if needed. Never ask for the token itself. The extension requires 127.0.0.1:4173. For custom commands, use a trusted wrapper with fixed arguments. Never build shell commands from feed content.
3. Run `npm run desktop` for a foreground native session, or `npm run build && npm start` for browser/Plash. Use `npm run desktop -- --attach` only for an existing Voidfeed server. For requested login startup use `scripts/install-launchd.sh --desktop` or `scripts/install-launchd.sh` instead of a second server. Do not register a login item for a trial.
4. Check /api/health and /api/feed on the chosen port after refresh. Report only counts and selected provider status. Verify the requested surface and link handling where possible. Confirm whether summaries actually appeared and whether usage has data. The X extension needs a separate user action at /archive#x. Distinguish a successful build from a working desktop and actual live model or X access.
5. Tell the user how to reopen, change settings and stop Voidfeed. Quit the foreground app or use Ctrl+C. Remove login startup with `scripts/install-launchd.sh --uninstall`. Keep data unless asked to remove it.
