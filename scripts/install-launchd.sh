#!/usr/bin/env bash
set -euo pipefail

LABEL="com.voidfeed.agent"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/.voidfeed/logs"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node)"
PORT="${VOIDFEED_PORT:-4173}"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "[voidfeed] Uninstalled LaunchAgent ($LABEL)"
  exit 0
fi

if [[ ! -f "$REPO_DIR/dist/cli.js" ]]; then
  echo "[voidfeed] dist/cli.js not found. Building first..."
  (cd "$REPO_DIR" && npm run build)
fi

mkdir -p "$PLIST_DIR" "$LOG_DIR"

EXTRA_ENV_BLOCK=""
if [[ -n "${HTTPS_PROXY:-${https_proxy:-}}" ]]; then
  PROXY_VAL="${HTTPS_PROXY:-${https_proxy:-}}"
  EXTRA_ENV_BLOCK="${EXTRA_ENV_BLOCK}    <key>HTTPS_PROXY</key>
    <string>${PROXY_VAL}</string>
    <key>HTTP_PROXY</key>
    <string>${PROXY_VAL}</string>
"
fi
for KEY_NAME in VOIDFEED_LLM_API_KEY DEEPSEEK_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY; do
  KEY_VAL="${!KEY_NAME:-}"
  if [[ -n "$KEY_VAL" ]]; then
    EXTRA_ENV_BLOCK="${EXTRA_ENV_BLOCK}    <key>${KEY_NAME}</key>
    <string>${KEY_VAL}</string>
"
  fi
done

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${REPO_DIR}/dist/cli.js</string>
    <string>start</string>
    <string>--port</string>
    <string>${PORT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${REPO_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
${EXTRA_ENV_BLOCK}  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/stdout.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/stderr.log</string>
</dict>
</plist>
EOF

chmod 600 "$PLIST_PATH"
launchctl bootout "gui/$(id -u)" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"

echo "[voidfeed] Installed & started LaunchAgent ($LABEL)"
echo "[voidfeed] Plash URL:   http://127.0.0.1:${PORT}/"
echo "[voidfeed] Archive URL: http://127.0.0.1:${PORT}/archive"
echo "[voidfeed] Logs:        ${LOG_DIR}/"
echo "[voidfeed] To remove:   $0 --uninstall"
