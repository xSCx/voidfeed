#!/bin/zsh -f
set -eu
# Keep the user's text out of shell source, history and child environments.
prompt_text=$VOIDFEED_PROMPT
binary=$VOIDFEED_AGY
ready=$VOIDFEED_READY
unset VOIDFEED_PROMPT VOIDFEED_AGY VOIDFEED_READY
command -v -- "$binary" >/dev/null
: > "$ready"
exec "$binary" --prompt-interactive "$prompt_text"
