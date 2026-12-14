<p align="center"><img src="docs/banner.svg" alt="Claude Code Monitor: Claude Code sessions in the GNOME top bar"></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/flehoussel/claude-code-gnome-monitor" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/GNOME%20Shell-46--50-4a86cf?logo=gnome&logoColor=white" alt="GNOME Shell 46 to 50">
  <img src="https://img.shields.io/badge/python-3.9%2B-3776ab?logo=python&logoColor=white" alt="Python 3.9+">
  <img src="https://img.shields.io/badge/for-Claude%20Code-d97757" alt="For Claude Code">
  <a href="https://github.com/flehoussel/claude-code-gnome-monitor/commits/main"><img src="https://img.shields.io/github/last-commit/flehoussel/claude-code-gnome-monitor" alt="Last commit"></a>
</p>

**All your Claude Code sessions in the GNOME top bar, with a popup as soon as Claude is done or waiting for your answer.**

You start Claude on three projects at once, switch to something else… and lose track of which one has finished and which one is stuck on a question. Claude Code Monitor tells you, and takes you back to the right window in one click.

<p align="center">
  <img src="docs/screenshots/topbar.png" alt="Top bar indicator: one session waiting, two working, one done"><br>
  <sub>The top bar: how many sessions wait for you, work, or are done</sub>
</p>

<p align="center">
  <img src="docs/screenshots/menu.png" width="580" alt="Menu listing four Claude Code sessions with their state"><br>
  <sub>Its menu: every session and its state. Click one to go back to it.</sub>
</p>

<table align="center">
  <tr>
    <td align="center" valign="top">
      <img src="docs/screenshots/popup-done.png" width="380" alt="Green popup: Claude is done"><br>
      <sub>Claude is done</sub>
    </td>
    <td align="center" valign="top">
      <img src="docs/screenshots/popup-question.png" width="380" alt="Red popup: Claude is waiting for your answer"><br>
      <sub>Claude is waiting for you, until you answer</sub>
    </td>
  </tr>
</table>

## Features

- **Top bar indicator**: the ✳ icon and one counter per state. The menu lists every session with its project, the conversation title Claude gave it, its state and how long it has been in it.
- **Green popup** when Claude has finished a task. It goes away on its own after a few seconds.
- **Red popup** when Claude is waiting for an answer (a question or a permission request). It stays until you answer.
- **Stacked popups**: red ones always come first, then green ones from the newest. At most five are on screen at once.
- **One click back to the session**, from the menu or a popup: the project's VS Code window, or the exact terminal Claude runs in. Right-click a popup to close it.
- **Automatic cleanup**: a session disappears when it ends, when its Claude process dies (window closed), or after 12 hours without activity.
- **Settings**: the ⚙ button at the bottom of the menu opens them (see [Settings](#settings)).

It works with Claude Code in the VS Code extension, in VS Code's integrated terminal, and in a terminal: Ptyxis, GNOME Terminal, Ghostty, Terminator, Console (kgx), Konsole, Tilix, kitty, Alacritty, WezTerm, xterm.

## Requirements

- **GNOME Shell 46 to 50** (Wayland or X11): Ubuntu 24.04 or later, Fedora 40 or later…
- **python3** (3.9 or later). The hook only uses the standard library.
- **Claude Code**
- **User extensions turned on**, which is the default. The **Extensions** app is the easiest way to check it and manage the extension: `sudo apt install gnome-shell-extension-prefs` on Ubuntu and Debian, `sudo dnf install gnome-extensions-app` on Fedora.

## Installation

```bash
git clone https://github.com/flehoussel/claude-code-gnome-monitor.git
cd claude-code-gnome-monitor
./install.sh
```

Then:

1. **Log out and log back in** so GNOME loads the extension. The ✳ icon appears in the top bar.
2. **Reload your VS Code windows** (`Ctrl+Shift+P` → *Developer: Reload Window*) or start a new Claude conversation, so the hooks are picked up.

The script:

- copies the hook to `~/.claude/hooks/claude_status_hook.py`;
- adds the monitor's hooks to `~/.claude/settings.json`, after making a copy (`settings.json.bak.<date>`). The command finds the hook through `$HOME`, so the same entry also works in a dev container that mounts `~/.claude` (see [Dev containers](#dev-containers));
- compiles the extension's settings schema (`glib-compile-schemas`);
- links `~/.local/share/gnome-shell/extensions/claude-code-gnome-monitor@flehoussel.github.io` to the repository folder and enables the extension.

It is safe to run again: it replaces its own hooks and leaves the others alone.

### Settings

Click ⚙ at the bottom of the menu, or run `gnome-extensions prefs claude-code-gnome-monitor@flehoussel.github.io`. Changes apply at once.

| Setting | Default |
| --- | --- |
| Green popup, on or off | on |
| How long the green popup stays (it also stays while the pointer is over it) | 8 s |
| Red popup, on or off | on |
| Popup position: any corner of the screen | top right |
| Hide sessions done for more than X minutes, from the menu and the counter (0: never; a new prompt brings them back) | 0 |
| Check for new releases once a day | on |

### Updating

Once a day, the extension asks GitHub for the latest release (one anonymous request to the `github.com` releases page, nothing else is sent). The ↻ button at the bottom of the menu checks right away. When a newer version is out, an **Update available** line shows at the bottom of the menu; click it to read the release notes. To update:

```bash
cd claude-code-gnome-monitor
git pull
./install.sh
```

Then log out and back in if the extension changed. Nothing is ever updated automatically.

### Uninstalling

```bash
./install.sh --uninstall
```

Removes the hooks and the copied hook script, disables the extension and deletes its link. The repository folder is kept.

## How it works

```
Claude Code ──hooks──▶ claude_status_hook.py ──writes──▶ $XDG_RUNTIME_DIR/claude-sessions/<session>.json
                                                                     │
                                                 watches the folder  ▼
                                                        GNOME Shell extension
                                                (indicator, popups, window focus)
```

**`claude_status_hook.py`** is called by Claude Code on every session event. It writes nothing to Claude's output, so it costs no tokens. It writes one JSON file per session holding the project, the state, the last message, the Claude process and the host window (VS Code or a terminal).

| Claude Code event                  | State           | Popup |
|------------------------------------|-----------------|-------|
| `SessionStart`                     | idle            |       |
| `UserPromptSubmit`, `PostToolUse`  | working         |       |
| `PreToolUse` (`AskUserQuestion`)   | question        | 🔴    |
| `Notification` (permission…)       | question        | 🔴    |
| `Stop`                             | done            | 🟢    |
| `SessionEnd`                       | session removed |       |

**The extension** (`gnome-extension/claude-code-gnome-monitor@flehoussel.github.io/`) watches that folder and updates the indicator and the popups. To go back to a session, it looks for the VS Code window whose title contains the project name (and opens it with `code` if there is none), or for the terminal window hosting Claude. With Terminator, it finds the exact window through `remotinator`.
Its settings live in a GSettings schema (`schemas/`) and are edited by `prefs.js`, the window the ⚙ button opens.

## Dev containers

Claude Code running in a VS Code dev container shows up too, provided the container can see the hook and the host's session folder. Add this to the project's `devcontainer.json`:

```jsonc
"mounts": [
    // Claude Code settings and login, including the hook and its settings.json entry
    "source=${localEnv:HOME}/.claude,target=/home/<remoteUser>/.claude,type=bind",
    "source=${localEnv:HOME}/.claude.json,target=/home/<remoteUser>/.claude.json,type=bind",
    // the folder the GNOME extension watches
    "source=${localEnv:XDG_RUNTIME_DIR}/claude-sessions,target=/tmp/claude-sessions,type=bind"
],
// where the hook writes inside the container
"containerEnv": {
    "CLAUDE_SESSIONS_DIR": "/tmp/claude-sessions"
}
```

**Replace `<remoteUser>` with the container's user**, the `remoteUser` of your `devcontainer.json` (`vscode` in most Microsoft images, but often something else in project images). The target must be that user's home: Claude Code reads `~/.claude` there. If it points anywhere else, Claude Code in the container runs with its own empty settings, never calls the hook, and the session does not show up. To check, run this in the container's terminal; it should list `claude_status_hook.py`:

```bash
ls ~/.claude/hooks/
```

Do not mount the folder under the host's `XDG_RUNTIME_DIR` path inside the container: Docker would create that parent as root, and VS Code could no longer write its own sockets there.

Then rebuild the container (*Dev Containers: Rebuild Container*).

A complete minimal example is in [`examples/devcontainer`](examples/devcontainer/.devcontainer/devcontainer.json): open that folder in VS Code and choose *Dev Containers: Reopen in Container*.

- The container needs `python3`. Without it, the hook does nothing and the session does not show up.
- The container user must have the same uid as you on the host to write in the session folder. Dev containers do this by default (`updateRemoteUserUID`).
- The session folder must exist when the container starts. The extension creates it when GNOME loads it.
- In a container, the hook does not record the Claude process (its pid means nothing on the host). If the container stops without the conversation being closed, its session stays in the menu for up to 12 hours.

## Development

- After changing **`claude_status_hook.py`**, run `./install.sh` again to copy it to `~/.claude/hooks/`.
- After changing **the settings schema** (`schemas/*.gschema.xml`), run `./install.sh` again to compile it.
- **The extension** is linked from the repository, but a change needs a log out and log back in: under Wayland, GNOME Shell cannot reload an extension in place.

### Troubleshooting

The icon does not show up:

```bash
gnome-extensions info claude-code-gnome-monitor@flehoussel.github.io
journalctl --user -b | grep -i claude-code-monitor
```

A session does not show up: check that the hooks are installed (`grep claude_status_hook ~/.claude/settings.json`), then reload the VS Code window or restart Claude. Session states can be read in `$XDG_RUNTIME_DIR/claude-sessions/`.

To simulate a session by hand:

```bash
hook() { echo "$1" | python3 ~/.claude/hooks/claude_status_hook.py; }
hook '{"hook_event_name":"Stop","session_id":"test","cwd":"'"$PWD"'","last_assistant_message":"Done!"}'
sleep 10
hook '{"hook_event_name":"SessionEnd","session_id":"test"}'
```

A green "Done!" popup appears and a `test` session shows in the menu, then the session is removed after 10 seconds. If the end step was skipped, remove it with `rm $XDG_RUNTIME_DIR/claude-sessions/test.json`; otherwise it stays for 12 hours, since no Claude process is attached to it.

## License

[MIT](LICENSE)
