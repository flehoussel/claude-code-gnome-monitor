// Preferences window of Claude Code Monitor (runs in its own process, not in the shell).

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const POSITIONS = [
    ['top-right', 'Top right'],
    ['bottom-right', 'Bottom right'],
    ['top-left', 'Top left'],
    ['bottom-left', 'Bottom left'],
];

export default class ClaudeMonitorPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;  // keep it alive as long as the window

        const page = new Adw.PreferencesPage({icon_name: 'preferences-system-symbolic'});
        window.add(page);

        // ------------------------------------------------------------ popups
        const popups = new Adw.PreferencesGroup({title: 'Popups'});
        page.add(popups);

        const showDone = new Adw.SwitchRow({
            title: 'Green popup',
            subtitle: 'When Claude has finished',
        });
        settings.bind('show-done-popups', showDone, 'active', Gio.SettingsBindFlags.DEFAULT);
        popups.add(showDone);

        const doneSeconds = Adw.SpinRow.new_with_range(2, 120, 1);
        doneSeconds.title = 'Green popup duration';
        doneSeconds.subtitle = 'Seconds on screen (it stays while the pointer is over it)';
        settings.bind('done-popup-seconds', doneSeconds, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('show-done-popups', doneSeconds, 'sensitive', Gio.SettingsBindFlags.GET);
        popups.add(doneSeconds);

        const showQuestion = new Adw.SwitchRow({
            title: 'Red popup',
            subtitle: 'When Claude is waiting for your answer',
        });
        settings.bind('show-question-popups', showQuestion, 'active', Gio.SettingsBindFlags.DEFAULT);
        popups.add(showQuestion);

        const position = new Adw.ComboRow({
            title: 'Position',
            model: Gtk.StringList.new(POSITIONS.map(([, name]) => name)),
        });
        const syncPosition = () => {
            const i = POSITIONS.findIndex(([value]) => value === settings.get_string('popup-position'));
            position.selected = Math.max(0, i);
        };
        syncPosition();
        settings.connect('changed::popup-position', syncPosition);
        position.connect('notify::selected', () => {
            const value = POSITIONS[position.selected]?.[0];
            if (value && value !== settings.get_string('popup-position'))
                settings.set_string('popup-position', value);
        });
        popups.add(position);

        // -------------------------------------------------------------- menu
        const menu = new Adw.PreferencesGroup({title: 'Menu'});
        page.add(menu);

        const hideDone = Adw.SpinRow.new_with_range(0, 1440, 5);
        hideDone.title = 'Hide sessions done for more than';
        hideDone.subtitle = 'Minutes since Claude finished, 0 never hides them. A new prompt brings the session back.';
        settings.bind('hide-done-after-minutes', hideDone, 'value', Gio.SettingsBindFlags.DEFAULT);
        menu.add(hideDone);

        // ----------------------------------------------------------- updates
        const updates = new Adw.PreferencesGroup({
            title: 'Updates',
            description: 'Updating stays a manual step: see the README',
        });
        page.add(updates);

        const checkUpdates = new Adw.SwitchRow({
            title: 'Check for new releases',
            subtitle: 'Once a day, on GitHub',
        });
        settings.bind('check-updates', checkUpdates, 'active', Gio.SettingsBindFlags.DEFAULT);
        updates.add(checkUpdates);
    }
}
