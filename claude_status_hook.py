#!/usr/bin/env python3
"""Claude Code hook: records the state of each session for the GNOME extension.

Called by Claude Code (VS Code or terminal) with a JSON object on stdin.
State is written to $XDG_RUNTIME_DIR/claude-sessions/<session_id>.json
(or $CLAUDE_SESSIONS_DIR when set, e.g. in a dev container).
Standard library only: runs with the python3 of the host or of a dev container.
"""
import json
import os
import sys
import time
from pathlib import Path

STATE_DIR = (Path(os.environ["CLAUDE_SESSIONS_DIR"]) if os.environ.get("CLAUDE_SESSIONS_DIR")
             else Path(os.environ.get("XDG_RUNTIME_DIR") or "/tmp") / "claude-sessions")

QUESTION_TYPES = {"permission_prompt", "elicitation_dialog", "agent_needs_input"}

# In a container, pids do not match those of the host running the extension:
# record none (otherwise the session would be seen as dead).
IN_CONTAINER = Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


def session_name(sid):
    """Title Claude Code gives the conversation (e.g. "Fix login bug").

    Read from <config>/sessions/<pid>.json, which Claude Code keeps up to date itself.
    Undocumented internal format: returns None if it is missing or has changed.
    """
    folder = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "sessions"
    best = None
    try:
        for f in folder.glob("*.json"):
            try:
                d = json.loads(f.read_text())
            except Exception:
                continue
            if d.get("sessionId") == sid and d.get("name"):
                if best is None or d.get("updatedAt", 0) > best.get("updatedAt", 0):
                    best = d
    except Exception:
        return None
    return best["name"] if best else None


def find_claude_pid():
    """Walk up the parent processes to find the session's 'claude' process.

    Compares the program name (not the whole command line): the intermediate
    shell `sh -c ".../claude_status_hook.py"` also contains "claude".
    - VS Code extension: exe = .../native-binary/claude
    - CLI (native installer): argv[0] = claude, exe = ~/.local/share/claude/versions/X.Y.Z
    """
    if IN_CONTAINER:
        return None
    pid = os.getppid()
    for _ in range(8):
        try:
            exe = os.readlink(f"/proc/{pid}/exe")
            argv0 = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0", 1)[0].decode(errors="ignore")
            if (os.path.basename(exe) == "claude" or os.path.basename(argv0) == "claude"
                    or "/claude/versions/" in exe):
                return pid
            stat = Path(f"/proc/{pid}/stat").read_text()
            pid = int(stat.rsplit(")", 1)[1].split()[1])
            if pid <= 1:
                break
        except Exception:
            break
    return None


def parent_pid(pid):
    return int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])


def proc_names(pid):
    """Possible names of a process: executable and argv[0]/argv[1] (e.g. python3 /usr/bin/terminator)."""
    names = set()
    try:
        names.add(os.path.basename(os.readlink(f"/proc/{pid}/exe")))
    except OSError:
        pass
    try:
        args = Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")[:2]
        names.update(os.path.basename(a.decode(errors="ignore")) for a in args if a)
    except OSError:
        pass
    return names


KNOWN_TERMINALS = ["ptyxis", "gnome-terminal-server", "ghostty", "terminator", "kgx",
                   "konsole", "tilix", "kitty", "alacritty", "wezterm-gui", "xterm"]


def find_host(claude_pid):
    """(host, terminal name, terminal pid); host = 'vscode' (extension or
    integrated terminal) or 'terminal'."""
    if (os.environ.get("CLAUDE_CODE_ENTRYPOINT") == "claude-vscode"
            or os.environ.get("TERM_PROGRAM") == "vscode"):
        return "vscode", None, None
    pid = claude_pid
    for _ in range(10):
        try:
            pid = parent_pid(pid)
        except Exception:
            break
        if pid <= 1:
            break
        names = proc_names(pid)
        for t in KNOWN_TERMINALS:
            if t in names:
                return "terminal", t, pid
        if "code" in names:
            return "vscode", None, None
    return "terminal", None, None


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = {}

    event = data.get("hook_event_name") or (sys.argv[1] if len(sys.argv) > 1 else "")
    sid = data.get("session_id") or "unknown"
    cwd = data.get("cwd") or os.getcwd()
    project = os.path.basename(cwd.rstrip("/")) or cwd

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    f = STATE_DIR / f"{sid}.json"

    if event == "SessionEnd":
        f.unlink(missing_ok=True)
        return

    prev = {}
    if f.exists():
        try:
            prev = json.loads(f.read_text())
        except Exception:
            prev = {}

    state = prev.get("state", "idle")
    msg = prev.get("message", "")
    show = None
    tool = data.get("tool_name", "")

    if event == "SessionStart":
        state, msg = "idle", "Session started"
    elif event == "UserPromptSubmit":
        state, msg = "working", (data.get("prompt") or "").strip().replace("\n", " ")[:140]
    elif event == "PreToolUse" and tool == "AskUserQuestion":
        qs = (data.get("tool_input") or {}).get("questions") or [{}]
        state, msg, show = "question", qs[0].get("question", "Claude has a question for you"), "question"
    elif event == "PostToolUse":
        state, msg = "working", f"Tool: {tool}" if tool else msg
    elif event == "Notification":
        ntype = data.get("notification_type", "")
        if ntype in QUESTION_TYPES or (not ntype and "permission" in data.get("message", "").lower()):
            state, msg, show = "question", data.get("message") or "Claude is waiting for your answer", "question"
        # idle_prompt: already shown in green by Stop, nothing to do
    elif event == "Stop":
        last = (data.get("last_assistant_message") or "").strip().replace("\n", " ")
        state, msg, show = "done", (last[:140] or "Task done"), "done"
    else:
        return

    changed = state != prev.get("state")
    pid = prev.get("pid") or find_claude_pid()
    if "host" in prev:
        host, terminal, terminal_pid = prev["host"], prev.get("terminal"), prev.get("terminal_pid")
    else:
        host, terminal, terminal_pid = find_host(pid or os.getppid())
    record = {
        "session_id": sid,
        "project": project,
        # the title shows up a few seconds after the first message, so read it on every event
        "name": session_name(sid) or prev.get("name"),
        "cwd": cwd,
        "state": state,
        "message": msg,
        "since": time.time() if changed else prev.get("since", time.time()),
        "updated": time.time(),
        "pid": pid,
        "host": host,
        "terminal": terminal,
        "terminal_pid": terminal_pid,
        # identifies the exact Terminator terminal (remotinator get_window_title -u …)
        "terminator_uuid": os.environ.get("TERMINATOR_UUID") if terminal == "terminator" else None,
        # popup event read by the GNOME extension (new ts => new popup)
        "notify": {"kind": show, "ts": time.time()} if show else prev.get("notify"),
    }
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False))
    tmp.replace(f)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass  # a hook must never block Claude
    sys.exit(0)
