// Claude Code Monitor: Claude Code sessions in the top bar + popups.
//
// Data source: the JSON files written by claude_status_hook.py to
// $XDG_RUNTIME_DIR/claude-sessions/<session_id>.json (watched with Gio.FileMonitor).
//
// - Indicator: 🔴 question / 🟡 working / 🟢 done counters; the menu lists the
//   sessions, a click brings back the session's VS Code or terminal window.
// - Popups: green (done, goes away by itself), red (question, stays until it is
//   answered). Left click = go to the session, right click = close.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const STALE_SECONDS = 12 * 3600;
const DONE_SECONDS = 8;
const POPUP_WIDTH = 380;
const ORDER = ['question', 'working', 'done', 'idle'];
const STATE_LABELS = {
    question: 'Waiting for you',
    working: 'Working',
    done: 'Done',
    idle: 'Idle',
};
const decoder = new TextDecoder();

// ---------------------------------------------------------------- helpers

function stateOf(s) {
    return ORDER.includes(s.state) ? s.state : 'idle';
}

function fmtElapsed(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 60)
        return `${sec}s`;
    if (sec < 3600)
        return `${Math.floor(sec / 60)}min`;
    return `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
}

function truncate(text, n) {
    text = (text || '').replace(/\s+/g, ' ').trim();
    return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

// "project · conversation title", or just the project until Claude has given it a title
function label(s) {
    const project = s.project || '?';
    return s.name ? `${project} · ${s.name}` : project;
}

function processAlive(pid) {
    return GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS);
}

function loadSessions(dir) {
    const out = [];
    const now = Date.now() / 1000;
    let enumerator;
    try {
        enumerator = Gio.File.new_for_path(dir).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
    } catch {
        return out;
    }
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
        const name = info.get_name();
        if (!name.endsWith('.json'))
            continue;
        const path = GLib.build_filenamev([dir, name]);
        let s;
        try {
            const [, bytes] = GLib.file_get_contents(path);
            s = JSON.parse(decoder.decode(bytes));
        } catch {
            continue;
        }
        // session closed without SessionEnd (window closed…) or too old
        if ((s.pid && !processAlive(s.pid)) || now - (s.updated || 0) > STALE_SECONDS) {
            try {
                Gio.File.new_for_path(path).delete(null);
            } catch {}
            continue;
        }
        if (s.session_id)
            out.push(s);
    }
    enumerator.close(null);
    out.sort((a, b) =>
        ORDER.indexOf(stateOf(a)) - ORDER.indexOf(stateOf(b)) ||
        (a.project || '').localeCompare(b.project || '') ||
        a.session_id.localeCompare(b.session_id));
    return out;
}

// ------------------------------------------------------------- quota

// Usage limits cached by Claude Code in ~/.claude.json (cachedUsageUtilization).
// Undocumented internal format: nothing is shown if it is missing or has changed.
const USAGE_FILE = GLib.build_filenamev([GLib.get_home_dir(), '.claude.json']);

function loadUsage() {
    try {
        const [, bytes] = GLib.file_get_contents(USAGE_FILE);
        const cache = JSON.parse(decoder.decode(bytes)).cachedUsageUtilization;
        const u = cache?.utilization;
        if (!u)
            return null;
        const limit = (kind, legacy) => {
            const l = (u.limits || []).find(x => x.kind === kind);
            const pct = l?.percent ?? u[legacy]?.utilization;
            const resets = l?.resets_at ?? u[legacy]?.resets_at;
            if (pct === undefined || pct === null)
                return null;
            const resetsAt = resets ? Date.parse(resets) / 1000 : null;
            return {pct, resetsAt};
        };
        return {
            fetchedAt: (cache.fetchedAtMs || 0) / 1000,
            session: limit('session', 'five_hour'),
            week: limit('weekly_all', 'seven_day'),
        };
    } catch {
        return null;
    }
}

function fileMtime(path) {
    try {
        return Gio.File.new_for_path(path)
            .query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null)
            .get_modification_date_time().to_unix();
    } catch {
        return 0;
    }
}

// current percentage: 0 if the reset time has passed since the measurement
function currentPct(l, now) {
    return l.resetsAt && now >= l.resetsAt ? 0 : l.pct;
}

function quotaLevel(pct) {
    return pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok';
}

function fmtReset(ts, now) {
    if (!ts)
        return '';
    const d = GLib.DateTime.new_from_unix_local(Math.floor(ts));
    return ts - now < 20 * 3600 ? d.format('%H:%M') : d.format('%a %H:%M');
}

class QuotaRow {
    constructor(title) {
        this.box = new St.BoxLayout({style_class: 'cm-quota-row', x_expand: true});
        this.title = new St.Label({text: title, style_class: 'cm-quota-title', y_align: Clutter.ActorAlign.CENTER});
        this.track = new St.Widget({style_class: 'cm-quota-track', y_align: Clutter.ActorAlign.CENTER});
        this.fill = new St.Widget({style_class: 'cm-quota-fill'});
        this.track.add_child(this.fill);
        this.value = new St.Label({style_class: 'cm-quota-value', y_align: Clutter.ActorAlign.CENTER});
        this.box.add_child(this.title);
        this.box.add_child(this.track);
        this.box.add_child(this.value);
    }

    update(l, now) {
        this.box.visible = !!l;
        if (!l)
            return;
        const pct = currentPct(l, now);
        this.fill.style_class = `cm-quota-fill cm-quota-${quotaLevel(pct)}`;
        this.fill.width = Math.round(QUOTA_BAR_WIDTH * Math.min(pct, 100) / 100);
        const reset = fmtReset(l.resetsAt, now);
        this.value.text = `${pct}%${reset ? `  ·  resets ${reset}` : ''}`;
    }
}

const QUOTA_BAR_WIDTH = 140;

// ------------------------------------------------------------- updates

const REPO_URL = 'https://github.com/flehoussel/claude-code-gnome-monitor';
const LATEST_RELEASE_API = 'https://api.github.com/repos/flehoussel/claude-code-gnome-monitor/releases/latest';
const FIRST_CHECK_SECONDS = 60;
const CHECK_INTERVAL_SECONDS = 24 * 3600;

// [major, minor, patch] from "v1.2.3" or "1.2", or null if it is not a version
function parseVersion(text) {
    const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec((text || '').trim());
    return m ? [1, 2, 3].map(i => Number(m[i] || 0)) : null;
}

function isNewer(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    if (!a || !b)
        return false;
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i])
            return a[i] > b[i];
    }
    return false;
}

// Asks GitHub for the latest release once a day and reports it when it is newer
// than the installed version. It only notifies: updating stays a manual step.
class UpdateChecker {
    constructor(currentVersion, onUpdate) {
        this._current = currentVersion;
        this._onUpdate = onUpdate;
        this._session = new Soup.Session({user_agent: 'claude-code-gnome-monitor', timeout: 20});
        this._cancellable = new Gio.Cancellable();
        this._sourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, FIRST_CHECK_SECONDS, () => {
            this._check();
            this._sourceId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, CHECK_INTERVAL_SECONDS, () => {
                this._check();
                return GLib.SOURCE_CONTINUE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _check() {
        const message = Soup.Message.new('GET', LATEST_RELEASE_API);
        message.request_headers.append('Accept', 'application/vnd.github+json');
        this._session.send_and_read_async(message, GLib.PRIORITY_LOW, this._cancellable, (session, result) => {
            try {
                const bytes = session.send_and_read_finish(result);
                if (message.get_status() !== Soup.Status.OK)
                    return;  // 404 until a release is published
                const release = JSON.parse(decoder.decode(bytes.get_data()));
                const url = String(release.html_url || '');
                if (isNewer(release.tag_name, this._current) && url.startsWith(`${REPO_URL}/`))
                    this._onUpdate(release.tag_name, url);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`[claude-code-monitor] update check: ${e.message}`);
            }
        });
    }

    destroy() {
        if (this._sourceId)
            GLib.source_remove(this._sourceId);
        this._sourceId = 0;
        this._cancellable.cancel();
        this._session.abort();
    }
}

function spawn(argv) {
    try {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    } catch (e) {
        console.warn(`[claude-code-monitor] ${argv[0]}: ${e.message}`);
    }
}

function runOutput(argv) {
    return new Promise(resolve => {
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    resolve((stdout || '').trim());
                } catch {
                    resolve('');
                }
            });
        } catch {
            resolve('');
        }
    });
}

// ------------------------------------------------- back to the window

function windows() {
    return global.display.list_all_windows().filter(w => !w.is_skip_taskbar());
}

function wmClass(w) {
    return (w.get_wm_class() || '').toLowerCase();
}

function focusVSCode(s) {
    const project = s.project || '';
    const wins = windows().filter(w => wmClass(w) === 'code' || wmClass(w).startsWith('code-'));
    // VS Code title: "file - folder - Visual Studio Code"
    const segments = w => (w.get_title() || '').split(/\s+[-—–]\s+/).map(x => x.trim());
    const win = wins.find(w => segments(w).includes(project)) ||
        wins.find(w => (w.get_title() || '').includes(project));
    if (win) {
        Main.activateWindow(win);
        return;
    }
    if (s.cwd)
        spawn(['code', s.cwd]);  // window not found: VS Code will open or find it
}

async function focusTerminal(s) {
    const all = windows();
    let candidates = s.terminal_pid ? all.filter(w => w.get_pid() === s.terminal_pid) : [];
    if (candidates.length !== 1 && s.terminator_uuid) {
        // Terminator: one process for all its windows → ask for the title of the
        // window holding this exact terminal.
        const title = await runOutput(['remotinator', 'get_window_title', '-u', s.terminator_uuid]);
        const pool = candidates.length ? candidates : all.filter(w => wmClass(w).includes('terminator'));
        const byTitle = pool.filter(w => title && w.get_title() === title);
        if (byTitle.length)
            candidates = byTitle;
        else if (!candidates.length)
            candidates = pool;
    }
    if (candidates.length)
        Main.activateWindow(candidates[0]);
}

function focusSession(s) {
    if (s.host === 'terminal')
        focusTerminal(s).catch(e => console.warn(`[claude-code-monitor] focus: ${e.message}`));
    else
        focusVSCode(s);
}

// ---------------------------------------------------------------- popups

class Popup {
    constructor(manager, session) {
        this._manager = manager;
        this.session = session;
        this.sid = session.session_id;
        this.kind = session.notify.kind;
        this.ts = session.notify.ts;
        this._timeoutId = 0;

        const done = this.kind === 'done';
        this.actor = new St.BoxLayout({
            style_class: `cm-popup cm-popup-${done ? 'done' : 'question'}`,
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
            opacity: 0,
            width: POPUP_WIDTH,
        });
        const title = done ? '✔ Done' : '❓ Claude is waiting for your answer';
        this.actor.add_child(new St.Label({
            text: title,
            style_class: 'cm-popup-title',
        }));
        // own line, wrapped, so the conversation title is never cut off by the popup type
        const sessionLabel = new St.Label({
            text: truncate(label(session), 100),
            style_class: 'cm-popup-session',
        });
        sessionLabel.clutter_text.line_wrap = true;
        this.actor.add_child(sessionLabel);
        const body = new St.Label({
            text: truncate(session.message, 220),
            style_class: 'cm-popup-body',
        });
        body.clutter_text.line_wrap = true;
        this.actor.add_child(body);
        this.actor.add_child(new St.Label({
            text: `Click: go to the session (${session.host === 'terminal' ? 'terminal' : 'VS Code'}) · right click: close`,
            style_class: 'cm-popup-hint',
        }));

        this.actor.connect('button-press-event', (_a, event) => {
            if (event.get_button() !== 3)
                focusSession(this.session);
            this.close();
            return Clutter.EVENT_STOP;
        });
        this.actor.connect('notify::height', () => this._manager.restack());

        Main.layoutManager.addTopChrome(this.actor);
        this.actor.ease({opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD});

        if (done) {
            this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, DONE_SECONDS, () => {
                this._timeoutId = 0;
                // keep the popup while the pointer is over it
                if (this.actor.hover)
                    return this._retryLater();
                this.close();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _retryLater() {
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            this._timeoutId = 0;
            if (this.actor.hover)
                return this._retryLater();
            this.close();
            return GLib.SOURCE_REMOVE;
        });
        return GLib.SOURCE_REMOVE;
    }

    close() {
        if (this._closed)
            return;
        this._closed = true;
        if (this._timeoutId)
            GLib.source_remove(this._timeoutId);
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
        this._manager.popupClosed(this);
    }
}

class PopupManager {
    constructor() {
        this._popups = [];
    }

    show(session) {
        this.closeSession(session.session_id);
        this._popups.push(new Popup(this, session));
        this.restack();
    }

    closeSession(sid) {
        for (const p of this._popups.filter(x => x.sid === sid))
            p.close();
    }

    // a red popup goes away as soon as the session no longer waits for an answer
    sync(sessionsById) {
        for (const p of [...this._popups]) {
            const s = sessionsById.get(p.sid);
            if (p.kind === 'question' && (!s || s.state !== 'question'))
                p.close();
        }
    }

    popupClosed(popup) {
        this._popups = this._popups.filter(p => p !== popup);
        this.restack();
    }

    restack() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        let y = monitor.y + Main.panel.height + 12;
        for (const p of this._popups) {
            p.actor.set_position(monitor.x + monitor.width - POPUP_WIDTH - 16, y);
            y += p.actor.height + 10;
        }
    }

    destroy() {
        for (const p of [...this._popups])
            p.close();
    }
}

// --------------------------------------------------- menu / indicator

class SessionItem {
    constructor() {
        this.session = null;
        this.item = new PopupMenu.PopupBaseMenuItem();
        const row = new St.BoxLayout({style_class: 'cm-row', x_expand: true});
        this.dot = new St.Label({text: '●', style_class: 'cm-dot', y_align: Clutter.ActorAlign.CENTER});
        const text = new St.BoxLayout({
            style_class: 'cm-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this.project = new St.Label({style_class: 'cm-row-project'});
        this.message = new St.Label({style_class: 'cm-row-msg'});
        text.add_child(this.project);
        text.add_child(this.message);
        this.status = new St.Label({style_class: 'cm-row-status', y_align: Clutter.ActorAlign.CENTER});
        this.tag = new St.Label({style_class: 'cm-row-tag', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(this.dot);
        row.add_child(text);
        row.add_child(this.status);
        row.add_child(this.tag);
        this.item.add_child(row);
        this.item.connect('activate', () => focusSession(this.session));
    }

    update(s, now) {
        this.session = s;
        const st = stateOf(s);
        const cls = `cm-state-${st}`;
        this.dot.style_class = `cm-dot ${cls}`;
        this.status.style_class = `cm-row-status ${cls}`;
        this.project.text = truncate(label(s), 60);
        this.message.text = truncate(s.message, 70);
        this.status.text = `${STATE_LABELS[st]} · ${fmtElapsed(now - (s.since || now))}`;
        this.tag.text = s.host === 'terminal' ? 'Terminal' : 'VS Code';
    }

    destroy() {
        this.item.destroy();
    }
}

class Indicator {
    constructor(uuid, path) {
        this.button = new PanelMenu.Button(0.5, 'Claude Code Monitor', false);
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box cm-indicator'});
        this.icon = new St.Icon({
            gicon: Gio.icon_new_for_string(GLib.build_filenamev([path, 'icons', 'claude-monitor-symbolic.svg'])),
            icon_size: 16,
            style_class: 'cm-icon cm-icon-idle',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this.icon);
        // drawn dots rather than a "●" glyph, whose fallback font sits off the text baseline
        this.counts = {};
        this.countLabels = {};
        for (const st of ['question', 'working', 'done']) {
            const count = new St.BoxLayout({style_class: 'cm-count', y_align: Clutter.ActorAlign.CENTER, visible: false});
            count.add_child(new St.Widget({style_class: `cm-count-dot cm-dot-bg-${st}`, y_align: Clutter.ActorAlign.CENTER}));
            this.countLabels[st] = new St.Label({style_class: `cm-count-label cm-state-${st}`, y_align: Clutter.ActorAlign.CENTER});
            count.add_child(this.countLabels[st]);
            this.counts[st] = count;
            box.add_child(count);
        }
        this.quota = new St.Label({style_class: 'cm-quota-panel', y_align: Clutter.ActorAlign.CENTER, visible: false});
        box.add_child(this.quota);
        this.button.add_child(box);

        this.empty = new PopupMenu.PopupMenuItem('No active session', {reactive: false});
        this.button.menu.addMenuItem(this.empty);
        this.items = new Map();  // session_id -> SessionItem
        this.sessions = [];

        // sessions are moved to the top of the menu, so the quota stays at the bottom
        this.quotaSep = new PopupMenu.PopupSeparatorMenuItem();
        this.button.menu.addMenuItem(this.quotaSep);
        this.quotaItem = new PopupMenu.PopupBaseMenuItem({reactive: false});
        const qbox = new St.BoxLayout({style_class: 'cm-quota', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.quotaRows = {session: new QuotaRow('5 hours'), week: new QuotaRow('7 days')};
        qbox.add_child(this.quotaRows.session.box);
        qbox.add_child(this.quotaRows.week.box);
        this.quotaAge = new St.Label({style_class: 'cm-quota-age'});
        qbox.add_child(this.quotaAge);
        this.quotaItem.add_child(qbox);
        this.button.menu.addMenuItem(this.quotaItem);
        this.usage = null;

        this.updateItem = new PopupMenu.PopupMenuItem('', {style_class: 'cm-update'});
        this.updateItem.visible = false;
        this.updateItem.connect('activate', () => {
            try {
                Gio.AppInfo.launch_default_for_uri(this._updateUrl, null);
            } catch (e) {
                console.warn(`[claude-code-monitor] open ${this._updateUrl}: ${e.message}`);
            }
        });
        this.button.menu.addMenuItem(this.updateItem);

        this._tickId = 0;
        this.button.menu.connect('open-state-changed', (_m, open) => {
            if (open && !this._tickId) {
                this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                    this.update(this.sessions);
                    return GLib.SOURCE_CONTINUE;
                });
            } else if (!open && this._tickId) {
                GLib.source_remove(this._tickId);
                this._tickId = 0;
            }
        });

        Main.panel.addToStatusArea(uuid, this.button);
    }

    setUpdate(tag, url) {
        this._updateUrl = url;
        this.updateItem.label.text = `⬆ Update available: ${tag}`;
        this.updateItem.visible = true;
    }

    setUsage(usage) {
        this.usage = usage;
    }

    _updateQuota(now) {
        const u = this.usage;
        const has = !!(u && (u.session || u.week));
        this.quotaSep.visible = this.quotaItem.visible = this.quota.visible = has;
        if (!has)
            return;
        this.quotaRows.session.update(u.session, now);
        this.quotaRows.week.update(u.week, now);
        this.quotaAge.text = u.fetchedAt ? `Measured by Claude Code ${fmtElapsed(now - u.fetchedAt)} ago` : '';
        const main = u.session || u.week;
        const pct = currentPct(main, now);
        this.quota.text = `${pct}%`;
        this.quota.style_class = `cm-quota-panel cm-quota-text-${quotaLevel(pct)}`;
    }

    update(sessions) {
        this.sessions = sessions;
        const now = Date.now() / 1000;
        this._updateQuota(now);

        let total = 0;
        for (const st of ['question', 'working', 'done']) {
            const n = sessions.filter(s => stateOf(s) === st).length;
            total += n;
            this.countLabels[st].text = String(n);
            this.counts[st].visible = n > 0;
        }
        this.icon.style_class = `cm-icon${total ? '' : ' cm-icon-idle'}`;

        const ids = new Set(sessions.map(s => s.session_id));
        for (const [sid, it] of this.items) {
            if (!ids.has(sid)) {
                it.destroy();
                this.items.delete(sid);
            }
        }
        sessions.forEach((s, i) => {
            let it = this.items.get(s.session_id);
            if (!it) {
                it = new SessionItem();
                this.items.set(s.session_id, it);
                this.button.menu.addMenuItem(it.item);
            }
            it.update(s, now);
            this.button.menu.moveMenuItem(it.item, i);
        });
        this.empty.visible = sessions.length === 0;
    }

    destroy() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        this.button.destroy();
    }
}

// ---------------------------------------------------------------- extension

export default class ClaudeMonitorExtension extends Extension {
    enable() {
        this._dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'claude-sessions']);
        GLib.mkdir_with_parents(this._dir, 0o700);

        this._usageMtime = -1;
        this._seen = new Map();  // session_id -> ts of the last popup shown
        this._primed = false;
        this._popups = new PopupManager();
        this._indicator = new Indicator(this.uuid, this.path);
        this._updates = new UpdateChecker(this.metadata['version-name'] ?? '',
            (tag, url) => this._indicator?.setUpdate(tag, url));

        this._monitor = Gio.File.new_for_path(this._dir).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._monitorId = this._monitor.connect('changed', () => this._scheduleReload());
        this._debounceId = 0;
        // safety net: clean up sessions whose process is gone
        this._pollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            this._reload();
            return GLib.SOURCE_CONTINUE;
        });
        this._reload();
    }

    disable() {
        if (this._debounceId)
            GLib.source_remove(this._debounceId);
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._debounceId = this._pollId = 0;
        this._monitor?.disconnect(this._monitorId);
        this._monitor?.cancel();
        this._monitor = null;
        this._updates?.destroy();
        this._updates = null;
        this._popups?.destroy();
        this._popups = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._seen = null;
    }

    _scheduleReload() {
        if (this._debounceId)
            return;
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._debounceId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reload() {
        const mtime = fileMtime(USAGE_FILE);
        if (mtime !== this._usageMtime) {
            this._usageMtime = mtime;
            this._indicator.setUsage(loadUsage());
        }

        const sessions = loadSessions(this._dir);
        const byId = new Map(sessions.map(s => [s.session_id, s]));

        for (const s of sessions) {
            const n = s.notify;
            if (!n?.kind || !n.ts || this._seen.get(s.session_id) === n.ts)
                continue;
            this._seen.set(s.session_id, n.ts);
            if (n.kind === 'question' && s.state !== 'question')
                continue;  // already answered in the meantime
            // when the extension starts, old events are not shown,
            // except a question still waiting for an answer
            if (this._primed || n.kind === 'question')
                this._popups.show(s);
        }
        for (const sid of [...this._seen.keys()]) {
            if (!byId.has(sid))
                this._seen.delete(sid);
        }
        this._primed = true;

        this._popups.sync(byId);
        this._indicator.update(sessions);
    }
}
