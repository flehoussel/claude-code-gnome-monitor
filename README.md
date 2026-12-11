# ✳ Claude Monitor

**All your Claude Code sessions in the GNOME top bar, with a popup as soon as Claude is done or waiting for your answer.**

You start Claude on three projects at once, switch to something else… and lose track of which one has finished and which one is stuck on a question. Claude Monitor tells you, and takes you back to the right window in one click.

```
 ✳ ● 1  ● 2  ● 1          ← top bar: 🔴 question · 🟡 working · 🟢 done
┌──────────────────────────────────────────┐
│ ● api-backend     Waiting for you        │
│ ● claude-monitor  Working · 3min         │
│ ● website         Done                   │
└──────────────────────────────────────────┘
```

## Features

- **Top bar indicator**: the ✳ icon and one counter per state. The menu lists every session with its project, its state and how long it has been in it.
- **Green popup** when Claude has finished a task. It goes away on its own after a few seconds.
- **Red popup** when Claude is waiting for an answer (a question or a permission request). It stays until you answer.
- **One click back to the session**, from the menu or a popup: the project's VS Code window, or the exact terminal Claude runs in. Right-click a popup to close it.
- **Automatic cleanup**: a session disappears when it ends, when its Claude process dies (window closed), or after 12 hours without activity.

It works with Claude Code in the VS Code extension, in VS Code's integrated terminal, and in a terminal: Ptyxis, GNOME Terminal, Ghostty, Terminator, Console (kgx), Konsole, Tilix, kitty, Alacritty, WezTerm, xterm.

## Requirements

- **GNOME Shell 50** (Wayland or X11)
- **[uv](https://docs.astral.sh/uv/)**, which runs the Python hook in an isolated environment without installing anything system-wide:
  ```bash
  curl -LsSf https://astral.sh/uv/install.sh | sh
  ```
- **Claude Code**

## Installation

```bash
git clone <repository-url> claude-monitor
cd claude-monitor
./install.sh
```

Then:

1. **Log out and log back in** so GNOME loads the extension. The ✳ icon appears in the top bar.
2. **Reload your VS Code windows** (`Ctrl+Shift+P` → *Developer: Reload Window*) or start a new Claude conversation, so the hooks are picked up.

The script:

- adds the monitor's hooks to `~/.claude/settings.json`, after making a copy (`settings.json.bak.<date>`);
- links `~/.local/share/gnome-shell/extensions/claude-monitor@local` to the repository folder and enables the extension.

It is safe to run again: it replaces its own hooks and leaves the others alone.

### Uninstalling

```bash
./install.sh --uninstall
```

Removes the hooks, disables the extension and deletes its link. The repository folder is kept.

## How it works

```
Claude Code ──hooks──▶ claude_status_hook.py ──writes──▶ $XDG_RUNTIME_DIR/claude-sessions/<session>.json
                                                                     │
                                                 watches the folder  ▼
                                                        GNOME Shell extension
                                                (indicator, popups, window focus)
```

**`claude_status_hook.py`** is called by Claude Code on every session event. It writes one JSON file per session holding the project, the state, the last message, the Claude process and the host window (VS Code or a terminal).

| Claude Code event                  | State           | Popup |
|------------------------------------|-----------------|-------|
| `SessionStart`                     | idle            |       |
| `UserPromptSubmit`, `PostToolUse`  | working         |       |
| `PreToolUse` (`AskUserQuestion`)   | question        | 🔴    |
| `Notification` (permission…)       | question        | 🔴    |
| `Stop`                             | done            | 🟢    |
| `SessionEnd`                       | session removed |       |

**The extension** (`gnome-extension/claude-monitor@local/`) watches that folder and updates the indicator and the popups. To go back to a session, it looks for the VS Code window whose title contains the project name (and opens it with `code` if there is none), or for the terminal window hosting Claude. With Terminator, it finds the exact window through `remotinator`.

## Development

The hook and the extension point straight at the repository:

- a change to **`claude_status_hook.py`** applies from the next Claude event;
- a change to **the extension** needs a log out and log back in: under Wayland, GNOME Shell cannot reload an extension in place.

### Troubleshooting

The icon does not show up:

```bash
gnome-extensions info claude-monitor@local
journalctl --user -b | grep -i claude-monitor
```

A session does not show up: check that the hooks are installed (`grep claude_status_hook ~/.claude/settings.json`), then reload the VS Code window or restart Claude. Session states can be read in `$XDG_RUNTIME_DIR/claude-sessions/`.

To simulate a session by hand:

```bash
hook() { echo "$1" | uv run --quiet --script claude_status_hook.py; }
hook '{"hook_event_name":"Stop","session_id":"test","cwd":"'"$PWD"'","last_assistant_message":"Done!"}'
sleep 10
hook '{"hook_event_name":"SessionEnd","session_id":"test"}'
```

A green "Done!" popup appears and a `test` session shows in the menu, then the session is removed after 10 seconds. If the end step was skipped, remove it with `rm $XDG_RUNTIME_DIR/claude-sessions/test.json`; otherwise it stays for 12 hours, since no Claude process is attached to it.
