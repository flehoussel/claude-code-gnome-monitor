#!/usr/bin/env bash
# Installs the Claude Code session monitor (hooks + GNOME Shell extension) for the current user.
# Nothing is installed system-wide: the scripts run through `uv run --script`
# (isolated environment in the uv cache) and the hooks point straight at this folder.
#
#   ./install.sh              install / update the hooks
#   ./install.sh --uninstall  remove the hooks and the GNOME extension
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
SETTINGS="$HOME/.claude/settings.json"
EXT_UUID="claude-monitor@local"
EXT_LINK="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
MODE="${1:-install}"

UV="$(command -v uv || true)"
if [ -z "$UV" ]; then
  echo "✘ uv not found. Install it (no root needed): curl -LsSf https://astral.sh/uv/install.sh | sh" >&2
  exit 1
fi

mkdir -p "$HOME/.claude"
[ -f "$SETTINGS" ] && cp "$SETTINGS" "$SETTINGS.bak.$(date +%Y%m%d%H%M%S)"

"$UV" run --quiet --no-project python - "$SETTINGS" "$MODE" "$UV" "$SRC/claude_status_hook.py" <<'PY'
import json, sys
from pathlib import Path

p, mode, uv, script = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
cfg = json.loads(p.read_text()) if p.exists() and p.read_text().strip() else {}
hooks = cfg.setdefault("hooks", {})
MARK = "claude_status_hook.py"

# First remove any previous monitor entry (idempotent, and used for uninstalling)
for event in list(hooks):
    entries = []
    for e in hooks[event]:
        e["hooks"] = [h for h in e.get("hooks", []) if MARK not in h.get("command", "")]
        if e["hooks"]:
            entries.append(e)
    if entries:
        hooks[event] = entries
    else:
        del hooks[event]

if mode == "install":
    cmd = f'"{uv}" run --quiet --script "{script}"'
    hook = {"type": "command", "command": cmd, "timeout": 10}
    wanted = {
        "SessionStart": None,
        "UserPromptSubmit": None,
        "PreToolUse": "AskUserQuestion",
        "PostToolUse": "*",
        "Notification": "",
        "Stop": None,
        "SessionEnd": None,
    }
    for event, matcher in wanted.items():
        entry = {"hooks": [hook]}
        if matcher is not None:
            entry["matcher"] = matcher
        hooks.setdefault(event, []).append(entry)

if not hooks:
    del cfg["hooks"]
p.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n")
print(f"✔ Hooks {'added to' if mode == 'install' else 'removed from'} {p}")
PY

# GNOME extension: symlink to the repository + add to the list of enabled extensions
# (gnome-extensions enable does not know an extension the shell has never loaded).
set_extension_enabled() {
  command -v gsettings >/dev/null || return 0
  local current
  current="$(gsettings get org.gnome.shell enabled-extensions)"
  "$UV" run --quiet --no-project python - "$1" "$EXT_UUID" "$current" <<'PY2' | xargs -0 -r gsettings set org.gnome.shell enabled-extensions
import ast, sys
action, uuid, current = sys.argv[1:]
lst = ast.literal_eval(current.removeprefix("@as ")) or []
lst = [u for u in lst if u != uuid] + ([uuid] if action == "on" else [])
print(repr(lst), end="")
PY2
}

if [ "$MODE" = "--uninstall" ]; then
  set_extension_enabled off
  [ -L "$EXT_LINK" ] && rm "$EXT_LINK"
  echo "✔ Uninstalled (the folder $SRC is kept)."
  exit 0
fi

mkdir -p "$(dirname "$EXT_LINK")"
ln -sfn "$SRC/gnome-extension/$EXT_UUID" "$EXT_LINK"
set_extension_enabled on
echo "✔ GNOME extension linked: $EXT_LINK (active after logging out and back in)"

echo "✔ Installed (hooks → $SRC)"
echo
echo "→ Reload your VS Code windows (Ctrl+Shift+P > \"Developer: Reload Window\")"
echo "  or start a new Claude conversation for the hooks to take effect."
echo "→ Log out and back in to load the GNOME extension (✳ icon in the top bar)."
