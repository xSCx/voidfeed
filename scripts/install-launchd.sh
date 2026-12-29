#!/usr/bin/env bash
set -euo pipefail
umask 077
LABEL=com.voidfeed.agent
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/.voidfeed/logs"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  --uninstall)
    launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
    rm -f "$PLIST_PATH"
    echo "[voidfeed] Removed $LABEL. Personal data and config are unchanged."
    exit 0 ;;
  ""|--desktop) ;;
  *) echo 'Usage: scripts/install-launchd.sh [--desktop | --uninstall]' >&2; exit 2 ;;
esac

if [[ "${1:-}" == "--desktop" ]]; then
  npm run build:desktop
else
  npm run build
fi

mkdir -p "$PLIST_DIR" "$LOG_DIR"
temporary=$(mktemp "$PLIST_DIR/.voidfeed.XXXXXXXX")
trap 'rm -f "$temporary"' EXIT
# Serialize paths safely (including spaces, & and non-ASCII). Never persist shell credentials.
node --input-type=module - "${1:-}" "$LOG_DIR" <<'JS' | plutil -convert xml1 -o "$temporary" -
import { loadConfig } from './dist/config.js';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
const [, , mode, logs] = process.argv;
const { config } = loadConfig();
if (config.llm.enabled && (!config.llm.provider || config.llm.provider === 'openai-compatible')) {
  console.error('API mode needs '+config.llm.apiKeyEnv+' in the login environment. Shell secrets are not copied.');
}
const desktop = mode === '--desktop';
const args = desktop ? ['scripts/desktop.mjs','--wallpaper'] : ['dist/cli.js','start'];
const paths = [dirname(process.execPath),join(homedir(),'.local/bin'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'];
const env = {PATH:paths.join(':')};
if (process.env.VOIDFEED_PORT) env.VOIDFEED_PORT = String(config.server.port);
console.log(JSON.stringify({
  Label:'com.voidfeed.agent', ProgramArguments:[process.execPath,...args], WorkingDirectory:process.cwd(),
  RunAtLoad:true, KeepAlive:!desktop, EnvironmentVariables:env,
  StandardOutPath:join(logs,'stdout.log'), StandardErrorPath:join(logs,'stderr.log'),
}));
JS
plutil -lint "$temporary"
launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
mv "$temporary" "$PLIST_PATH"
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
echo "[voidfeed] Registered $LABEL. Check $LOG_DIR for startup status."
