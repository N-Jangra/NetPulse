// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import NM from 'gi://NM';
import PangoCairo from 'gi://PangoCairo';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {getAlertControlSensitivity} from './monitoring.js';
import {parseSpeedHistory} from './speedhistory.js';
import {formatSpeed, formatHistoryBytes, formatTrafficHourDate, formatTrafficHourRange, filterTrafficByDay, inspectTrafficHistory, resolveHistoryWarningCount, summarizeTrafficHistory, trafficDayKeys} from './traffic.js';

const HISTORY_CSS = `
.np-bar { background-color: alpha(currentColor, .10); border-radius: 999px; min-height: 6px; }
.np-bar-rx { background-color: #57e389; border-radius: 999px; min-height: 6px; }
.np-bar-tx { background-color: #d34615; border-radius: 999px; min-height: 6px; }
.np-bar-thin, .np-bar-thin .np-bar-rx, .np-bar-thin .np-bar-tx { min-height: 4px; }
`;

function splitBar(width, rxBytes, txBytes, fraction = 1) {
    const total = rxBytes + txBytes;
    const track = new Gtk.Box({css_classes: ['np-bar'], width_request: width, halign: Gtk.Align.START, valign: Gtk.Align.CENTER, spacing: 2});
    if (total > 0) {
        const filled = Math.max(8, Math.round(width * Math.min(1, fraction)));
        const rx = Math.max(3, Math.round(filled * rxBytes / total));
        track.append(new Gtk.Box({css_classes: ['np-bar-rx'], width_request: rx}));
        track.append(new Gtk.Box({css_classes: ['np-bar-tx'], width_request: Math.max(3, filled - rx - 2)}));
    }
    return track;
}

const POSITION_IDS = ['before-activities', 'after-activities', 'before-calendar', 'after-calendar', 'before-quick-settings'];
const POSITION_NAMES = ['Left of Activities', 'Right of Activities', 'Left of calendar', 'Right of calendar', 'Left of Quick Settings'];
const DISPLAY_IDS = ['dot', 'text', 'both'];
const DISPLAY_NAMES = ['Dot only', 'Text only', 'Dot and text'];


// Sidebar + content layout (like Bluetooth Battery Meter): one list row per page.
function splitPrefs(window, appTitle, pages, startIndex = 0) {
    window.set_default_size(1120, 800);
    window.add(new Adw.PreferencesPage()); // keeps AdwPreferencesWindow happy
    const split = new Adw.NavigationSplitView({hexpand: true, vexpand: true, sidebar_width_fraction: 0.277});
    const bin = new Adw.BreakpointBin({width_request: 100, height_request: 100});
    const bp = new Adw.Breakpoint();
    bp.set_condition(Adw.BreakpointCondition.parse('max-width: 610px'));
    bp.add_setter(split, 'collapsed', true);
    bin.add_breakpoint(bp);
    bin.set_child(split);
    window.set_content(bin);

    const sideToolbar = new Adw.ToolbarView();
    sideToolbar.add_top_bar(new Adw.HeaderBar());
    const list = new Gtk.ListBox();
    list.add_css_class('navigation-sidebar');
    const scroll = new Gtk.ScrolledWindow({hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true, hexpand: true});
    scroll.set_child(list);
    sideToolbar.set_content(scroll);
    const sidebar = new Adw.NavigationPage({title: appTitle});
    sidebar.set_child(sideToolbar);
    split.set_sidebar(sidebar);

    const stack = new Gtk.Stack({transition_type: Gtk.StackTransitionType.CROSSFADE});
    const contentToolbar = new Adw.ToolbarView();
    contentToolbar.add_top_bar(new Adw.HeaderBar());
    contentToolbar.set_content(stack);
    const content = new Adw.NavigationPage({title: pages[0].get_title()});
    content.set_child(contentToolbar);
    split.set_content(content);

    pages.forEach((page, i) => {
        const id = `page-${i}`;
        const row = new Gtk.ListBoxRow();
        row._id = id;
        row._title = page.get_title();
        const box = new Gtk.Box({spacing: 12, margin_top: 12, margin_bottom: 12, margin_start: 6, margin_end: 6});
        box.append(new Gtk.Image({icon_name: page.get_icon_name()}));
        box.append(new Gtk.Label({label: row._title, xalign: 0}));
        row.set_child(box);
        stack.add_named(page, id);
        list.append(row);
        if (i === startIndex)
            list.select_row(row);
    });
    if (startIndex > 0) {
        split.set_show_content(true);
        content.set_title(pages[startIndex].get_title());
        stack.set_visible_child_name(`page-${startIndex}`);
    }
    list.connect('row-activated', (_l, row) => {
        split.set_show_content(true);
        content.set_title(row._title);
        stack.set_visible_child_name(row._id);
    });
}

export default class NetPulsePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const cssProvider = new Gtk.CssProvider();
        cssProvider.load_from_string(HISTORY_CSS);
        Gtk.StyleContext.add_provider_for_display(window.get_display(), cssProvider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        const savedPosition = settings.get_string('indicator-position');
        const migratedPosition = {left: 'before-activities', center: 'after-activities', right: 'before-calendar'}[savedPosition];
        if (migratedPosition)
            settings.set_string('indicator-position', migratedPosition);
        const mk = (title, icon) => new Adw.PreferencesPage({title, icon_name: icon});
        const pLook = mk('Look', 'preferences-desktop-theme-symbolic');
        const pBar = mk('Top bar', 'user-desktop-symbolic');
        const pHistory = mk('History', 'view-list-symbolic');
        const pNet = mk('Monitoring', 'network-wired-symbolic');
        const pSpeed = mk('Speed test', 'network-transmit-receive-symbolic');
        const pAlert = mk('Alerts', 'preferences-system-notifications-symbolic');
        const pAbout = mk('About', 'help-about-symbolic');

        const look = new Adw.PreferencesGroup({title: 'Theme', description: 'Choose the menu theme and how speed test results look. The speed test follows the selected theme and color scheme.'});
        look.add(this._combo(settings, 'skin', 'Theme', ['yaru', 'adwaita'], ['Ubuntu Yaru', 'GNOME Adwaita']));
        look.add(this._combo(settings, 'color-scheme', 'Color scheme', ['system', 'dark', 'light'], ['Follow system', 'Dark', 'Light']));
        pLook.add(look);

        const panel = new Adw.PreferencesGroup({
            title: 'Top bar indicator',
            description: 'Choose where NetPulse appears and what its compact status shows.',
        });
        panel.add(this._combo(settings, 'indicator-position', 'Position', POSITION_IDS, POSITION_NAMES));
        panel.add(this._combo(settings, 'indicator-display', 'Display', DISPLAY_IDS, DISPLAY_NAMES));
        panel.add(this._entry(settings, 'indicator-text', 'Indicator text', 'Short label shown beside the status dot'));
        panel.add(this._switch(settings, 'indicator-show-latency', 'Show internet latency'));
        panel.add(this._fontFamilyRow(settings, 'indicator-font-family', 'Indicator font'));
        panel.add(this._switch(settings, 'indicator-font-bold', 'Bold indicator text'));
        panel.add(this._spin(settings, 'indicator-font-size', 'Indicator font size (pixels)', 8, 24));
        pBar.add(panel);

        const traffic = new Adw.PreferencesGroup({
            title: 'Live traffic rates',
            description: 'Optional receive and send rates for the interfaces NetPulse is monitoring.',
        });
        const trafficRows = [this._switch(settings, 'traffic-visible', 'Show traffic in the top bar')];
        traffic.add(trafficRows[0]);
        for (const row of [
            this._combo(settings, 'traffic-direction', 'Directions',
                ['inbound', 'outbound', 'both', 'total', 'both-total'],
                ['Incoming', 'Outgoing', 'In + out', 'Total', 'In + out + total']),
            this._combo(settings, 'traffic-presentation', 'Labels',
                ['text', 'icons', 'both'], ['Text labels', 'Arrows', 'Arrows and labels']),
            this._combo(settings, 'traffic-units', 'Units',
                ['auto', 'B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'], ['Automatic', 'B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s']),
            this._spin(settings, 'traffic-interval-seconds', 'Update interval (seconds)', 1, 60),
        ]) {
            trafficRows.push(row);
            traffic.add(row);
        }
        traffic.add(this._fontFamilyRow(settings, 'traffic-font-family', 'Traffic font'));
        traffic.add(this._switch(settings, 'traffic-font-bold', 'Bold text'));
        traffic.add(this._spin(settings, 'traffic-font-size', 'Font size (pixels)', 8, 20));
        const syncTrafficRows = () => {
            const enabled = settings.get_boolean('traffic-visible');
            for (const row of trafficRows.slice(1))
                row.sensitive = enabled;
        };
        settings.connect('changed::traffic-visible', syncTrafficRows);
        syncTrafficRows();
        pBar.add(traffic);

        const history = new Adw.PreferencesGroup({
            title: 'Traffic history',
            description: 'Optional local CSV history, grouped by hour. Turning tracking off pauses recording and keeps existing data.',
        });
        const historyRows = [this._switch(settings, 'history-enabled', 'Record traffic history')];
        history.add(historyRows[0]);
        historyRows.push(this._spin(settings, 'history-retention-days', 'Keep history for (days)', 1, 365));
        history.add(historyRows[1]);
        const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];
        const timezoneIds = ['system', ...new Set(['UTC', ...zones])];
        const timezoneNames = timezoneIds.map(zone => zone === 'system' ? 'System timezone (automatic)' : zone);
        const timezoneRow = this._combo(settings, 'history-timezone', 'History timezone', timezoneIds, timezoneNames);
        history.add(timezoneRow);
        historyRows.push(timezoneRow);
        const syncHistoryRows = () => {
            const enabled = settings.get_boolean('history-enabled');
            for (const row of historyRows.slice(1))
                row.sensitive = enabled;
        };
        settings.connect('changed::history-enabled', syncHistoryRows);
        syncHistoryRows();
        pHistory.add(history);

        const historySummary = new Adw.PreferencesGroup({
            title: 'Traffic totals',
            description: 'Combined inbound and outbound traffic for the selected day, or all retained hours.',
        });
        const hourlyHistory = new Adw.PreferencesGroup({
            title: 'By hour',
            description: 'Traffic recorded during each local clock hour.',
        });
        const historyViewRows = [];
        this._populateHistory(historySummary, hourlyHistory, settings, historyViewRows);
        const refreshHistory = () => {
            for (const {group, row} of historyViewRows)
                group.remove(row);
            historyViewRows.length = 0;
            this._populateHistory(historySummary, hourlyHistory, settings, historyViewRows);
        };
        settings.connect('changed::history-enabled', refreshHistory);
        settings.connect('changed::history-retention-days', refreshHistory);
        settings.connect('changed::history-timezone', refreshHistory);
        pHistory.add(historySummary);
        pHistory.add(hourlyHistory);

        const network = new Adw.PreferencesGroup({
            title: 'Network monitoring',
            description: 'Gateway addresses are detected per interface. Internet reachability is checked separately and does not depend on a particular private IP range.',
        });
        network.add(this._interfaceRow(settings));
        const useGateway = new Adw.SwitchRow({
            title: 'Use each interface’s detected gateway',
            subtitle: 'The gateway is read from NetworkManager; its address can use any subnet.',
            active: settings.get_boolean('router-use-gateway'),
        });
        settings.bind('router-use-gateway', useGateway, 'active', Gio.SettingsBindFlags.DEFAULT);
        network.add(useGateway);
        const manualRouter = this._entry(settings, 'router-host', 'Manual router target',
            'Used only when automatic gateway selection is off. Leave blank to skip the router check.');
        manualRouter.visible = !useGateway.active;
        useGateway.connect('notify::active', () => { manualRouter.visible = !useGateway.active; });
        network.add(manualRouter);
        const routerPort = this._spin(settings, 'router-port', 'Router TCP port', 1, 65535);
        routerPort.set_tooltip_text('Checks whether this TCP port responds on the gateway. A closed port does not mean internet access is down.');
        network.add(routerPort);
        network.add(this._entry(settings, 'internet-host', 'Internet host', 'IP address or hostname reachable on the internet; checked separately from the router'));
        network.add(this._spin(settings, 'internet-port', 'Internet TCP port', 1, 65535));
        pNet.add(network);

        const behavior = new Adw.PreferencesGroup({title: 'Check frequency'});
        behavior.add(this._spin(settings, 'interval-seconds', 'Check interval (seconds)', 2, 3600));
        behavior.add(this._spin(settings, 'failure-threshold', 'Failures before outage alert', 1, 20));
        pNet.add(behavior);

        const alerts = new Adw.PreferencesGroup({
            title: 'Alerts',
            description: 'The notification and sound switches are master controls. Internet loss and recovery switches choose which of those events to report; the recovery switch applies to all return alerts.',
        });
        const notificationMaster = this._switch(settings, 'notifications', 'Show desktop notifications');
        const soundMaster = this._switch(settings, 'sound-alerts', 'Play a sound on connection changes');
        const recoveryMaster = this._switch(settings, 'alert-recovery', 'Alert when a connection returns');
        const startupNotice = this._switch(settings, 'notify-on-start', 'Notify when monitoring starts');
        const internetDownNotice = this._switch(settings, 'notify-internet-down', 'Notify when internet is disconnected');
        const internetUpNotice = this._switch(settings, 'notify-internet-up', 'Notify when internet is connected again');
        const internetDownSound = this._switch(settings, 'sound-internet-down', 'Play sound when internet is disconnected');
        const internetUpSound = this._switch(settings, 'sound-internet-up', 'Play sound when internet is connected again');
        const defaultSound = this._soundEntry(settings, 'sound-file', 'Default sound',
            'Sound file used for alerts without a custom sound', window);
        const internetDownSoundFile = this._soundEntry(settings, 'sound-file-down', 'Internet lost sound',
            'Optional sound file; blank uses the default alert sound', window);
        const internetUpSoundFile = this._soundEntry(settings, 'sound-file-up', 'Internet restored sound',
            'Optional sound file; blank uses the default alert sound', window);
        const soundDuration = this._spin(settings, 'sound-duration-seconds', 'Stop alert sound after (seconds)', 1, 60);
        for (const row of [notificationMaster, soundMaster, recoveryMaster, startupNotice,
            internetDownNotice, internetUpNotice, internetDownSound, internetUpSound,
            soundDuration, defaultSound, internetDownSoundFile, internetUpSoundFile])
            alerts.add(row);
        const syncAlertRows = () => {
            const sensitivity = getAlertControlSensitivity({
                notifications: settings.get_boolean('notifications'),
                soundAlerts: settings.get_boolean('sound-alerts'),
                recovery: settings.get_boolean('alert-recovery'),
                soundInternetDown: settings.get_boolean('sound-internet-down'),
                soundInternetUp: settings.get_boolean('sound-internet-up'),
            });
            recoveryMaster.sensitive = sensitivity.recoveryMaster;
            startupNotice.sensitive = sensitivity.startupNotice;
            internetDownNotice.sensitive = sensitivity.internetDownNotice;
            internetUpNotice.sensitive = sensitivity.internetUpNotice;
            internetDownSound.sensitive = sensitivity.internetDownSound;
            internetUpSound.sensitive = sensitivity.internetUpSound;
            soundDuration.sensitive = settings.get_boolean('sound-alerts');
            defaultSound.sensitive = sensitivity.defaultSound;
            internetDownSoundFile.sensitive = sensitivity.internetDownSoundFile;
            internetUpSoundFile.sensitive = sensitivity.internetUpSoundFile;
        };
        settings.connect('changed', (_settings, key) => {
            if (['notifications', 'sound-alerts', 'alert-recovery', 'sound-internet-down', 'sound-internet-up'].includes(key))
                syncAlertRows();
        });
        syncAlertRows();
        pAlert.add(alerts);

        const speedLook = new Adw.PreferencesGroup({title: 'Appearance', description: 'How results are drawn and which unit they use. Both follow the menu theme.'});
        speedLook.add(this._combo(settings, 'speed-style', 'Speed test style', ['google', 'gauge', 'compact'], ['Arc', 'Dial', 'Compact']));
        speedLook.add(this._combo(settings, 'speed-unit', 'Speed unit', ['auto', 'mbit', 'mbyte', 'gbit', 'gbyte', 'kbit', 'kbyte'],
            ['Automatic', 'Mb/s (megabits)', 'MB/s (megabytes)', 'Gb/s (gigabits)', 'GB/s (gigabytes)', 'Kb/s (kilobits)', 'KB/s (kilobytes)']));
        pSpeed.add(speedLook);

        const speed = new Adw.PreferencesGroup({title: 'Test servers',
            description: 'One test usually transfers about 230 MB per interface and can reach about 850 MB on very fast links, plus retries. Metered connections use about 60 MB.'});
        speed.add(this._entry(settings, 'speed-test-url', 'Download test URL', 'Direct URL to a downloadable test file. Public fallbacks are used if it is busy.'));
        speed.add(this._entry(settings, 'speed-test-upload-url', 'Upload test URL', 'Endpoint that accepts an HTTP POST body'));
        pSpeed.add(speed);

        const speedHistory = new Adw.PreferencesGroup({title: 'Speed test history',
            description: 'Results are saved locally in ~/.local/share/netpulse/speed-history.jsonl.'});
        const speedHistoryRows = [this._switch(settings, 'speed-history-enabled', 'Save speed test results')];
        speedHistory.add(speedHistoryRows[0]);
        const retention = this._spin(settings, 'speed-history-retention-days', 'Keep results for (days)', 1, 365);
        speedHistory.add(retention);
        const syncSpeedHistory = () => { retention.sensitive = settings.get_boolean('speed-history-enabled'); };
        settings.connect('changed::speed-history-enabled', syncSpeedHistory);
        syncSpeedHistory();
        pSpeed.add(speedHistory);
        const speedList = new Adw.PreferencesGroup({title: 'Recent tests'});
        const speedListRows = [];
        const refreshSpeedList = () => {
            for (const row of speedListRows.splice(0))
                speedList.remove(row);
            this._populateSpeedHistory(speedList, speedListRows, settings, refreshSpeedList);
        };
        refreshSpeedList();
        settings.connect('changed::speed-unit', refreshSpeedList);
        settings.connect('changed::speed-history-retention-days', refreshSpeedList);
        pSpeed.add(speedList);

        const about = new Adw.PreferencesGroup({title: 'NetPulse', description: this.metadata.description});
        // extensions.gnome.org sets the version; local installs have none.
        if (this.metadata.version)
            about.add(new Adw.ActionRow({title: 'Version', subtitle: String(this.metadata.version)}));
        about.add(new Adw.ActionRow({title: 'GNOME Shell extension', subtitle: 'Network status, latency, traffic, and download estimates.'}));
        const resetRow = new Adw.ActionRow({title: 'Reset all settings to defaults', subtitle: 'Restore every NetPulse preference to its original value.'});
        const resetButton = new Gtk.Button({label: 'Reset…', valign: Gtk.Align.CENTER});
        resetRow.add_suffix(resetButton);
        resetRow.activatable_widget = resetButton;
        resetButton.connect('clicked', () => {
            const dialog = new Adw.MessageDialog({transient_for: window,
                heading: 'Reset all settings?',
                body: 'This restores all NetPulse settings to their defaults.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_dialog, response) => {
                if (response === 'reset') {
                    for (const key of settings.list_keys())
                        settings.reset(key);
                }
                dialog.close();
            });
            dialog.present();
        });
        about.add(resetRow);
        pAbout.add(about);

        // The panel's history button asks for the History page directly.
        const startPage = settings.get_string('prefs-open-page') === 'history' ? 2 : 0;
        settings.set_string('prefs-open-page', '');
        splitPrefs(window, 'NetPulse', [pLook, pBar, pHistory, pSpeed, pNet, pAlert, pAbout], startPage);
    }

    _populateSpeedHistory(group, rows, settings, refresh) {
        const add = row => { group.add(row); rows.push(row); };
        const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'netpulse', 'speed-history.jsonl']));
        let entries = [];
        try {
            const [ok, bytes] = file.load_contents(null);
            if (ok)
                entries = parseSpeedHistory(new TextDecoder().decode(bytes), Date.now(),
                    settings.get_uint('speed-history-retention-days')).entries;
        } catch (_) { /* no file yet */ }
        const unit = settings.get_string('speed-unit');
        const clearRow = new Adw.ActionRow({title: 'Clear speed test history', subtitle: 'Permanently delete all saved results'});
        const clearButton = new Gtk.Button({label: 'Clear…', valign: Gtk.Align.CENTER, css_classes: ['destructive-action'],
            sensitive: entries.length > 0});
        clearButton.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({heading: 'Clear speed test history?',
                body: 'All saved speed test results will be deleted. This cannot be undone.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('clear', 'Clear history');
            dialog.set_response_appearance('clear', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, response) => {
                if (response !== 'clear')
                    return;
                try { file.delete(null); } catch (_) { /* already gone */ }
                refresh();
            });
            dialog.present(clearButton.get_root());
        });
        clearRow.add_suffix(clearButton);
        add(clearRow);
        const refreshRow = new Adw.ActionRow({title: 'Refresh', subtitle: 'Reload saved results'});
        const refreshButton = new Gtk.Button({icon_name: 'view-refresh-symbolic', valign: Gtk.Align.CENTER});
        refreshButton.connect('clicked', refresh);
        refreshRow.add_suffix(refreshButton);
        refreshRow.set_activatable_widget(refreshButton);
        add(refreshRow);
        if (!entries.length) {
            add(new Adw.ActionRow({title: 'No speed tests yet', subtitle: 'Run a test from the NetPulse menu; results appear here.'}));
            return;
        }
        for (const e of entries.slice().reverse().slice(0, 50)) {
            const when = new Date(e.time).toLocaleString([], {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'});
            const down = formatSpeed(e.down, unit === 'auto' ? 'mbit' : unit);
            const up = formatSpeed(e.up, unit === 'auto' ? 'mbit' : unit);
            const ping = Number.isFinite(e.latency) ? `${e.latency.toFixed(1)} ms` : '—';
            add(new Adw.ActionRow({title: `${e.iface} · ${when}`,
                subtitle: `↓ ${down.value} ${down.unit} · ↑ ${up.value} ${up.unit} · ping ${ping}`}));
        }
    }

    _populateHistory(summaryGroup, hourlyGroup, settings, rows) {
        const addRow = (group, row) => {
            group.add(row);
            rows.push({group, row});
        };
        const rebuild = () => {
            for (const {group, row} of rows.splice(0))
                group.remove(row);
            this._populateHistory(summaryGroup, hourlyGroup, settings, rows);
        };
        const timezone = settings.get_string('history-timezone');
        const selectedDay = this._historyDay ?? null;
        let dayKeys = new Set();
        const historyFile = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_data_dir(), 'netpulse', 'traffic-history.csv']));
        try {
            const [ok, bytes] = historyFile.load_contents(null);
            if (ok)
                dayKeys = trafficDayKeys(inspectTrafficHistory(new TextDecoder().decode(bytes), Date.now(),
                    settings.get_uint('history-retention-days'), timezone).buckets, timezone);
        } catch (_) { /* missing file: no days */ }

        // Day filter: a calendar popover where days with history are marked.
        const filterRow = new Adw.ActionRow({title: 'Show day',
            subtitle: dayKeys.size ? 'Days with recorded traffic are marked in the calendar' : 'No days recorded yet'});
        const calendar = new Gtk.Calendar({show_heading: true});
        const markMonth = () => {
            calendar.clear_marks();
            const dt = calendar.get_date();
            const prefix = `${dt.get_year()}-${String(dt.get_month()).padStart(2, '0')}-`;
            for (const key of dayKeys)
                if (key.startsWith(prefix))
                    calendar.mark_day(Number(key.slice(prefix.length)));
        };
        if (selectedDay) {
            const [y, m, d] = selectedDay.split('-').map(Number);
            calendar.select_day(GLib.DateTime.new_local(y, m, d, 0, 0, 0));
        }
        markMonth();
        const pickerLabel = new Gtk.Label({label: selectedDay ?? 'All retained days'});
        const popover = new Gtk.Popover({child: calendar});
        const pickerButton = new Gtk.MenuButton({popover, valign: Gtk.Align.CENTER, child: pickerLabel});
        const dayChanged = calendar.connect('day-selected', () => {
            const dt = calendar.get_date();
            const key = `${dt.get_year()}-${String(dt.get_month()).padStart(2, '0')}-${String(dt.get_day_of_month()).padStart(2, '0')}`;
            if (key === this._historyDay)
                return;
            this._historyDay = key;
            popover.popdown();
            rebuild();
        });
        calendar.connect('next-month', markMonth);
        calendar.connect('prev-month', markMonth);
        calendar.connect('next-year', markMonth);
        calendar.connect('prev-year', markMonth);
        void dayChanged;
        const allButton = new Gtk.Button({label: 'All days', valign: Gtk.Align.CENTER,
            sensitive: Boolean(selectedDay)});
        allButton.connect('clicked', () => { this._historyDay = null; rebuild(); });
        filterRow.add_suffix(allButton);
        filterRow.add_suffix(pickerButton);
        addRow(summaryGroup, filterRow);

        const clearRow = new Adw.ActionRow({title: 'Clear history', subtitle: 'Permanently delete all saved traffic totals'});
        const clearButton = new Gtk.Button({label: 'Clear…', valign: Gtk.Align.CENTER, css_classes: ['destructive-action'],
            sensitive: dayKeys.size > 0});
        clearButton.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({heading: 'Clear traffic history?',
                body: 'All saved hourly traffic totals will be deleted. This cannot be undone.'});
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('clear', 'Clear history');
            dialog.set_response_appearance('clear', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, response) => {
                if (response !== 'clear')
                    return;
                try { historyFile.delete(null); } catch (_) { /* already gone */ }
                this._historyDay = null;
                settings.set_int64('history-clear-token', Date.now());
                settings.set_uint('history-invalid-rows', 0);
                rebuild();
            });
            dialog.present(clearButton.get_root());
        });
        clearRow.add_suffix(clearButton);
        addRow(summaryGroup, clearRow);
        const refreshRow = new Adw.ActionRow({title: 'Refresh history', subtitle: 'Reload saved hourly totals'});
        const refreshButton = new Gtk.Button({icon_name: 'view-refresh-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Refresh history'});
        refreshRow.add_suffix(refreshButton);
        refreshRow.set_activatable_widget(refreshButton);
        addRow(summaryGroup, refreshRow);
        refreshButton.connect('clicked', () => {
            for (const {group, row} of rows)
                group.remove(row);
            rows.length = 0;
            settings.set_uint('history-invalid-rows', 0);
            this._populateHistory(summaryGroup, hourlyGroup, settings, rows);
        });
        const trackingEnabled = settings.get_boolean('history-enabled');
        if (!trackingEnabled)
            addRow(summaryGroup, new Adw.ActionRow({title: 'Tracking is off',
                subtitle: 'Saved totals remain available. New traffic is not being recorded.'}));
        const file = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_data_dir(), 'netpulse', 'traffic-history.csv',
        ]));
        try {
            if (!file.query_exists(null)) {
                addRow(summaryGroup, new Adw.ActionRow({title: trackingEnabled ? 'No traffic history yet' : 'No saved traffic history',
                    subtitle: trackingEnabled
                        ? 'Hourly totals will appear after the first traffic sample.'
                        : 'Turn on “Record traffic history” on this page to start collecting hourly totals.'}));
                addRow(hourlyGroup, new Adw.ActionRow({title: 'No hourly activity yet',
                    subtitle: 'Recorded hours will appear here.'}));
                return;
            }
            const [ok, contents] = file.load_contents(null);
            if (!ok)
                throw new Error('Could not read the traffic history file');
            const {buckets: allBuckets, invalidRows} = inspectTrafficHistory(new TextDecoder().decode(contents), Date.now(),
                settings.get_uint('history-retention-days'), settings.get_string('history-timezone'));
            if (invalidRows && settings.get_uint('history-invalid-rows') !== invalidRows)
                settings.set_uint('history-invalid-rows', invalidRows);
            const reportedInvalidRows = resolveHistoryWarningCount(
                invalidRows, settings.get_uint('history-invalid-rows'));
            if (!allBuckets.size) {
                addRow(summaryGroup, reportedInvalidRows
                    ? new Adw.ActionRow({title: 'History rows were skipped',
                        subtitle: 'No readable hourly totals were recovered. Refresh to dismiss this notice after checking the saved CSV.'})
                    : new Adw.ActionRow({title: 'No traffic history yet',
                        subtitle: 'Hourly totals will appear after the first traffic sample.'}));
                addRow(hourlyGroup, new Adw.ActionRow({title: 'No hourly activity yet',
                    subtitle: 'Recorded hours will appear here.'}));
                return;
            }
            if (reportedInvalidRows) {
                addRow(summaryGroup, new Adw.ActionRow({
                    title: invalidRows ? 'Some history rows could not be read' : 'Some history rows were skipped',
                    subtitle: `${reportedInvalidRows} ${reportedInvalidRows === 1 ? 'row was' : 'rows were'} skipped; valid hourly totals are shown below. Refresh to dismiss this notice.`,
                }));
            }
            const dayBuckets = filterTrafficByDay(allBuckets, selectedDay, timezone);
            const totals = summarizeTrafficHistory(dayBuckets);
            for (const [title, icon, bytes] of [
                ['Received', 'network-receive-symbolic', totals.rxBytes],
                ['Sent', 'network-transmit-symbolic', totals.txBytes],
            ]) {
                const row = new Adw.ActionRow({title, subtitle: selectedDay ? selectedDay : 'Across all retained hours'});
                row.add_prefix(new Gtk.Image({icon_name: icon, pixel_size: 18}));
                const value = new Gtk.Label({label: formatHistoryBytes(bytes), css_classes: ['title-3'],
                    valign: Gtk.Align.CENTER, selectable: true});
                row.add_suffix(value);
                addRow(summaryGroup, row);
            }
            const splitRow = new Adw.ActionRow({title: 'Received vs sent',
                subtitle: `${formatHistoryBytes(totals.rxBytes + totals.txBytes)} total`});
            splitRow.add_suffix(splitBar(220, totals.rxBytes, totals.txBytes));
            addRow(summaryGroup, splitRow);
            const buckets = [...dayBuckets.values()]
                .sort((a, b) => b.hourStart - a.hourStart).slice(0, selectedDay ? 24 : 48);
            const maxHour = buckets.reduce((max, b) => Math.max(max, b.rxBytes + b.txBytes), 1);
            for (const bucket of buckets) {
                const date = formatTrafficHourDate(bucket.hourStart, timezone);
                const hourRow = new Adw.ActionRow({
                    title: formatTrafficHourRange(bucket.hourStart, timezone),
                    subtitle: `${date} · ↓ ${formatHistoryBytes(bucket.rxBytes)} received · ↑ ${formatHistoryBytes(bucket.txBytes)} sent`,
                });
                hourRow.add_suffix(splitBar(110, bucket.rxBytes, bucket.txBytes, (bucket.rxBytes + bucket.txBytes) / maxHour));
                addRow(hourlyGroup, hourRow);
            }
        } catch (error) {
            addRow(summaryGroup, new Adw.ActionRow({title: 'Could not read traffic history', subtitle: error.message}));
        }
    }

    _interfaceRow(settings) {
        const model = new Gtk.StringList();
        let interfaceNames = ['all'];
        const row = new Adw.ComboRow({title: 'Interfaces to monitor', model});
        let updatingOptions = false;
        let client = null;
        let deviceSignalIds = [];
        try {
            client = NM.Client.new(null);
        } catch (e) {
            logError(e, 'NetPulse could not list interfaces in preferences');
        }

        const refreshOptions = () => {
            const names = ['all'];
            const labels = ['All active interfaces'];
            const addInterface = (id, label) => {
                if (!id || names.includes(id))
                    return;
                names.push(id);
                labels.push(label);
            };
            try {
                for (const device of client?.get_devices() ?? []) {
                    const iface = (device.get_ip_iface?.() || device.get_iface());
                    if (iface)
                        addInterface(iface, `${this._deviceKind(device)} · ${iface}`);
                }
            } catch (error) {
                logError(error, 'NetPulse could not refresh interfaces in preferences');
            }
            const current = settings.get_string('network-interface');
            if (!names.includes(current))
                addInterface(current, `Saved interface · ${current}`);
            interfaceNames = names;
            updatingOptions = true;
            model.splice(0, model.get_n_items(), labels);
            row.selected = Math.max(0, interfaceNames.indexOf(current));
            updatingOptions = false;
        };
        refreshOptions();
        row.connect('notify::selected', () => {
            if (updatingOptions)
                return;
            const iface = interfaceNames[row.selected];
            if (iface)
                settings.set_string('network-interface', iface);
        });
        const settingsSignalId = settings.connect('changed::network-interface', refreshOptions);
        if (client) {
            deviceSignalIds = [
                client.connect('device-added', refreshOptions),
                client.connect('device-removed', refreshOptions),
            ];
        }
        let cleanedUp = false;
        const cleanup = () => {
            if (cleanedUp || row.get_root())
                return;
            cleanedUp = true;
            for (const signalId of deviceSignalIds)
                client?.disconnect(signalId);
            if (settingsSignalId)
                settings.disconnect(settingsSignalId);
            if (rootSignalId)
                row.disconnect(rootSignalId);
        };
        const rootSignalId = row.connect('notify::root', cleanup);
        return row;
    }

    _deviceKind(device) {
        switch (device.get_device_type()) {
        case NM.DeviceType.WIFI: return 'Wi-Fi';
        case NM.DeviceType.ETHERNET: return /^(usb|rndis|enx)/i.test((device.get_ip_iface?.() || device.get_iface())) ? 'USB tether' : 'Wired';
        case NM.DeviceType.BT: return 'Bluetooth network';
        case NM.DeviceType.MODEM: return 'Mobile broadband';
        default: return 'Network';
        }
    }

    _combo(settings, key, title, ids, names) {
        const model = new Gtk.StringList();
        for (const name of names)
            model.append(name);
        const row = new Adw.ComboRow({title, model});
        const syncSelection = () => {
            const selected = ids.indexOf(settings.get_string(key));
            if (selected >= 0 && row.selected !== selected)
                row.selected = selected;
        };
        syncSelection();
        row.connect('notify::selected', () => {
            const id = ids[row.selected];
            if (id)
                settings.set_string(key, id);
        });
        settings.connect(`changed::${key}`, syncSelection);
        return row;
    }

    _fontFamilyRow(settings, key, title) {
        const fontMap = PangoCairo.FontMap.get_default();
        const families = fontMap.list_families().map(family => family.get_name())
            .filter(Boolean).sort((a, b) => a.localeCompare(b));
        const ids = ['system', ...new Set(families)];
        const names = ['System default', ...ids.slice(1)];
        const selected = settings.get_string(key);
        if (selected !== 'system' && !ids.includes(selected)) {
            ids.push(selected);
            names.push(`${selected} (not installed)`);
        }
        return this._combo(settings, key, title, ids, names);
    }

    _entry(settings, key, title, subtitle) {
        const row = new Adw.EntryRow({title, text: settings.get_string(key), show_apply_button: true});
        row.set_tooltip_text(subtitle);
        row.connect('apply', () => settings.set_string(key, row.get_text()));
        settings.connect(`changed::${key}`, () => {
            if (row.get_text() !== settings.get_string(key))
                row.set_text(settings.get_string(key));
        });
        return row;
    }

    _soundEntry(settings, key, title, subtitle, parent) {
        const row = new Adw.EntryRow({title, text: settings.get_string(key)});
        row.set_tooltip_text(subtitle);
        settings.bind(key, row, 'text', Gio.SettingsBindFlags.DEFAULT);

        const choose = new Gtk.Button({label: 'Choose…', valign: Gtk.Align.CENTER,
            tooltip_text: `Choose ${title.toLowerCase()} file`});
        row.add_suffix(choose);
        choose.connect('clicked', () => {
            try {
                const dialog = Gtk.FileChooserNative.new(`Choose ${title.toLowerCase()}`,
                    parent, Gtk.FileChooserAction.OPEN, 'Select', 'Cancel');
                const audioFilter = Gtk.FileFilter.new();
                audioFilter.set_name('Audio files');
                for (const pattern of ['*.oga', '*.ogg', '*.wav', '*.mp3', '*.flac'])
                    audioFilter.add_pattern(pattern);
                dialog.add_filter(audioFilter);
                dialog.connect('response', (nativeDialog, response) => {
                    try {
                        if (response === Gtk.ResponseType.ACCEPT) {
                            const file = nativeDialog.get_file();
                            const path = file?.get_path();
                            if (path) {
                                row.text = path;
                                settings.set_string(key, path);
                            }
                        }
                    } catch (error) {
                        logError(error, `NetPulse could not set ${title.toLowerCase()}`);
                    } finally {
                        nativeDialog.destroy();
                    }
                });
                dialog.show();
            } catch (error) {
                logError(error, `NetPulse could not open ${title.toLowerCase()} chooser`);
            }
        });
        return row;
    }

    _spin(settings, key, title, min, max) {
        const row = new Adw.SpinRow({title, adjustment: new Gtk.Adjustment({
            lower: min, upper: max, step_increment: 1, page_increment: 5,
            value: settings.get_uint(key),
        })});
        row.connect('notify::value', () => settings.set_uint(key, row.value));
        settings.connect(`changed::${key}`, () => {
            const value = settings.get_uint(key);
            if (row.value !== value)
                row.value = value;
        });
        return row;
    }

    _switch(settings, key, title) {
        const row = new Adw.SwitchRow({title, active: settings.get_boolean(key)});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
