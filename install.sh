#!/usr/bin/env bash
# Installs the Claude Code session monitor (hook + GNOME Shell extension) for the current user.
#
# The hook is copied to ~/.claude/hooks/ and called through $HOME, so the same
# settings.json entry also works in a dev container that mounts ~/.claude.
# Run this script again after any change to claude_status_hook.py.
#
#   ./install.sh              install / update
#   ./install.sh --uninstall  remove the hook and the GNOME extension
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
SETTINGS="$HOME/.claude/settings.json"
HOOK_NAME="claude_status_hook.py"
HOOK_DEST="$HOME/.claude/hooks/$HOOK_NAME"
EXT_UUID="claude-code-gnome-monitor@flehoussel.github.io"
# uuid used before the rename; removed if still installed
OLD_EXT_UUID="claude-monitor@local"
EXT_LINK="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
MODE="${1:-install}"

if ! command -v python3 >/dev/null; then
  echo "✘ python3 not found." >&2
  exit 1
fi

mkdir -p "$HOME/.claude"
[ -f "$SETTINGS" ] && cp "$SETTINGS" "$SETTINGS.bak.$(date +%Y%m%d%H%M%S)"

python3 - "$SETTINGS" "$MODE" "$HOOK_NAME" <<'PY'
import json, sys
from pathlib import Path

p, mode, name = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
cfg = json.loads(p.read_text()) if p.exists() and p.read_text().strip() else {}
hooks = cfg.setdefault("hooks", {})

# First remove any previous monitor entry (idempotent, and used for uninstalling)
for event in list(hooks):
    entries = []
    for e in hooks[event]:
        e["hooks"] = [h for h in e.get("hooks", []) if name not in h.get("command", "")]
        if e["hooks"]:
            entries.append(e)
    if entries:
        hooks[event] = entries
    else:
        del hooks[event]

if mode == "install":
    # $HOME is expanded by the shell that runs the hook: /home/<you> on the host,
    # the container's home in a dev container. Without python3, the hook does nothing.
    cmd = f'command -v python3 >/dev/null && python3 "$HOME/.claude/hooks/{name}" || true'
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

# GNOME extension: add to / remove from the list of enabled extensions
# (gnome-extensions enable does not know an extension the shell has never loaded).
set_extension_enabled() {  # on|off [uuid]
  command -v gsettings >/dev/null || return 0
  local current
  current="$(gsettings get org.gnome.shell enabled-extensions)"
  python3 - "$1" "${2:-$EXT_UUID}" "$current" <<'PY2' | xargs -0 -r gsettings set org.gnome.shell enabled-extensions
import ast, sys
action, uuid, current = sys.argv[1:]
lst = ast.literal_eval(current.removeprefix("@as ")) or []
lst = [u for u in lst if u != uuid] + ([uuid] if action == "on" else [])
print(repr(lst), end="")
PY2
}

remove_old_extension() {
  local old_link="$HOME/.local/share/gnome-shell/extensions/$OLD_EXT_UUID"
  set_extension_enabled off "$OLD_EXT_UUID"
  if [ -L "$old_link" ]; then rm "$old_link"; fi
}

if [ "$MODE" = "--uninstall" ]; then
  remove_old_extension
  rm -f "$HOOK_DEST"
  set_extension_enabled off
  [ -L "$EXT_LINK" ] && rm "$EXT_LINK"
  echo "✔ Uninstalled (the folder $SRC is kept)."
  exit 0
fi

mkdir -p "$(dirname "$HOOK_DEST")"
install -m 755 "$SRC/$HOOK_NAME" "$HOOK_DEST"
echo "✔ Hook copied: $HOOK_DEST"

remove_old_extension
# the settings schema is compiled next to the sources (the extension is a symlink to them)
command -v glib-compile-schemas >/dev/null || { echo "glib-compile-schemas is required (libglib2.0-bin)" >&2; exit 1; }
glib-compile-schemas "$SRC/gnome-extension/$EXT_UUID/schemas"
mkdir -p "$(dirname "$EXT_LINK")"
ln -sfn "$SRC/gnome-extension/$EXT_UUID" "$EXT_LINK"
set_extension_enabled on
echo "✔ GNOME extension linked: $EXT_LINK (active after logging out and back in)"

# GNOME silently skips an extension made for another shell version
shell_major="$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1)"
if [ -n "$shell_major" ] && ! python3 -c 'import json, sys; sys.exit(sys.argv[2] not in json.load(open(sys.argv[1]))["shell-version"])' \
    "$SRC/gnome-extension/$EXT_UUID/metadata.json" "$shell_major"; then
  echo "⚠ GNOME Shell $shell_major is not supported by this version of the extension: GNOME will not load it." >&2
fi
# ...and every user extension when they are turned off (Extensions app main switch)
if [ "$(gsettings get org.gnome.shell disable-user-extensions 2>/dev/null)" = "true" ]; then
  echo "⚠ User extensions are turned off. Turn them on in the Extensions app, or run:" >&2
  echo "    gsettings set org.gnome.shell disable-user-extensions false" >&2
fi

echo
echo "→ Reload your VS Code windows (Ctrl+Shift+P > \"Developer: Reload Window\")"
echo "  or start a new Claude conversation for the hooks to take effect."
echo "→ Log out and back in to load the GNOME extension (✳ icon in the top bar)."
