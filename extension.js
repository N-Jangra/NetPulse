// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {bestInternetLatency, classifyInternetState, describeInternetState, deviceIfaceName, formatConnectivityAlert, formatInternetAlert, formatOfflineDuration, getAlertPolicy, internetAlertTransition, internetDotState, isActiveInterfaceDevice, isUsableInterfaceAddress, offlineDurationState, selectSpeedTestSource, updateEndpointState, updateOfflineSince} from './monitoring.js';
import {formatSpeed, resolveSpeedUnit, SPEED_UNITS, formatTrafficHourRange, calculateTrafficRates, describeTrafficRates, formatHistoryBytes, formatSpeedTestError, formatTrafficRates, inspectTrafficHistory, parseProcDefaultRouteInterfaces, parseProcNetDev, pruneTrafficHistory, serializeTrafficHistory, shouldSampleTraffic, speedTestHttpError, filterTrafficByDay, summarizeTrafficHistory, trafficDayKey, trafficInterfacesForResults, trafficSampleInterval, updateTrafficHistory} from './traffic.js';
import {playFirstAvailableSound} from './sounds.js';
import {appendSpeedHistory, parseSpeedHistory, serializeSpeedHistory} from './speedhistory.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const TCP_TIMEOUT_MS = 2500;

// A TCP source-address bind does not choose the egress interface: with two
// default routes (e.g. Ethernet + phone hotspot) the packet leaves via the
// best route with the wrong source IP and is dropped. ping -I uses
// SO_BINDTODEVICE, which really forces the interface.
function pingOnInterface(host, ifaceName, cancellables = null) {
    return new Promise(resolve => {
        try {
            const cancellable = new Gio.Cancellable();
            cancellables?.add(cancellable);
            const proc = Gio.Subprocess.new(
                ['ping', '-n', '-c', '1', '-W', '2', '-I', ifaceName, host],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, cancellable, (p, res) => {
                cancellables?.delete(cancellable);
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    const match = p.get_successful() ? /time[=<]([\d.]+)/.exec(out ?? '') : null;
                    resolve(match ? {ok: true, latency: parseFloat(match[1])} : {ok: false, latency: null});
                } catch (_) {
                    resolve({ok: false, latency: null});
                }
            });
        } catch (_) {
            resolve({ok: false, latency: null});
        }
    });
}

function probe(host, port, sourceAddress = null, cancellables = null, refusedIsUp = false) {
    return new Promise(resolve => {
        const socket = new Gio.SocketClient();
        const cancellable = new Gio.Cancellable();
        cancellables?.add(cancellable);
        socket.set_timeout(Math.ceil(TCP_TIMEOUT_MS / 1000));
        const started = GLib.get_monotonic_time();
        let settled = false;
        let timeoutId = 0;
        const finish = result => {
            if (settled)
                return;
            settled = true;
            cancellables?.delete(cancellable);
            if (timeoutId) {
                GLib.source_remove(timeoutId);
                timeoutId = 0;
            }
            if (!result.ok)
                cancellable.cancel();
            try { result.connection?.close(null); } catch (_) { /* already closed */ }
            resolve({ok: result.ok, latency: result.latency ?? null});
        };

        try {
            if (sourceAddress) {
                const address = Gio.InetAddress.new_from_string(sourceAddress);
                if (!address) {
                    finish({ok: false});
                    return;
                }
                socket.set_local_address(new Gio.InetSocketAddress({address, port: 0}));
            }

            socket.connect_to_host_async(host, port, cancellable, (client, result) => {
                if (settled)
                    return;
                try {
                    const connection = client.connect_finish(result);
                    finish({ok: true, latency: (GLib.get_monotonic_time() - started) / 1000, connection});
                } catch (error) {
                    if (refusedIsUp && error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CONNECTION_REFUSED))
                        finish({ok: true, latency: (GLib.get_monotonic_time() - started) / 1000});
                    else
                        finish({ok: false});
                }
            });
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TCP_TIMEOUT_MS + 250, () => {
                timeoutId = 0;
                finish({ok: false});
                return GLib.SOURCE_REMOVE;
            });
        } catch (_) {
            finish({ok: false});
        }
    });
}

function panelChildForActor(box, actor) {
    let child = actor;
    while (child && child.get_parent?.() !== box)
        child = child.get_parent?.() ?? null;
    return child;
}

// Reads without blocking the Shell. Rejects with the GLib error, e.g. NOT_FOUND.
function readFileAsync(file) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(null, (source, result) => {
            try {
                const [, bytes] = source.load_contents_finish(result);
                resolve(bytes);
            } catch (error) { reject(error); }
        });
    });
}

async function readProcText(path) {
    return new TextDecoder().decode(await readFileAsync(Gio.File.new_for_path(path)));
}

export default class NetPulseExtension extends Extension {
    enable() {
        this._lifecycleGeneration = (this._lifecycleGeneration ?? 0) + 1;
        this._settings = this.getSettings();
        const legacyPosition = this._settings.get_string('indicator-position');
        const migratedPosition = {left: 'before-activities', center: 'after-activities', right: 'before-calendar'}[legacyPosition];
        if (migratedPosition)
            this._settings.set_string('indicator-position', migratedPosition);
        this._expandedInterface = null;
        this._historyOpen = false;
        this._historyFilter = 'today';
        this._historyConfirm = false;
        this._dial = {mbps: null, phase: 'download', status: 'Test complete'};
        this._initialExpansionSet = false;
        this._destroyed = false;
        this._monitoringRevision = 0;
        this._running = false;
        this._checkAgain = false;
        this._checkSource = 0;
        this._timer = 0;
        this._speedResult = null;
        this._lastCheckError = null;
        this._loggedCheckError = null;
        this._speedPause = null;
        this._cancellables = new Set();
        this._probeCancellables = new Set();
        this._networkResults = new Map();
        this._endpointStates = new Map();
        this._offlineSince = this._settings.get_int64('offline-since') || null;
        this._internetOutageActive = this._offlineSince !== null;
        this._trafficRates = {rxBytesPerSecond: 0, txBytesPerSecond: 0};
        this._lastTrafficCounters = null;
        this._lastTrafficSampleAt = 0;
        this._trafficTimer = 0;
        this._offlineClockTimer = 0;
        this._speedProgressTimer = 0;
        this._soundStopTimer = 0;
        this._soundCancellable = null;
        this._trafficReadErrorLogged = false;
        this._historyFile = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'netpulse', 'traffic-history.csv']));
        this._historyBuckets = new Map();
        this._historyErrorLogged = false;
        this._historyLoadFailed = false;
        this._unsavedBuckets = new Map();
        this._lastHistoryRetryAt = 0;
        this._historyWarned = false;
        this._lastHistoryWriteAt = 0;
        this._nmClient = null;
        this._NM = null;
        this._deviceSignals = new Map();
        this._lastSelection = this._settings.get_string('network-interface');
        this._speedProcs = null;
        this._systemSettings = null;
        try {
            this._systemSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            this._systemSchemeChanged = this._systemSettings.connect('changed::color-scheme', () => {
                if (this._settings?.get_string('color-scheme') === 'system')
                    this._applySkin();
            });
        } catch (_e) {
            // Follow-dark remains the safe fallback if the desktop schema is unavailable.
        }

        this._createIndicator();
        this._updateLabel();
        this._check();
        this._restartTimer();
        this._settingsChanged = this._settings.connect('changed', (_settings, key) => {
            this._onSettingsChanged(key);
        });
        this._initializeNetworkManager();
        this._loadTrafficHistory();
        this._configureTrafficMonitor();

        if (this._settings.get_boolean('notify-on-start') && this._settings.get_boolean('notifications'))
            Main.notify('NetPulse', 'Network monitoring started');
    }

    async _initializeNetworkManager() {
        const generation = this._lifecycleGeneration;
        try {
            const {default: NM} = await import('gi://NM');
            const client = await new Promise((resolve, reject) => {
                NM.Client.new_async(null, (_source, result) => {
                    try {
                        resolve(NM.Client.new_finish(result));
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            if (this._destroyed || generation !== this._lifecycleGeneration)
                return;

            this._NM = NM;
            this._nmClient = client;
            for (const device of client.get_devices())
                this._watchDevice(device);
            this._nmSignals = [
                client.connect('device-added', (_client, device) => {
                    this._watchDevice(device);
                    this._scheduleCheck();
                }),
                client.connect('device-removed', (_client, device) => {
                    this._unwatchDevice(device);
                    this._scheduleCheck();
                }),
            ];
            this._scheduleCheck();
        } catch (e) {
            if (!this._destroyed && generation === this._lifecycleGeneration)
                logError(e, 'NetPulse could not connect to NetworkManager; using the default route');
        }
    }

    _watchDevice(device) {
        if (this._deviceSignals.has(device))
            return;
        const ids = ['state', 'ip4-config', 'ip6-config'].map(property =>
            device.connect(`notify::${property}`, () => this._scheduleCheck()));
        this._deviceSignals.set(device, ids);
    }

    _unwatchDevice(device) {
        const id = this._deviceSignals.get(device);
        if (id) {
            for (const signalId of id)
                device.disconnect(signalId);
            this._deviceSignals.delete(device);
        }
    }

    _scheduleCheck() {
        if (this._destroyed)
            return;
        this._monitoringRevision++;
        for (const cancellable of this._probeCancellables)
            cancellable.cancel();
        if (this._checkSource)
            return;
        this._checkSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._checkSource = 0;
            this._check();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopSpins() {
        for (const actor of [this._topRefreshIcon, this._speedCapIcon, this._measureFill]) {
            if (actor?._netpulseSpinSource)
                GLib.source_remove(actor._netpulseSpinSource);
            if (actor) {
                actor._netpulseSpinSource = 0;
                actor._netpulseSpinning = false;
                actor.remove_all_transitions?.();
            }
        }
    }

    _createIndicator() {
        if (this._indicator) {
            this._stopSpins();
            this._indicator.destroy();
        }

        this._indicator = new PanelMenu.Button(0.0, 'NetPulse', false);
        this._indicatorContent = new St.BoxLayout({
            style_class: 'netpulse-indicator',
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._indicatorDot = new St.Widget({style_class: 'netpulse-indicator-dot unknown', y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._indicatorText = new St.Label({text: '', style_class: 'netpulse-indicator-text', y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._indicatorText.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._indicatorLatency = new St.Label({text: '', style_class: 'netpulse-indicator-latency netpulse-mono', y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._trafficLabel = new St.Label({text: '', style_class: 'netpulse-traffic-indicator netpulse-mono', y_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._trafficLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._indicatorContent.add_child(this._indicatorDot);
        this._indicatorContent.add_child(this._indicatorText);
        this._indicatorContent.add_child(this._indicatorLatency);
        this._indicatorContent.add_child(this._trafficLabel);
        this._indicator.add_child(this._indicatorContent);
        this._buildMenu();
        this._placeIndicator(this._settings.get_string('indicator-position'));
        this._applySkin();
        this._updateLabel();
    }

    _placeIndicator(placement) {
        const statusArea = Main.panel.statusArea;
        let boxName = 'left';
        let anchor = statusArea.activities;
        let after = false;
        if (placement === 'before-activities' || placement === 'left') {
            boxName = 'left';
        } else if (placement === 'after-activities' || placement === 'center') {
            boxName = 'left';
            after = true;
        } else if (placement === 'before-calendar' || placement === 'right') {
            boxName = 'center';
            anchor = statusArea.dateMenu;
        } else if (placement === 'after-calendar') {
            boxName = 'center';
            anchor = statusArea.dateMenu;
            after = true;
        } else if (placement === 'before-quick-settings') {
            boxName = 'right';
            anchor = statusArea.quickSettings;
        }
        const box = boxName === 'left' ? Main.panel._leftBox :
            boxName === 'center' ? Main.panel._centerBox : Main.panel._rightBox;
        const children = box?.get_children?.() ?? [];
        const anchorChild = anchor ? panelChildForActor(box, anchor) : null;
        let position = anchorChild ? children.indexOf(anchorChild) : -1;
        if (position < 0)
            position = boxName === 'right' ? children.length : 0;
        else if (after)
            position++;
        Main.panel.addToStatusArea(this.uuid, this._indicator, position, boxName);
    }

    _buildMenu() {
        const menu = this._indicator.menu;
        menu.actor.add_style_class_name('netpulse-menu');
        const plain = (cls) => {
            const it = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: cls});
            it.remove_style_class_name('popup-inactive-menu-item');
            return it;
        };

        // Keep only the menu actions here; connectivity and per-link latency
        // are already shown in the top bar and interface rows.
        this._topItem = plain('netpulse-top-row');
        this._topRefreshIcon = new St.Icon({icon_name: 'view-refresh-symbolic', style_class: 'netpulse-refresh-icon', icon_size: 15, y_align: Clutter.ActorAlign.CENTER});
        const refresh = new St.Button({style_class: 'netpulse-refresh-button', can_focus: true, accessible_name: 'Check connectivity now', child: this._topRefreshIcon});
        refresh.connect('clicked', () => this._check());
        const summary = new St.BoxLayout({style_class: 'netpulse-summary-copy', x_expand: true, x_align: Clutter.ActorAlign.CENTER});
        this._summary = summary;
        this._summaryTitle = new St.Label({text: 'Checking connection', style_class: 'netpulse-summary-title', x_expand: true});
        this._summaryTime = new St.Label({text: 'not checked yet', style_class: 'netpulse-summary-time'});
        summary.add_child(this._summaryTitle);
        summary.add_child(this._summaryTime);
        // Shown only while offline or after a failed check. It must stay parented:
        // an orphaned box is garbage collected and takes both labels with it.
        summary.visible = false;
        const headerRow = new St.BoxLayout({style_class: 'netpulse-header-row', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._trafficPill = new St.Button({style_class: 'netpulse-traffic-pill', y_align: Clutter.ActorAlign.CENTER, visible: false, can_focus: true,
            accessible_name: "Today's traffic, tap for history"});
        const pillBox = new St.BoxLayout({style_class: 'netpulse-traffic-pill-box', y_align: Clutter.ActorAlign.CENTER});
        this._trafficPill.set_child(pillBox);
        this._trafficPill.connect('clicked', () => this._toggleHistoryView());
        this._pillRx = new St.Label({text: '—', style_class: 'netpulse-mono netpulse-pill-value', y_align: Clutter.ActorAlign.CENTER});
        this._pillTx = new St.Label({text: '—', style_class: 'netpulse-mono netpulse-pill-value', y_align: Clutter.ActorAlign.CENTER});
        this._trafficPillRxIcon = new St.Icon({icon_size: 13, y_align: Clutter.ActorAlign.CENTER});
        this._trafficPillTxIcon = new St.Icon({icon_size: 13, y_align: Clutter.ActorAlign.CENTER});
        pillBox.add_child(this._trafficPillRxIcon);
        pillBox.add_child(this._pillRx);
        pillBox.add_child(new St.Widget({style_class: 'netpulse-pill-sep', width: 1, height: 14, y_align: Clutter.ActorAlign.CENTER}));
        pillBox.add_child(this._trafficPillTxIcon);
        pillBox.add_child(this._pillTx);
        headerRow.add_child(this._trafficPill);
        const actionBox = new St.BoxLayout({style_class: 'netpulse-header-actions', x_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
        actionBox.add_child(refresh);
        const settingsButton = new St.Button({style_class: 'netpulse-header-action', can_focus: true,
            accessible_name: 'Open NetPulse settings', child: new St.Icon({icon_name: 'emblem-system-symbolic', icon_size: 15})});
        settingsButton.connect('clicked', () => { this._indicator.menu.close(); this.openPreferences(); });
        actionBox.add_child(settingsButton);
        headerRow.add_child(actionBox);
        const header = new St.BoxLayout({vertical: true, style_class: 'netpulse-header-row', x_expand: true});
        header.add_child(headerRow);
        header.add_child(summary);
        this._topItem.add_child(header);
        menu.addMenuItem(this._topItem);
        this._statusSection = new PopupMenu.PopupMenuSection();
        this._statusSection.actor.add_style_class_name('netpulse-list');
        menu.addMenuItem(this._statusSection);

        this._historySection = new PopupMenu.PopupMenuSection();
        this._historySection.actor.add_style_class_name('netpulse-history');
        menu.addMenuItem(this._historySection);

        // Download estimate card with a determinate progress fill while measuring.
        this._speedCard = plain('netpulse-speed-card');
        this._speedCard.clip_to_allocation = true;
        // PopupBaseMenuItem normally sizes itself from its child. Keep the
        // split pill's menu allocation fixed while the progress actor is shown.
        this._speedCard.set_height(52);
        this._speedCard.set_width(334);
        const speedCol = new St.Widget({style_class: 'netpulse-speed-layer', x_expand: true, y_expand: false,
            layout_manager: new Clutter.BinLayout()});
        speedCol.set_height(52);
        const speedRow = new St.BoxLayout({style_class: 'netpulse-speed-row', x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.CENTER});
        speedRow.set_height(52);
        this._speedIcon = new St.Icon({icon_name: 'folder-download-symbolic', style_class: 'netpulse-speed-icon', icon_size: 16, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        const speedIconSlot = new St.Widget({style_class: 'netpulse-speed-icon-slot', layout_manager: new Clutter.BinLayout(), x_expand: false, y_expand: false,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        speedIconSlot.add_child(this._speedIcon);
        this._speedTitle = new St.Label({text: 'Speed test', style_class: 'netpulse-speed-title', y_align: Clutter.ActorAlign.CENTER, x_expand: true, x_align: Clutter.ActorAlign.START});
        this._speedTitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._speedItem = {label: new St.Label({text: 'Not measured', style_class: 'netpulse-speed-status netpulse-mono', y_align: Clutter.ActorAlign.CENTER, x_expand: true, x_align: Clutter.ActorAlign.START})};
        this._speedItem.label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        this._speedAction = new St.Button({style_class: 'netpulse-speed-action', x_expand: true, y_expand: false, can_focus: true,
            accessible_name: 'Run download speed estimate'});
        const speedCopy = new St.BoxLayout({vertical: true, style_class: 'netpulse-speed-copy', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        speedCopy.add_child(this._speedTitle);
        speedCopy.add_child(this._speedItem.label);
        const speedActionBox = new St.BoxLayout({style_class: 'netpulse-speed-action-content', x_expand: true, y_expand: false, y_align: Clutter.ActorAlign.CENTER});
        speedActionBox.add_child(speedIconSlot);
        speedActionBox.add_child(speedCopy);
        this._speedAction.set_child(speedActionBox);
        this._speedAction.connect('clicked', () => this._askSpeedTarget());
        this._speedCapIcon = new St.Icon({icon_name: 'network-transmit-receive-symbolic', style_class: 'netpulse-speed-cap-icon', icon_size: 15});
        this._speedCap = new St.Button({style_class: 'netpulse-speed-cap', x_expand: false, y_expand: false, can_focus: true, accessible_name: 'Run download speed estimate', child: this._speedCapIcon});
        this._speedCap.connect('clicked', () => this._askSpeedTarget());
        // Keep the animated fill out of the natural-size calculation. GNOME Shell
        // otherwise lets its preferred height affect the menu row while testing.
        this._measureFill = new St.Widget({style_class: 'netpulse-speed-progress', visible: false,
            reactive: false, x_expand: false, y_expand: false, x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.START});
        this._measureFill.opacity = 0;
        const progressLayer = new St.Widget({style_class: 'netpulse-speed-progress-layer', x_expand: true,
            y_expand: false, reactive: false, layout_manager: new Clutter.BinLayout()});
        progressLayer.set_height(52);
        progressLayer.add_child(this._measureFill);
        speedCol.add_child(progressLayer);
        speedRow.add_child(this._speedAction);
        speedRow.add_child(this._speedCap);
        speedCol.add_child(speedRow);
        speedCol.set_child_below_sibling(progressLayer, speedRow);
        this._speedCard.add_child(speedCol);
        menu.addMenuItem(this._speedCard);
        this._speedPicker = new PopupMenu.PopupMenuSection();
        this._speedPicker.actor.visible = false;
        menu.addMenuItem(this._speedPicker);
        this._speedChoices = new PopupMenu.PopupMenuSection();
        this._speedChoices.actor.add_style_class_name('netpulse-speed-choices');
        menu.addMenuItem(this._speedChoices);
        this._speedPanelKey = '';
        this._historyLive = null;
        this._pillIconsLight = null;
        this._menuOpen = false;
    }

    _makeDetailRow(label, value, mono = false, valueState = '') {
        const row = new St.BoxLayout({style_class: 'netpulse-detail-row', x_expand: true});
        row.add_child(new St.Label({text: label, style_class: 'netpulse-detail-label'}));
        const spacer = new St.Widget({x_expand: true});
        row.add_child(spacer);
        row.add_child(new St.Label({text: value, style_class: `netpulse-detail-value${mono ? ' netpulse-mono' : ''}${valueState ? ` netpulse-detail-${valueState}` : ''}`}));
        return row;
    }

    _toggleDetails(result) {
        this._initialExpansionSet = true;
        this._expandedInterface = this._expandedInterface === result.id ? null : result.id;
        this._render();
    }

    _openDetails(result) {
        const ifaceItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false,
            style_class: `netpulse-iface${this._expandedInterface === result.id ? ' expanded' : ''}`});
        ifaceItem.remove_style_class_name('popup-inactive-menu-item');
        if ('orientation' in ifaceItem)
            ifaceItem.orientation = Clutter.Orientation.VERTICAL;
        else
            ifaceItem.vertical = true;
        const row = new St.Button({style_class: 'netpulse-iface-toggle', can_focus: true, x_expand: true,
            accessible_name: `${result.kind}, ${this._linkStateLabel(result)}`});
        row.connect('clicked', () => this._toggleDetails(result));
        const icon = new St.Icon({icon_name: result.icon, style_class: 'netpulse-iface-icon', icon_size: 15, y_align: Clutter.ActorAlign.CENTER});
        const state = result.internet;
        const down = this._linkStateClass(result) === 'down';
        const copy = new St.BoxLayout({vertical: true, style_class: 'netpulse-iface-copy', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const primaryAddress = result.addresses?.[0]?.address ?? null;
        const titleRow = new St.BoxLayout({style_class: 'netpulse-iface-title-row', y_align: Clutter.ActorAlign.CENTER});
        const title = new St.Label({text: result.kind, style_class: `netpulse-iface-title${down ? ' offline' : ''}`});
        titleRow.add_child(title);
        const results = [...this._networkResults.values()];
        const best = results.filter(item => item.internet?.online === true && item.internet.latency !== null)
            .sort((a, b) => a.internet.latency - b.internet.latency)[0];
        if (state?.online === true && best?.id === result.id)
            titleRow.add_child(new St.Label({text: 'Best', style_class: 'netpulse-best-tag'}));
        const subtitle = new St.Label({text: result.iface ? `${result.iface}${primaryAddress ? ` · ${primaryAddress}` : ''}` : result.label,
            style_class: 'netpulse-iface-subtitle', x_expand: true});
        subtitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        if (primaryAddress)
            subtitle.accessible_name = `${result.iface} · ${primaryAddress}`;
        copy.add_child(titleRow);
        copy.add_child(subtitle);
        const latency = state?.online === true && state.latency !== null
            ? `${Math.round(state.latency)} ms`
            : down ? 'No net' : 'Checking';
        const latencyClass = state?.online === true
            ? (state.latency < 40 ? 'good' : state.latency <= 100 ? 'warn' : 'bad')
            : down ? 'bad' : 'warn';
        row.accessible_name = `${result.kind}, ${this._linkStateLabel(result)}, ${latency}${primaryAddress ? `, IP ${primaryAddress}` : ''}`;
        const right = new St.BoxLayout({style_class: 'netpulse-iface-right', y_align: Clutter.ActorAlign.CENTER});
        right.add_child(new St.Label({text: latency, style_class: `netpulse-iface-latency netpulse-mono netpulse-ms-${latencyClass}`}));
        right.add_child(new St.Icon({icon_name: 'pan-end-symbolic', style_class: 'netpulse-iface-chevron', icon_size: 13}));
        const badge = new St.Widget({style_class: `netpulse-iface-badge${down ? ' offline' : (best?.id === result.id ? ' best' : '')}`,
            layout_manager: new Clutter.BinLayout(), width: 32, height: 32, y_align: Clutter.ActorAlign.CENTER});
        badge.add_child(icon);
        const contents = new St.BoxLayout({style_class: 'netpulse-iface-row-content', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        contents.add_child(badge);
        contents.add_child(copy);
        contents.add_child(right);
        row.set_child(contents);
        ifaceItem.add_child(row);
        const anyOpen = this._expandedInterface && this._networkResults.has(this._expandedInterface);
        if (anyOpen && this._expandedInterface !== result.id) {
            row.opacity = 158;
            row.connect('notify::hover', () => { row.opacity = row.hover ? 235 : 158; });
        }

        if (this._expandedInterface === result.id) {
            const drawer = new St.BoxLayout({vertical: true, style_class: 'netpulse-drawer', x_expand: true});
            const router = result.router?.online === true && result.router.latency !== null
                ? `${Math.round(result.router.latency)} ms`
                : result.router?.online === false ? 'No reply' : '—';
            const internet = result.internet?.online && result.internet.latency !== null ? `${Math.round(result.internet.latency)} ms` : '—';
            const connection = result.unavailable || result.internet?.online === false ? 'Disconnected' :
                result.internet?.online === true ? 'Connected' : 'Checking';
            const head = new St.BoxLayout({style_class: 'netpulse-drawer-head', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const headBadge = new St.Widget({style_class: `netpulse-drawer-badge${down ? ' offline' : ''}`,
                layout_manager: new Clutter.BinLayout(), width: 36, height: 36, y_align: Clutter.ActorAlign.CENTER});
            headBadge.add_child(new St.Icon({icon_name: result.icon, style_class: 'netpulse-iface-icon', icon_size: 15,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            head.add_child(headBadge);
            head.add_child(new St.Label({text: result.kind, style_class: 'netpulse-drawer-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            head.add_child(new St.Label({text: connection, y_align: Clutter.ActorAlign.CENTER,
                style_class: `netpulse-drawer-status${connection === 'Disconnected' ? ' netpulse-detail-bad' : connection === 'Connected' ? ' netpulse-detail-good' : ''}`}));
            drawer.add_child(head);
            const list = new St.BoxLayout({vertical: true, style_class: 'netpulse-detail-grid', x_expand: true});
            const rows = [
                ['Interface', result.iface || 'Default route', ''],
                ['Router', router, ''],
                ['Internet', internet, result.internet?.online === true ? latencyClass === 'good' ? 'good' : latencyClass === 'bad' ? 'bad' : 'warn' : ''],
                ['IPv4', primaryAddress ?? '—', ''],
            ];
            rows.forEach(([label, value, st], i) => {
                const dr = this._makeDetailRow(label, value, true, st);
                dr.add_style_class_name('netpulse-detail-line');
                if (i === 0)
                    dr.add_style_class_name('first');
                list.add_child(dr);
            });
            drawer.add_child(list);
            ifaceItem.add_child(drawer);
        }
        return ifaceItem;
    }

    _updateDock() {
        this._updateDockUnsafe();
    }

    _updateDockUnsafe() {
        this._updateHeaderStatus();
        if (!this._speedCard)
            return;
        // Reassert the compact row size before the progress child is made
        // visible; otherwise PopupMenu can include its preferred size during
        // allocation and make the card taller only while a test is running.
        this._speedCard.set_height(52);
        const measuring = this._speedResult?.status === 'testing';
        this._speedCard.remove_style_class_name('measuring');
        if (measuring)
            this._speedCard.add_style_class_name('measuring');
        this._spinIcon(this._speedCapIcon, measuring);
        if (measuring) {
            this._measureFill.visible = true;
            this._measureFill.opacity = 255;
            if (!this._measureFill._netpulseActive) {
                this._measureFill._netpulseActive = true;
                this._measureFill.remove_all_transitions();
                this._measureFill.set_size(0, 52);
            }
            this._speedItem.label.text = this._speedSubtitle();
            const width = this._speedCard.width || 334;
            const progress = Math.min(1, Math.max(0, Number(this._speedResult.progress) || 0));
            const fullWidth = Math.max(1, Math.round(width - (this._speedCap.width || 50)));
            const filled = Math.round(fullWidth * progress);
            this._measureFill.remove_all_transitions();
            this._measureFill.set_size(fullWidth, 52);
            this._measureFill.set_position(0, 0);
            this._measureFill.set_clip(0, 0, filled, 52);
        } else {
            this._measureFill._netpulseActive = false;
            this._measureFill.visible = false;
            this._measureFill.opacity = 0;
            this._measureFill.remove_all_transitions();
            this._measureFill.set_size(0, 52);
        }
    }

    // Drives the progress fill and the live dial while a test runs (every 190 ms).
    // Live speed comes from the interface's own byte counters, so it is real.
    _scheduleSpeedProgress() {
        if (this._speedProgressTimer || this._speedProgressBusy || this._destroyed || this._speedResult?.status !== 'testing')
            return;
        this._speedProgressTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 190, () => {
            this._speedProgressTimer = 0;
            this._updateSpeedProgress();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _updateSpeedProgress() {
        if (this._destroyed || this._speedResult?.status !== 'testing')
            return;
        const generation = this._lifecycleGeneration;
        const now = GLib.get_monotonic_time() / 1e6;
        const phase = this._speedPhase ?? {name: 'Latency', index: 0, count: 1, iface: '', start: now, duration: 1.5};
        const frac = Math.min(1, (now - phase.start) / phase.duration);
        const progress = Math.min(0.98, (phase.index + frac) / phase.count);
        let target = 0;
        if (phase.name !== 'Latency') {
            let all = null;
            this._speedProgressBusy = true;
            try {
                all = parseProcNetDev(await readProcText('/proc/net/dev'));
            } catch (_e) { /* keep last value */ }
            // disable() resets the flag itself.
            if (this._destroyed || generation !== this._lifecycleGeneration)
                return;
            this._speedProgressBusy = false;
            if (this._speedResult?.status !== 'testing')
                return;
            // A reading taken for an earlier phase is discarded.
            if (this._speedPhase && this._speedPhase !== phase)
                all = null;
            try {
                let c = null;
                if (all && phase.viaIp) {
                    c = {rxBytes: 0, txBytes: 0};
                    for (const [name, counters] of all) {
                        if (name === 'lo')
                            continue;
                        c.rxBytes += Number(counters.rxBytes);
                        c.txBytes += Number(counters.txBytes);
                    }
                } else if (all) {
                    c = all.get(phase.iface) ?? null;
                }
                if (c) {
                    const bytes = Number(phase.name === 'Upload' ? c.txBytes : c.rxBytes);
                    if (this._speedLast && this._speedLast.name === phase.name && now > this._speedLast.t)
                        target = Math.max(0, (bytes - this._speedLast.bytes) * 8 / (now - this._speedLast.t) / 1e6);
                    else
                        target = this._dial.mbps ?? 0;
                    this._speedLast = {name: phase.name, bytes, t: now};
                }
            } catch (_e) { /* keep last value */ }
        }
        const shown = this._dial.mbps ?? 0;
        this._dial = {mbps: shown + (target - shown) * 0.45,
            phase: phase.name === 'Upload' ? 'upload' : 'download',
            status: phase.name === 'Latency' ? 'Measuring latency…' : `Testing ${phase.name.toLowerCase()}…`};
        this._speedResult = {...this._speedResult, progress};
        this._dialArea?.queue_repaint();
        this._refreshDialFooter();
        this._updateDock();
        this._scheduleSpeedProgress();
    }

    // "enp8s0 · Download (45%)", as in the design.
    _speedSubtitle() {
        const r = this._speedResult ?? {};
        const [phase = '', ...rest] = String(r.iface ?? '').split(' · ');
        const pct = Math.round((Number(r.progress) || 0) * 100);
        return `${rest.join(' · ') || 'Link'} · ${phase} (${pct}%)`.replace(/ · +\(/, ' (');
    }

    _refreshDialFooter() {
        if (!this._footDown)
            return;
        const e = this._liveEntry ?? {};
        const phase = this._speedPhase?.name;
        const unit = this._settings.get_string('speed-unit');
        const fmt = v => formatSpeed(v, unit === 'auto' ? 'mbit' : unit).value;
        this._footDown.text = fmt(e.down ?? (phase === 'Download' ? this._dial.mbps : null));
        this._footUp.text = fmt(e.up ?? (phase === 'Upload' ? this._dial.mbps : null));
    }

    _clearSpeedProgressTimer() {
        if (this._speedProgressTimer) {
            GLib.source_remove(this._speedProgressTimer);
            this._speedProgressTimer = 0;
        }
    }

    _spinIcon(icon, on) {
        if (!icon)
            return;
        if (icon._netpulseSpinning === on && (!on || icon._netpulseTransition || icon._netpulseSpinScheduled))
            return;
        icon._netpulseSpinning = on;
        icon.set_pivot_point(0.5, 0.5);
        icon.remove_all_transitions();
        if (!on) {
            if (icon._netpulseSpinSource) {
                GLib.source_remove(icon._netpulseSpinSource);
                icon._netpulseSpinSource = 0;
            }
            icon._netpulseSpinScheduled = false;
            icon._netpulseTransition = false;
            icon.rotation_angle_z = 0;
            return;
        }
        const loop = () => {
            if (!icon.get_stage?.() || !icon._netpulseSpinning) {
                icon._netpulseTransition = false;
                return;
            }
            icon._netpulseTransition = true;
            icon.rotation_angle_z = 0;
            const started = GLib.get_monotonic_time();
            const duration = 650;
            icon.ease({rotation_angle_z: 360, duration, mode: Clutter.AnimationMode.LINEAR, onComplete: () => {
                icon._netpulseTransition = false;
                if (icon._netpulseSpinning) {
                    icon._netpulseSpinScheduled = true;
                    const elapsed = (GLib.get_monotonic_time() - started) / 1000;
                    const delay = Math.max(1, Math.ceil(duration - elapsed));
                    icon._netpulseSpinSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                        icon._netpulseSpinSource = 0;
                        icon._netpulseSpinScheduled = false;
                        loop();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            }});
        };
        loop();
    }

    _deviceInfo(device) {
        const iface = deviceIfaceName(device);
        const interfaceSelection = this._settings.get_string('network-interface');
        if (!isActiveInterfaceDevice(device, this._NM.DeviceState.ACTIVATED, interfaceSelection))
            return null;

        const kind = this._deviceKind(device);
        const common = {
            id: iface,
            iface,
            kind,
            label: `${kind} · ${iface}`,
            icon: this._deviceIcon(device),
        };
        const configs = [device.get_ip4_config(), device.get_ip6_config()].filter(Boolean);
        const addresses = [];
        let gateway = null;
        for (const config of configs) {
            const configuredAddresses = config.get_addresses();
            for (const addressConfig of configuredAddresses ?? []) {
                const address = addressConfig.get_address();
                if (isUsableInterfaceAddress(address))
                    addresses.push({address, ipv6: address.includes(':')});
            }
            const configuredGateway = config.get_gateway();
            if (configuredGateway && !gateway)
                gateway = configuredGateway;
        }
        if (!addresses.length)
            return null;
        return {
            ...common,
            addresses,
            gateway,
            metered: [this._NM.Metered?.YES, this._NM.Metered?.GUESS_YES].includes(device.get_metered?.()),
            unavailable: false,
        };
    }

    _deviceKind(device) {
        switch (device.get_device_type()) {
        case this._NM.DeviceType.WIFI: return 'Wi-Fi';
        case this._NM.DeviceType.ETHERNET: return /^(usb|rndis|enx)/i.test(deviceIfaceName(device)) ? 'USB tether' : 'Wired';
        case this._NM.DeviceType.BT: return 'Bluetooth network';
        case this._NM.DeviceType.MODEM: return 'Mobile broadband';
        default: return 'Network';
        }
    }

    _deviceIcon(device) {
        switch (device.get_device_type()) {
        case this._NM.DeviceType.WIFI: return 'network-wireless-symbolic';
        case this._NM.DeviceType.BT: return 'bluetooth-active-symbolic';
        case this._NM.DeviceType.MODEM: return 'network-cellular-4g-symbolic';
        default: return 'network-wired-symbolic';
        }
    }

    _noActiveInterface(message = 'No connected interfaces') {
        return {
            id: 'no-active-interface',
            iface: '',
            kind: message,
            label: message,
            addresses: [],
            gateway: null,
            icon: 'network-offline-symbolic',
            unavailable: true,
        };
    }

    _getInterfaces() {
        if (!this._nmClient)
            return [{id: 'default', iface: '', kind: 'Default route', label: 'Default route', addresses: [null], gateway: null, icon: 'network-wired-symbolic'}];

        const devices = this._nmClient.get_devices();
        const selection = this._settings.get_string('network-interface');
        if (selection !== this._lastSelection) {
            this._lastSelection = selection;
            this._endpointStates.clear();
            this._networkResults.clear();
        }
        if (selection !== 'all') {
            const device = devices.find(item => isActiveInterfaceDevice(item, this._NM.DeviceState.ACTIVATED, selection));
            if (!device)
                return [this._noActiveInterface('Selected interface is not connected')];
            const info = this._deviceInfo(device);
            if (info)
                return [info];
            return [this._noActiveInterface('Selected interface has no IP address')];
        }

        const interfaces = devices
            .filter(device => isActiveInterfaceDevice(device, this._NM.DeviceState.ACTIVATED))
            .map(device => this._deviceInfo(device)).filter(Boolean);
        if (interfaces.length)
            return interfaces;

        return [this._noActiveInterface()];
    }

    // Checks repeat every few seconds, so log a failure only when it changes.
    _logCheckError(error, context) {
        const message = error?.message ?? String(error);
        if (message === this._loggedCheckError)
            return;
        this._loggedCheckError = message;
        logError(error, context);
    }

    async _check() {
        const generation = this._lifecycleGeneration;
        const revision = this._monitoringRevision;
        try {
            await this._checkImpl();
        } catch (e) {
            if (this._destroyed || generation !== this._lifecycleGeneration ||
                revision !== this._monitoringRevision)
                return;
            this._running = false;
            this._lastCheckError = e?.message ?? String(e);
            this._logCheckError(e, 'NetPulse check');
            try { this._render(); }
            catch (renderError) { logError(renderError, 'NetPulse could not render check error'); }
        }
    }

    async _checkImpl() {
        if (this._destroyed)
            return;
        if (this._running) {
            this._checkAgain = true;
            return;
        }
        const generation = this._lifecycleGeneration;
        const revision = this._monitoringRevision;
        const isCurrent = () => !this._destroyed && generation === this._lifecycleGeneration;
        this._running = true;
        this._updateDock();
        this._updateHeaderStatus();
        const interfaces = this._getInterfaces();
        const activeInterfaceIds = new Set(interfaces
            .filter(iface => iface.id !== 'no-active-interface')
            .map(iface => iface.id));
        for (const key of this._endpointStates.keys()) {
            const separator = key.lastIndexOf(':');
            const ifaceId = key.slice(0, separator);
            if (!activeInterfaceIds.has(ifaceId))
                this._endpointStates.delete(key);
        }
        const routerHost = this._settings.get_string('router-host');
        const routerPort = this._settings.get_uint('router-port');
        const internetHost = this._settings.get_string('internet-host');
        const internetPort = this._settings.get_uint('internet-port');
        const useGateway = this._settings.get_boolean('router-use-gateway');
        try {
            const probed = await Promise.all(interfaces.map(async iface => {
                if (iface.id === 'no-active-interface')
                    return {iface};
                const routerTarget = useGateway ? iface.gateway : routerHost.trim();
                const [router, internet] = iface.unavailable
                    ? [{ok: false, latency: null}, {ok: false, latency: null}]
                    : await Promise.all([
                        routerTarget
                            ? this._probeOnInterface(routerTarget, routerPort, iface, revision, true)
                            : Promise.resolve({ok: false, latency: null, skipped: true}),
                        this._probeOnInterface(internetHost, internetPort, iface, revision),
                    ]);
                return {iface, routerTarget, router, internet};
            }));
            // Cancelled probes look like failures; never record them.
            if (!isCurrent() || revision !== this._monitoringRevision)
                return;
            const updated = probed.map(({iface, routerTarget, router, internet}) => {
                if (iface.id === 'no-active-interface') {
                    return {
                        ...iface,
                        router: {online: null, latency: null, target: null, skipped: true},
                        internet: {online: null, latency: null, skipped: true},
                        checkedAt: null,
                        alertEvents: [],
                    };
                }
                const previous = this._networkResults.get(iface.id) ?? {};
                const alertEvents = [];
                let routerState;
                if (routerTarget) {
                    routerState = this._applyEndpointResult(iface, 'router', router, routerTarget, alertEvents);
                } else {
                    this._endpointStates.delete(`${iface.id}:router`);
                    routerState = {online: null, latency: null, target: null, skipped: true};
                }
                const internetState = this._applyEndpointResult(iface, 'internet', internet, internetHost, alertEvents);
                return {
                    ...iface,
                    router: routerState,
                    internet: internetState,
                    checkedAt: new Date(),
                    wasUnavailable: previous.unavailable === true,
                    alertEvents,
                };
            });
            this._lastCheckError = null;
            this._loggedCheckError = null;
            const previousResults = [...this._networkResults.values()];
            const noActiveInterfaces = updated.length === 1 && updated[0].id === 'no-active-interface';
            const hadActiveInterfaces = previousResults.some(result => result.id !== 'no-active-interface');
            this._networkResults = new Map(updated.map(result => [result.id, result]));
            const state = classifyInternetState(updated);
            const previousOfflineSince = this._offlineSince;
            const failedInternetStarts = updated
                .map(result => this._endpointStates.get(`${result.id}:internet`)?.failureSince)
                .filter(Number.isFinite);
            const outageStartedAt = failedInternetStarts.length
                ? Math.max(...failedInternetStarts)
                : Date.now();
            this._offlineSince = updateOfflineSince(this._offlineSince,
                offlineDurationState(state, noActiveInterfaces, hadActiveInterfaces),
                state === 'offline' ? outageStartedAt : Date.now());
            if (this._offlineSince !== previousOfflineSince)
                this._settings.set_int64('offline-since', this._offlineSince ?? 0);
            const internetTransition = internetAlertTransition(previousResults, updated, this._internetOutageActive);
            if (internetTransition === 'failed')
                this._internetOutageActive = true;
            else if (internetTransition === 'restored')
                this._internetOutageActive = false;
            for (const result of updated) {
                for (const event of result.alertEvents)
                    if (event.endpoint !== 'internet')
                        this._alert(event);
            }
            if (internetTransition)
                this._alert({endpoint: 'internet', transition: internetTransition,
                    message: formatInternetAlert(internetTransition)});
            this._render();
        } catch (e) {
            if (isCurrent() && revision === this._monitoringRevision) {
                this._lastCheckError = e?.message ?? String(e);
                this._logCheckError(e, 'NetPulse connection check failed');
                try { this._render(); }
                catch (renderError) { logError(renderError, 'NetPulse could not render connection error'); }
            }
        } finally {
            if (!isCurrent())
                return;
            this._running = false;
            this._updateDock();
            if (this._checkAgain && !this._destroyed) {
                this._checkAgain = false;
                this._scheduleCheck();
            }
        }
    }

    async _probeOnInterface(host, port, iface, revision = this._monitoringRevision, refusedIsUp = false) {
        if (this._destroyed || revision !== this._monitoringRevision)
            return {ok: false, latency: null};
        const targetAddress = Gio.InetAddress.new_from_string(host);
        if (!iface.addresses?.[0])
            return revision === this._monitoringRevision
                ? probe(host, port, null, this._probeCancellables, refusedIsUp)
                : {ok: false, latency: null};
        const families = targetAddress
            ? [targetAddress.get_family() === Gio.SocketFamily.IPV6]
            : [false, true];
        for (const ipv6 of families) {
            const candidates = iface.addresses.filter(item => item.ipv6 === ipv6);
            for (const candidate of candidates) {
                if (this._destroyed || revision !== this._monitoringRevision)
                    return {ok: false, latency: null};
                const result = await probe(host, port, candidate.address, this._probeCancellables, refusedIsUp);
                if (this._destroyed || revision !== this._monitoringRevision)
                    return {ok: false, latency: null};
                if (result.ok)
                    return result;
            }
        }
        if (iface.iface && targetAddress && !this._destroyed && revision === this._monitoringRevision) {
            const result = await pingOnInterface(host, iface.iface, this._probeCancellables);
            if (revision === this._monitoringRevision)
                return result;
        }
        return {ok: false, latency: null};
    }

    _applyEndpointResult(iface, endpoint, result, target, alertEvents) {
        const id = `${iface.id}:${endpoint}`;
        const {state, transition} = updateEndpointState(
            this._endpointStates.get(id), result, target,
            this._settings.get_uint('failure-threshold'),
            this._settings.get_boolean('alert-recovery'));
        state.latency = result.latency;
        state.checkedAt = new Date();
        state.target = target;
        if (transition)
            alertEvents.push({
                endpoint,
                transition,
                message: formatConnectivityAlert(endpoint, transition, iface.label),
            });
        this._endpointStates.set(id, state);
        return state;
    }

    _alert(event) {
        const policy = getAlertPolicy(event.endpoint, event.transition, {
            notifications: this._settings.get_boolean('notifications'),
            soundAlerts: this._settings.get_boolean('sound-alerts'),
            recovery: this._settings.get_boolean('alert-recovery'),
            notifyInternetDown: this._settings.get_boolean('notify-internet-down'),
            notifyInternetUp: this._settings.get_boolean('notify-internet-up'),
            soundInternetDown: this._settings.get_boolean('sound-internet-down'),
            soundInternetUp: this._settings.get_boolean('sound-internet-up'),
            soundFile: this._settings.get_string('sound-file'),
            soundFileDown: this._settings.get_string('sound-file-down'),
            soundFileUp: this._settings.get_string('sound-file-up'),
        });
        if (policy.notify) {
            try { Main.notify('NetPulse', event.message); }
            catch (error) { logError(error, 'NetPulse notification failed'); }
        }
        if (policy.sound) {
            this._playSound(policy.soundFile);
        }
    }

    _playSound(customPath = null) {
        this._stopSound();
        let player;
        try {
            player = global.display.get_sound_player();
        } catch (error) {
            logError(error, 'NetPulse sound player unavailable');
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._soundCancellable = cancellable;
        const defaultPath = this._settings?.get_string('sound-file') || '';
        const playedPath = playFirstAvailableSound([customPath, defaultPath], path => {
            try {
                const file = Gio.File.new_for_path(path);
                if (!file.query_exists(null))
                    return false;
                const info = file.query_info('standard::type,access::can-read', Gio.FileQueryInfoFlags.NONE, null);
                if (info.get_file_type() !== Gio.FileType.REGULAR ||
                    !info.get_attribute_boolean('access::can-read'))
                    return false;
                player.play_from_file(file, 'NetPulse alert', cancellable);
                return true;
            } catch (error) {
                logError(error, `NetPulse could not play sound file ${path}`);
                return false;
            }
        });
        if (playedPath)
            this._scheduleSoundStop(cancellable);
        else {
            try {
                player.play_from_theme('complete', 'NetPulse alert', cancellable);
                this._scheduleSoundStop(cancellable);
            } catch (error) {
                logError(error, 'NetPulse fallback sound failed');
                this._stopSound();
            }
        }
    }

    _scheduleSoundStop(cancellable) {
        const duration = this._settings?.get_uint('sound-duration-seconds') ?? 5;
        this._soundStopTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            Math.max(1, Math.min(60, duration)), () => {
                this._soundStopTimer = 0;
                if (this._soundCancellable === cancellable) {
                    cancellable.cancel();
                    this._soundCancellable = null;
                }
                return GLib.SOURCE_REMOVE;
            });
    }

    _stopSound() {
        if (this._soundStopTimer) {
            GLib.source_remove(this._soundStopTimer);
            this._soundStopTimer = 0;
        }
        if (this._soundCancellable) {
            this._soundCancellable.cancel();
            this._soundCancellable = null;
        }
    }

    _endpointClass(state) {
        if (!state || state.online === null)
            return 'checking';
        return state.online ? 'online' : 'down';
    }

    _linkStateClass(result) {
        if (result.unavailable)
            return 'down';
        if (result.internet?.online === false)
            return 'down';
        if (result.internet?.online === true)
            return 'online';
        return 'checking';
    }

    _linkStateLabel(result) {
        return {
            online: 'Connected',
            partial: 'Limited',
            down: 'Offline',
            checking: 'Checking',
        }[this._linkStateClass(result)];
    }

    _formatEndpoint(title, state) {
        if (!state || state.online === null)
            return `${title}  Checking`;
        if (!state.online)
            return `${title}  Offline`;
        return `${title}  ${state.latency?.toFixed(0) ?? '—'} ms`;
    }

    _updateHeaderStatus() {
        if (!this._topItem)
            return;
        const results = [...this._networkResults.values()];
        const noActiveInterfaces = results.length === 1 && results[0].id === 'no-active-interface';
        const state = this._overallState();
        const latestCheck = results.map(result => result.checkedAt).filter(Boolean)
            .sort((a, b) => b.getTime() - a.getTime())[0];
        const summaryState = this._lastCheckError ? 'Check failed' : noActiveInterfaces
            ? results[0].label
            : describeInternetState(state);
        this._summaryTitle.text = summaryState;
        this._summary.visible = Boolean(this._lastCheckError) || Boolean(this._offlineSince);
        const offlineDuration = formatOfflineDuration(this._offlineSince, Date.now());
        this._summaryTime.text = this._lastCheckError ? 'Could not check · retrying' : offlineDuration ??
            (noActiveInterfaces ? 'waiting for a connection' : this._running ? 'checking…' :
                latestCheck ? this._timeSince(latestCheck) : 'not checked yet');
        this._syncOfflineClock(offlineDuration !== null);
        this._spinIcon(this._topRefreshIcon, this._running);
    }

    _updateSummary() {
        this._updateHeaderStatus();
    }

    _syncOfflineClock(isOffline) {
        if (!isOffline || !this._menuOpen || this._destroyed) {
            if (this._offlineClockTimer) {
                GLib.source_remove(this._offlineClockTimer);
                this._offlineClockTimer = 0;
            }
            return;
        }
        if (this._offlineClockTimer)
            return;
        this._offlineClockTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (this._destroyed || !this._menuOpen || !this._offlineSince) {
                this._offlineClockTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._summaryTime.text = this._lastCheckError ? 'Could not check · retrying' :
                formatOfflineDuration(this._offlineSince, Date.now()) ?? '0s offline';
            return GLib.SOURCE_CONTINUE;
        });
    }

    _timeSince(date) {
        const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
        if (seconds < 5)
            return 'checked just now';
        if (seconds < 60)
            return `checked ${seconds}s ago`;
        const minutes = Math.floor(seconds / 60);
        return `checked ${minutes}m ago`;
    }

    _renderInterfaces() {
        this._statusSection.removeAll();
        const results = [...this._networkResults.values()];
        if (!results.length) {
            const placeholder = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'netpulse-iface'});
            placeholder.add_child(new St.Label({text: 'Looking for network interfaces…', style_class: 'netpulse-iface-subtitle'}));
            this._statusSection.addMenuItem(placeholder);
        } else if (results.length === 1 && results[0].id === 'no-active-interface') {
            const placeholder = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'netpulse-iface'});
            placeholder.add_child(new St.Label({text: results[0].label, style_class: 'netpulse-iface-subtitle'}));
            this._statusSection.addMenuItem(placeholder);
        } else {
            results.forEach((result, index) => {
                if (index > 0) {
                    const separator = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false,
                        style_class: 'netpulse-separator-row'});
                    separator.remove_style_class_name('popup-inactive-menu-item');
                    separator.add_child(new St.Widget({style_class: 'netpulse-separator', x_expand: true}));
                    this._statusSection.addMenuItem(separator);
                }
                this._statusSection.addMenuItem(this._openDetails(result));
            });
        }
    }

    _render() {
        // Rows are only visible in an open menu; opening it renders again.
        if (this._menuOpen)
            this._renderInterfaces();

        const speed = this._speedResult ?? {status: 'not run'};
        this._measureFill.visible = speed.status === 'testing';
        if (this._speedCapIcon)
            this._speedCapIcon.icon_name = speed.status === 'testing' ? 'view-refresh-symbolic' : speed.status === 'done' ? 'view-refresh-symbolic' : 'network-transmit-receive-symbolic';
        this._speedTitle.text = speed.status === 'testing' ? 'Running speed test…' : 'Speed test';
        this._speedItem.label.text = speed.status === 'done'
            ? (speed.results?.length === 1 || !speed.results
                ? (() => {
                    const u = this._settings.get_string('speed-unit');
                    const d = formatSpeed(speed.mbps, u);
                    const up = Number.isFinite(speed.results?.[0]?.up) ? formatSpeed(speed.results[0].up, u === 'auto' ? 'mbit' : u).value : null;
                    return `↓ ${d.value}${up !== null ? ` ↑ ${up}` : ''} ${d.unit} · ${speed.iface}`;
                })()
                : `${speed.results.length} links tested`)
            : speed.status === 'testing'
                ? this._speedSubtitle()
                : speed.status === 'offline'
                    ? 'Offline'
                : speed.status === 'failed'
                    ? `Failed · ${formatSpeedTestError(speed.error)}`
                    : 'Not measured · Click to test';
        this._updateSpeedPanel();
        this._updateDock();
        this._updateSummary();
        this._updateLabel();
    }

    _overallState() {
        const results = [...this._networkResults.values()];
        return classifyInternetState(results);
    }

    _updateLabel() {
        if (!this._indicatorContent)
            return;
        const results = [...this._networkResults.values()];
        const checkError = Boolean(this._lastCheckError);
        const bestLatency = checkError ? null : bestInternetLatency(results);
        const state = internetDotState(this._overallState(), {checkError, bestLatency});
        const colors = {online: '#57e389', partial: '#f6d32d', offline: '#f66151', unknown: '#9e9e9e'};
        const text = this._settings.get_string('indicator-text').trim() || 'Net';
        const display = this._settings.get_string('indicator-display');
        this._indicatorDot.visible = display !== 'text';
        this._indicatorText.visible = display !== 'dot';
        this._indicatorText.text = text;
        this._indicatorLatency.text = '';
        if (this._settings.get_boolean('indicator-show-latency') && bestLatency !== null)
            this._indicatorLatency.text = `${bestLatency.toFixed(0)} ms`;
        this._indicatorLatency.visible = Boolean(this._indicatorLatency.text);
        const showTraffic = this._settings.get_boolean('traffic-visible');
        const direction = this._settings.get_string('traffic-direction');
        const presentation = this._settings.get_string('traffic-presentation');
        const units = this._settings.get_string('traffic-units');
        this._trafficLabel.visible = showTraffic;
        const visibleRates = showTraffic
            ? formatTrafficRates(this._trafficRates, direction, presentation, units) : '';
        this._trafficLabel.text = visibleRates;
        const fontFamilyChoice = this._settings.get_string('traffic-font-family');
        const fontFamilyStyle = fontFamilyChoice === 'system'
            ? 'font-family: inherit;' : `font-family: "${fontFamilyChoice}";`;
        const fontSize = this._settings.get_uint('traffic-font-size');
        const fontWeight = this._settings.get_boolean('traffic-font-bold') ? 'bold' : 'normal';
        this._trafficLabel.style = `${fontFamilyStyle} font-size: ${fontSize}px; font-weight: ${fontWeight};`;
        const spokenRates = showTraffic
            ? describeTrafficRates(this._trafficRates, direction, units)
            : '';
        this._trafficLabel.accessible_name = spokenRates;
        for (const kind of ['online', 'partial', 'offline', 'unknown'])
            this._indicatorDot.remove_style_class_name(kind);
        this._indicatorDot.add_style_class_name(state);
        const indicatorFont = this._settings.get_string('indicator-font-family');
        const indicatorFontStyle = indicatorFont === 'system'
            ? 'font-family: inherit;' : `font-family: "${indicatorFont}";`;
        const indicatorFontSize = this._settings.get_uint('indicator-font-size');
        const indicatorWeight = this._settings.get_boolean('indicator-font-bold') ? 'bold' : 'normal';
        const indicatorTypography = `${indicatorFontStyle} font-size: ${indicatorFontSize}px; font-weight: ${indicatorWeight};`;
        this._indicatorText.style = `color: ${colors[state]}; ${indicatorTypography}`;
        this._indicatorLatency.style = `color: ${colors[state]}; ${indicatorTypography}`;
        const spokenState = {online: 'online', partial: 'partially connected', offline: 'offline', unknown: 'checking'}[state];
        const accessibleParts = [checkError ? 'NetPulse, connection check failed' : `NetPulse, internet ${spokenState}`];
        if (this._indicatorLatency.visible)
            accessibleParts.push(`latency ${this._indicatorLatency.text}`);
        if (spokenRates)
            accessibleParts.push(spokenRates);
        this._indicator.set_accessible_name(accessibleParts.join(', '));
    }

    _configureTrafficMonitor() {
        if (this._trafficTimer) {
            GLib.source_remove(this._trafficTimer);
            this._trafficTimer = 0;
        }
        this._lastTrafficCounters = null;
        this._lastTrafficSampleAt = 0;
        this._trafficRates = {rxBytesPerSecond: 0, txBytesPerSecond: 0};
        this._trafficEpoch = (this._trafficEpoch ?? 0) + 1;
        if (!shouldSampleTraffic(this._settings?.get_boolean('traffic-visible'),
            this._settings?.get_boolean('history-enabled'))) {
            this._updateLabel();
            return;
        }

        this._sampleTraffic();
        const interval = trafficSampleInterval(this._settings.get_boolean('traffic-visible'),
            this._settings.get_uint('traffic-interval-seconds'));
        this._trafficTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
            if (this._destroyed || !shouldSampleTraffic(this._settings?.get_boolean('traffic-visible'),
                this._settings?.get_boolean('history-enabled'))) {
                this._trafficTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._sampleTraffic();
            return GLib.SOURCE_CONTINUE;
        });
    }

    async _loadTrafficHistory() {
        // A newer load, a clear or disable() makes this one stale.
        const generation = this._historyLoadGeneration = (this._historyLoadGeneration ?? 0) + 1;
        this._historyLoading = false;
        if (!this._settings?.get_boolean('history-enabled')) {
            this._renderTrafficHistory();
            return;
        }
        let loadedBuckets;
        // Blocks saving until the existing file has been read successfully.
        this._historyLoadFailed = true;
        this._historyLoading = true;
        try {
            try {
                const bytes = await readFileAsync(this._historyFile);
                if (generation !== this._historyLoadGeneration)
                    return;
                const text = new TextDecoder().decode(bytes);
                const parsed = inspectTrafficHistory(text, Date.now(),
                    this._settings.get_uint('history-retention-days'), this._settings.get_string('history-timezone'));
                loadedBuckets = parsed.buckets;
                if (parsed.invalidRows || parsed.futureRows) {
                    this._historyFile.copy(Gio.File.new_for_path(`${this._historyFile.get_path()}.bak`),
                        Gio.FileCopyFlags.OVERWRITE, null, null);
                }
                if (parsed.invalidRows) {
                    log(`NetPulse skipped ${parsed.invalidRows} malformed traffic history row${parsed.invalidRows === 1 ? '' : 's'}`);
                    this._settings.set_uint('history-invalid-rows', parsed.invalidRows);
                }
            } catch (error) {
                if (generation !== this._historyLoadGeneration)
                    return;
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    loadedBuckets = new Map();
                else
                    throw error;
            }
            this._historyLoading = false;
            this._historyBuckets = loadedBuckets;
            this._mergeUnsavedHistory();
            this._historyLoadFailed = false;
            this._historyErrorLogged = false;
        } catch (error) {
            this._historyLoading = false;
            this._logHistoryError(error);
            this._renderTrafficHistory();
            return;
        }
        try { this._saveTrafficHistory(); }
        catch (error) { this._logHistoryError(error); }
        this._renderTrafficHistory();
    }

    // Adds traffic recorded while the saved file could not be read.
    _mergeUnsavedHistory() {
        for (const [key, bucket] of this._unsavedBuckets) {
            const saved = this._historyBuckets.get(key);
            this._historyBuckets.set(key, {
                hourStart: bucket.hourStart,
                rxBytes: (saved?.rxBytes ?? 0) + bucket.rxBytes,
                txBytes: (saved?.txBytes ?? 0) + bucket.txBytes,
            });
        }
        this._unsavedBuckets = new Map();
    }

    async _retryHistoryLoad(timestamp) {
        if (this._historyLoading || timestamp - this._lastHistoryRetryAt < 60_000)
            return;
        this._lastHistoryRetryAt = timestamp;
        const generation = this._lifecycleGeneration;
        await this._loadTrafficHistory();
        if (this._destroyed || generation !== this._lifecycleGeneration || this._historyLoading)
            return;
        if (this._historyLoadFailed && !this._historyWarned) {
            this._historyWarned = true;
            Main.notify('NetPulse', `Traffic history cannot be read, so it is not being saved: ${this._historyFile.get_path()}`);
        }
    }

    _recordTrafficHistory(rates, elapsedSeconds, timestamp) {
        if (!this._settings?.get_boolean('history-enabled') || elapsedSeconds <= 0)
            return;
        // Retry first: a sample added before a successful reload would be counted twice.
        if (this._historyLoadFailed)
            this._retryHistoryLoad(timestamp);
        if (this._historyLoadFailed) {
            this._unsavedBuckets = updateTrafficHistory(this._unsavedBuckets, rates, elapsedSeconds,
                timestamp, this._settings.get_uint('history-retention-days'), this._settings.get_string('history-timezone'));
        }
        this._historyBuckets = updateTrafficHistory(this._historyBuckets, rates, elapsedSeconds,
            timestamp, this._settings.get_uint('history-retention-days'), this._settings.get_string('history-timezone'));
        if (timestamp - this._lastHistoryWriteAt >= 60_000) {
            try { this._saveTrafficHistory(); }
            catch (error) { this._logHistoryError(error); }
        }
        this._renderTrafficHistory();
    }

    _saveTrafficHistory(force = false) {
        if (this._historyLoadFailed || (!force && !this._settings?.get_boolean('history-enabled')))
            return;
        try {
            this._historyFile.get_parent().make_directory_with_parents(null);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw error;
        }
        this._historyFile.replace_contents(serializeTrafficHistory(this._historyBuckets), null,
            false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        this._lastHistoryWriteAt = Date.now();
        this._historyErrorLogged = false;
    }

    _logHistoryError(error) {
        if (!this._historyErrorLogged) {
            logError(error, 'NetPulse traffic history');
            this._historyErrorLogged = true;
        }
    }

    _trafficArrowIcon(direction, kind) {
        // Arrow-with-stem icons from the redesign, tinted per theme.
        const light = this._indicator?.menu?.box?.has_style_class_name('np-light');
        const color = kind === 'rx' ? (light ? '#26a269' : '#57e389')
            : (light ? '#c23c0e' : '#ff9470');
        const path = direction === 'down'
            ? 'M8 3v10m0 0l-3.25-3.25M8 13l3.25-3.25'
            : 'M8 13V3m0 0L4.75 6.25M8 3l3.25 3.25';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><path d="${path}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        return new Gio.BytesIcon({bytes: GLib.Bytes.new(new TextEncoder().encode(svg))});
    }

    _applyViews() {
        const hist = this._historyOpen;
        if (this._topItem) this._topItem.visible = !hist;
        if (this._statusSection) this._statusSection.actor.visible = !hist;
        if (this._speedCard) this._speedCard.visible = !hist;
        if (this._speedChoices) this._speedChoices.actor.visible = !hist;
        if (hist && this._speedPicker) this._speedPicker.actor.visible = false;
    }

    _toggleHistoryView() {
        this._historyOpen = !this._historyOpen;
        this._historyConfirm = false;
        this._queueHistoryRender(true);
    }

    // Rebuilding the history view destroys the button that was just clicked, so
    // never do it inside the click handler: defer to idle and coalesce rapid clicks.
    _queueHistoryRender(applyViews = false) {
        this._historyRenderApplyViews ||= applyViews;
        if (this._historyRenderSource || this._destroyed)
            return;
        this._historyRenderSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._historyRenderSource = 0;
            const apply = this._historyRenderApplyViews;
            this._historyRenderApplyViews = false;
            if (this._destroyed || !this._historySection)
                return GLib.SOURCE_REMOVE;
            try {
                if (apply)
                    this._applyViews();
                this._renderTrafficHistory();
            } catch (error) {
                logError(error, 'NetPulse history view');
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _segment(options, current, onPick) {
        const row = new St.BoxLayout({style_class: 'netpulse-segment', x_expand: true});
        for (const [value, label] of options) {
            const btn = new St.Button({style_class: `netpulse-segment-btn${value === current ? ' active' : ''}`,
                can_focus: true, x_expand: true, label});
            btn.connect('clicked', () => onPick(value));
            row.add_child(btn);
        }
        return row;
    }

    _holder(child) {
        const holder = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'netpulse-speed-holder'});
        holder.remove_style_class_name('popup-inactive-menu-item');
        holder.add_child(child);
        return holder;
    }

    // Open the extension settings straight on one page (e.g. 'history').
    _openPrefsPage(page) {
        this._settings.set_string('prefs-open-page', page);
        this._indicator.menu.close();
        this.openPreferences();
    }

    _renderTrafficHistory() {
        if (!this._historySection || !this._menuOpen)
            return;
        const enabled = this._settings?.get_boolean('history-enabled');
        this._trafficPill.visible = !!enabled;
        const zone = this._settings.get_string('history-timezone');
        const now = Date.now();
        const today = summarizeTrafficHistory(filterTrafficByDay(this._historyBuckets, trafficDayKey(now, zone), zone));
        this._pillRx.text = formatHistoryBytes(today.rxBytes);
        this._pillTx.text = formatHistoryBytes(today.txBytes);
        const light = Boolean(this._indicator?.menu?.box?.has_style_class_name('np-light'));
        if (this._pillIconsLight !== light) {
            this._pillIconsLight = light;
            this._trafficPillRxIcon.gicon = this._trafficArrowIcon('down', 'rx');
            this._trafficPillTxIcon.gicon = this._trafficArrowIcon('up', 'tx');
        }
        this._trafficPill[this._historyOpen ? 'add_style_class_name' : 'remove_style_class_name']('active');
        if (!enabled || !this._historyOpen) {
            this._historyLive = null;
            this._historySection.removeAll();
            return;
        }

        const filter = this._historyFilter === 'yesterday' ? 'yesterday' : 'today';
        const dayKey = filter === 'today' ? trafficDayKey(now, zone) : trafficDayKey(now - 86400_000, zone);
        const rows = [...filterTrafficByDay(this._historyBuckets, dayKey, zone).values()]
            .sort((a, b) => b.hourStart - a.hourStart);
        const totals = summarizeTrafficHistory(new Map(rows.map(r => [String(r.hourStart), r])));
        const combined = totals.rxBytes + totals.txBytes;
        const key = JSON.stringify([filter, dayKey, this._historyConfirm, light, zone, combined > 0,
            rows.map(r => r.hourStart)]);
        if (this._historyLive?.key === key) {
            this._updateHistoryValues(totals, rows);
            return;
        }
        this._historySection.removeAll();
        const live = {key, rows: []};
        const view = new St.BoxLayout({vertical: true, style_class: 'netpulse-usage-view', x_expand: true});

        // Header: title + refresh / clear / close
        const head = new St.BoxLayout({x_expand: true});
        const titles = new St.BoxLayout({vertical: true, x_expand: true});
        titles.add_child(new St.Label({text: 'Data usage', style_class: 'netpulse-card-title'}));
        const scope = filter === 'today' ? 'Today' : 'Yesterday';
        titles.add_child(new St.Label({text: scope, style_class: 'netpulse-speed-stat-caption'}));
        head.add_child(titles);
        const mini = (icon, name, cb, cls = '') => {
            const b = new St.Button({style_class: `netpulse-mini-btn ${cls}`, can_focus: true, accessible_name: name,
                child: new St.Icon({icon_name: icon, icon_size: 14})});
            b.connect('clicked', cb);
            head.add_child(b);
        };
        mini('user-trash-symbolic', 'Clear history', () => { this._historyConfirm = true; this._queueHistoryRender(); }, 'destructive');
        mini('window-close-symbolic', 'Back to network monitor', () => this._toggleHistoryView());
        view.add_child(head);

        if (this._historyConfirm) {
            const bar = new St.BoxLayout({style_class: 'netpulse-confirm-bar', x_expand: true});
            bar.add_child(new St.Label({text: 'Clear all saved history?', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            const cancel = new St.Button({style_class: 'netpulse-confirm-btn', label: 'Cancel', can_focus: true});
            cancel.connect('clicked', () => { this._historyConfirm = false; this._queueHistoryRender(); });
            const clear = new St.Button({style_class: 'netpulse-confirm-btn danger', label: 'Clear', can_focus: true});
            clear.connect('clicked', () => {
                this._historyConfirm = false;
                this._settings.set_int64('history-clear-token', Date.now());
                this._queueHistoryRender();
            });
            bar.add_child(cancel);
            bar.add_child(clear);
            view.add_child(bar);
        }

        view.add_child(this._segment([['today', 'Today'], ['yesterday', 'Yesterday'], ['all', 'All days ›']], filter,
            v => {
                if (v === 'all') {
                    this._openPrefsPage('history');
                    return;
                }
                this._historyFilter = v;
                this._queueHistoryRender();
            }));

        // Totals card with proportional received/sent bar
        const totalsCard = new St.BoxLayout({vertical: true, style_class: 'netpulse-usage-card', x_expand: true});
        const th = new St.BoxLayout({x_expand: true});
        th.add_child(new St.Label({text: 'Traffic totals', style_class: 'netpulse-speed-stat-caption', x_expand: true}));
        live.total = new St.Label({style_class: 'netpulse-mono netpulse-usage-total'});
        th.add_child(live.total);
        totalsCard.add_child(th);
        const stats = new St.BoxLayout({x_expand: true, style_class: 'netpulse-traffic-row'});
        const stat = (dir, kind, caption) => {
            const box = new St.BoxLayout({x_expand: true, style_class: 'netpulse-traffic-stat'});
            const chip = new St.Widget({style_class: 'netpulse-traffic-chip', layout_manager: new Clutter.BinLayout(), width: 28, height: 28, y_align: Clutter.ActorAlign.CENTER});
            chip.add_child(new St.Icon({gicon: this._trafficArrowIcon(dir, kind), icon_size: 14, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
            const copy = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER});
            const value = new St.Label({style_class: 'netpulse-history-values netpulse-mono'});
            copy.add_child(value);
            copy.add_child(new St.Label({text: caption, style_class: 'netpulse-history-hour'}));
            box.add_child(chip);
            box.add_child(copy);
            stats.add_child(box);
            return value;
        };
        live.rx = stat('down', 'rx', 'Received');
        live.tx = stat('up', 'tx', 'Sent');
        totalsCard.add_child(stats);
        const bar = new St.BoxLayout({style_class: 'netpulse-split-bar', width: 268});
        if (combined > 0) {
            live.splitRx = new St.Widget({style_class: 'netpulse-split-rx', height: 6});
            live.splitTx = new St.Widget({style_class: 'netpulse-split-tx', height: 6});
            bar.add_child(live.splitRx);
            bar.add_child(live.splitTx);
        }
        totalsCard.add_child(bar);
        view.add_child(totalsCard);

        // By hour
        const bh = new St.BoxLayout({x_expand: true});
        bh.add_child(new St.Label({text: 'By hour', style_class: 'netpulse-speed-stat-caption', x_expand: true}));
        bh.add_child(new St.Label({text: `${rows.length} ${rows.length === 1 ? 'hour' : 'hours'} recorded`, style_class: 'netpulse-speed-stat-caption'}));
        view.add_child(bh);
        const hours = new St.BoxLayout({vertical: true, style_class: 'netpulse-hours-list', x_expand: true});
        const hoursCard = new St.BoxLayout({vertical: true, style_class: 'netpulse-usage-card netpulse-hours', x_expand: true});
        for (const r of rows) {
            const rowBox = new St.BoxLayout({vertical: true, style_class: 'netpulse-hour-row', x_expand: true});
            const line = new St.BoxLayout({x_expand: true});
            const range = new St.BoxLayout({x_expand: true});
            range.add_child(new St.Label({text: formatTrafficHourRange(r.hourStart, zone), style_class: 'netpulse-mono netpulse-hour-range'}));
            line.add_child(range);
            const widgets = {
                rx: new St.Label({style_class: 'netpulse-mono netpulse-hour-rx'}),
                tx: new St.Label({style_class: 'netpulse-mono netpulse-hour-tx'}),
                barRx: new St.Widget({style_class: 'netpulse-split-rx', height: 4}),
                barTx: new St.Widget({style_class: 'netpulse-split-tx', height: 4}),
            };
            line.add_child(widgets.rx);
            line.add_child(widgets.tx);
            rowBox.add_child(line);
            const track = new St.BoxLayout({style_class: 'netpulse-hour-track', width: 246});
            track.add_child(widgets.barRx);
            track.add_child(widgets.barTx);
            rowBox.add_child(track);
            hours.add_child(rowBox);
            live.rows.push(widgets);
        }
        if (!rows.length) {
            hours.add_child(new St.Label({text: 'No recorded traffic', style_class: 'netpulse-card-title netpulse-empty'}));
            hours.add_child(new St.Label({text: 'Hourly totals will appear here as data is transferred.', style_class: 'netpulse-speed-stat-caption netpulse-empty'}));
        }
        if (rows.length > 5) {
            const scroll = new St.ScrollView({style_class: 'netpulse-hours-scroll', x_expand: true, overlay_scrollbars: false, style_class: 'netpulse-hours-scroll vfade',
                hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.ALWAYS, height: 280});
            scroll.set_child(hours);
            hoursCard.add_child(scroll);
        } else {
            hoursCard.add_child(hours);
        }
        view.add_child(hoursCard);
        this._historySection.addMenuItem(this._holder(view));
        this._historyLive = live;
        this._updateHistoryValues(totals, rows);
    }

    _updateHistoryValues(totals, rows) {
        const live = this._historyLive;
        const combined = totals.rxBytes + totals.txBytes;
        live.total.text = `${formatHistoryBytes(combined)} total`;
        live.rx.text = formatHistoryBytes(totals.rxBytes);
        live.tx.text = formatHistoryBytes(totals.txBytes);
        if (live.splitRx) {
            const rxW = Math.max(8, Math.round(268 * totals.rxBytes / combined));
            live.splitRx.width = Math.min(rxW, 260);
            live.splitTx.width = Math.max(8, 266 - rxW);
        }
        const maxHour = rows.reduce((max, r) => Math.max(max, r.rxBytes + r.txBytes), 1);
        rows.forEach((r, i) => {
            const w = live.rows[i];
            const total = r.rxBytes + r.txBytes;
            const barW = Math.max(8, Math.round(246 * total / maxHour));
            const rxShare = total > 0 ? Math.round(barW * r.rxBytes / total) : barW / 2;
            w.rx.text = `↓${formatHistoryBytes(r.rxBytes)}  `;
            w.tx.text = `↑${formatHistoryBytes(r.txBytes)}`;
            w.barRx.width = Math.max(2, rxShare);
            w.barTx.width = Math.max(2, barW - rxShare);
        });
    }

    async _sampleTraffic() {
        const epoch = this._trafficEpoch;
        if (this._trafficReadEpoch === epoch)
            return;
        this._trafficReadEpoch = epoch;
        try {
            const contents = await readProcText('/proc/net/dev');
            let selectedInterfaces = trafficInterfacesForResults([...this._networkResults.values()]);
            if (selectedInterfaces === null)
                selectedInterfaces = await this._defaultTrafficInterfaces();
            // disable() or a settings change happened while reading.
            if (this._destroyed || epoch !== this._trafficEpoch)
                return;
            const counters = parseProcNetDev(contents);
            const now = GLib.get_monotonic_time() / 1e6;
            const elapsedSeconds = this._lastTrafficSampleAt ? now - this._lastTrafficSampleAt : 0;
            this._trafficRates = calculateTrafficRates(
                this._lastTrafficCounters, counters,
                elapsedSeconds,
                selectedInterfaces);
            this._lastTrafficCounters = counters;
            this._lastTrafficSampleAt = now;
            this._recordTrafficHistory(this._trafficRates, elapsedSeconds, Date.now());
            this._trafficReadErrorLogged = false;
            this._updateLabel();
        } catch (error) {
            if (!this._trafficReadErrorLogged) {
                logError(error, 'NetPulse traffic sampling failed');
                this._trafficReadErrorLogged = true;
            }
        } finally {
            if (this._trafficReadEpoch === epoch)
                this._trafficReadEpoch = null;
        }
    }

    async _defaultTrafficInterfaces() {
        return parseProcDefaultRouteInterfaces(...await Promise.all(['/proc/net/route', '/proc/net/ipv6_route']
            .map(path => readProcText(path).catch(() => ''))));
    }

    async _speedTest() {
        const generation = this._lifecycleGeneration;
        try {
            await this._speedTestImpl();
        } catch (e) {
            logError(e, 'NetPulse speed test');
            if (!this._destroyed && generation === this._lifecycleGeneration) {
                this._speedResult = {status: 'failed', error: e.message};
                try { this._render(); }
                catch (renderError) { logError(renderError, 'NetPulse speed test error display'); }
            }
        }
    }

    _speedPalette() {
        const box = this._indicator?.menu?.box;
        const light = box?.has_style_class_name('np-light');
        const adwaita = box?.has_style_class_name('np-adwaita');
        const accent = adwaita ? '#3584e4' : light ? '#d94816' : '#d34615';
        return {
            accent,
            upload: light ? '#813d9c' : '#9141ac',
            text: light ? '#242424' : '#f6f6f6',
            secondary: light ? '#666666' : '#a2a2a2',
            muted: light ? '#888888' : '#7d7d7d',
            track: light ? 'rgba(0,0,0,.09)' : 'rgba(255,255,255,.09)',
            googleTrack: light ? 'rgba(0,0,0,.14)' : 'rgba(255,255,255,.78)',
            good: light ? '#26a269' : '#57e389',
            warn: light ? '#b57c00' : '#f6d32d',
            bad: light ? '#e01b24' : '#f66151',
        };
    }

    // Piecewise-linear position (0..1) of a speed along the dial's tick scale.
    _dialRatio(mbps, ticks) {
        if (!Number.isFinite(mbps) || mbps <= 0)
            return 0;
        const last = ticks.length - 1;
        if (mbps >= ticks[last])
            return 1;
        for (let i = 0; i < last; i++) {
            if (mbps <= ticks[i + 1])
                return (i + (mbps - ticks[i]) / (ticks[i + 1] - ticks[i])) / last;
        }
        return 1;
    }

    _drawSpeedDial(area, style, data, pal) {
        const [w, h] = area.get_surface_size();
        const cr = area.get_context();
        const rgba = css => {
            const m = /^#([0-9a-f]{6})$/i.exec(css);
            if (m) {
                const n = parseInt(m[1], 16);
                return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
            }
            const r = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(css);
            return r ? [r[1] / 255, r[2] / 255, r[3] / 255, +r[4]] : [1, 1, 1, 1];
        };
        const set = css => cr.setSourceRGBA(...rgba(css));
        const text = (str, x, y, size, css, bold = false) => {
            cr.newPath();
            cr.selectFontFace('Ubuntu', 0, bold ? 1 : 0);
            cr.setFontSize(size);
            const ext = cr.textExtents(str);
            set(css);
            cr.moveTo(x - ext.width / 2 - ext.xBearing, y);
            cr.showText(str);
        };
        const arrow = (x, y, up, css) => {
            cr.newPath();
            set(css);
            cr.setLineWidth(1.7);
            const d = up ? -1 : 1;
            cr.moveTo(x, y - 6 * d); cr.lineTo(x, y + 6 * d);
            cr.moveTo(x - 4.5, y + 1.5 * d); cr.lineTo(x, y + 6 * d); cr.lineTo(x + 4.5, y + 1.5 * d);
            cr.stroke();
        };
        const google = style === 'google';
        const uset = this._settings.get_string('speed-unit');
        const unitInfo = resolveSpeedUnit(uset === 'auto' ? 'mbit' : uset);
        data = {...data, unit: unitInfo.label};
        const ticks = google ? [0, 1, 5, 10, 20, 50, 100] : [0, 5, 10, 50, 100, 250, 500, 1000];
        const tickText = v => {
            const x = v * unitInfo.factor;
            return Number.isInteger(x) ? String(x) : x < 1 ? x.toFixed(3).replace(/0+$/, '') : x.toFixed(1).replace(/\.0$/, '');
        };
        const labels = ticks.map((v, i) => tickText(v) + (google && i === ticks.length - 1 ? '+' : ''));
        const ratio = this._dialRatio(data.mbps, ticks);
        const upload = data.phase === 'upload';
        const color = upload ? pal.upload : pal.accent;
        const testing = /^(Testing|Measuring)/.test(data.status);
        const deg = d => d * Math.PI / 180;
        const start = deg(google ? 140 : 135);
        const sweep = deg(google ? 260 : 270);
        const cx = w / 2;
        const cy = google ? 108 : 104;
        const radius = google ? 78 : 84;
        const polar = (a, r) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];

        cr.setLineCap(1);
        cr.setLineWidth(google ? 10 : 11);
        set(google ? pal.googleTrack : pal.track);
        cr.arc(cx, cy, radius, start, start + sweep);
        cr.stroke();
        if (ratio > 0) {
            set(color);
            cr.arc(cx, cy, radius, start, start + sweep * ratio);
            cr.stroke();
        }
        labels.forEach((label, i) => {
            const a = start + sweep * i / (labels.length - 1);
            const [x, y] = polar(a, google ? radius + 19 : radius - 20);
            text(label, x, y + 3.5, google ? 10 : 9.5, google ? pal.secondary : pal.muted);
        });
        const value = data.mbps != null ? formatSpeed(data.mbps, uset === 'auto' ? 'mbit' : uset).value : '—';
        if (google) {
            if (data.mbps != null) {
                const [tx, ty] = polar(start + sweep * ratio, radius);
                cr.newPath();
                set('#ffffff');
                cr.arc(tx, ty, 6.5, 0, 2 * Math.PI);
                cr.fillPreserve();
                set(color);
                cr.setLineWidth(2.5);
                cr.stroke();
            }
            // Split readout: big integer + smaller decimal, centred together.
            const [intPart, decPart] = value.includes('.') ? value.split('.') : [value, ''];
            cr.selectFontFace('Ubuntu', 0, 0);
            cr.setFontSize(34);
            const wi = cr.textExtents(intPart).width;
            cr.setFontSize(22);
            const wd = decPart ? cr.textExtents(`.${decPart}`).width : 0;
            let x = cx - (wi + wd) / 2;
            set(pal.text);
            cr.setFontSize(34);
            cr.moveTo(x, cy + 8);
            cr.showText(intPart);
            if (decPart) {
                cr.setFontSize(22);
                cr.moveTo(x + wi, cy + 8);
                cr.showText(`.${decPart}`);
            }
            text(unitInfo.name, cx, cy + 26, 11, pal.secondary);
            arrow(cx, cy + 46, upload, testing ? color : pal.secondary);
            text(data.status, cx, cy + 68, 11.5, pal.secondary);
        } else {
            const a = start + sweep * ratio;
            const [nx, ny] = polar(a, radius - 36);
            const [bx, by] = polar(a + Math.PI / 2, 2.4);
            const [cx2, cy2] = polar(a - Math.PI / 2, 2.4);
            set(pal.text);
            cr.moveTo(bx + 0, by + 0);
            cr.lineTo(nx, ny);
            cr.lineTo(cx2, cy2);
            cr.closePath();
            cr.fill();
            cr.newPath();
            cr.arc(cx, cy, 5.5, 0, 2 * Math.PI);
            cr.fill();
            const caption = `${upload ? 'Upload' : 'Download'} ${data.unit}`;
            text(value, cx, cy + 44, 26, pal.text, true);
            cr.selectFontFace('Ubuntu', 0, 0);
            cr.setFontSize(11);
            const cw = cr.textExtents(caption).width;
            text(caption, cx + 7, cy + 64, 11, pal.secondary);
            arrow(cx - cw / 2 - 2, cy + 60, upload, color);
        }
        cr.$dispose();
    }

    // Tapping the speed pill asks what to test; choosing starts it at once.
    // Append finished results to ~/.local/share/netpulse/speed-history.jsonl.
    async _saveSpeedHistory(measured) {
        if (!this._settings.get_boolean('speed-history-enabled'))
            return;
        try {
            const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'netpulse', 'speed-history.jsonl']));
            const days = this._settings.get_uint('speed-history-retention-days');
            let existing = [];
            try {
                const bytes = await readFileAsync(file);
                existing = parseSpeedHistory(new TextDecoder().decode(bytes), Date.now(), days).entries;
            } catch (_) { /* first run */ }
            const now = Date.now();
            const additions = measured.filter(m => m.down !== null || m.up !== null)
                .map(m => ({time: now, iface: m.iface, down: m.down, up: m.up, latency: m.latency, jitter: m.jitter}));
            if (!additions.length)
                return;
            try {
                file.get_parent().make_directory_with_parents(null);
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw error;
            }
            file.replace_contents(serializeSpeedHistory(appendSpeedHistory(existing, additions, now, days)), null,
                false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (error) {
            logError(error, 'NetPulse speed history');
        }
    }

    _askSpeedTarget() {
        if (this._speedResult?.status === 'testing')
            return;
        const picker = this._speedPicker;
        if (picker.actor.visible) {
            picker.actor.visible = false;
            return;
        }
        const online = [...this._networkResults.values()].filter(r => r.iface && r.internet?.online === true);
        if (online.length < 2) {
            this._speedTest();
            return;
        }
        picker.removeAll();
        const current = this._settings.get_string('speed-test-interface');
        const choices = [{value: '', label: 'Auto'}, ...online.map(r => ({value: r.iface, label: r.iface})), {value: 'all', label: 'All'}];
        const row = new St.BoxLayout({style_class: 'netpulse-speed-chips', x_expand: true});
        for (const choice of choices) {
            const chip = new St.Button({style_class: `netpulse-speed-chip netpulse-mono${choice.value === current ? ' selected' : ''}`,
                can_focus: true, label: choice.label, accessible_name: `Test ${choice.label}`});
            chip.connect('clicked', () => {
                this._settings.set_string('speed-test-interface', choice.value);
                picker.actor.visible = false;
                this._speedTest();
            });
            row.add_child(chip);
        }
        picker.addMenuItem(this._holder(row));
        picker.actor.visible = true;
    }

    // Speed results (theme-aware), selectable style and test-target chips.
    _updateSpeedPanel() {
        const section = this._speedChoices;
        if (!section)
            return;
        const online = [...this._networkResults.values()].filter(r => r.iface && r.internet?.online === true);
        const current = this._settings.get_string('speed-test-interface');
        const style = this._settings.get_string('speed-style');
        const speed = this._speedResult;
        const results = speed?.status === 'done' ? speed.results ?? [] : [];
        const busy = speed?.status === 'testing';
        const box0 = this._indicator?.menu?.box;
        const themeKey = ['np-light', 'np-adwaita'].map(c => box0?.has_style_class_name(c) ? 1 : 0).join('');
        const selected = results.find(r => r.iface === this._gaugeIface) ?? results[0] ?? null;
        const key = JSON.stringify([online.map(r => r.iface), current, busy, results, style, themeKey, this._settings.get_string('speed-unit'),
            selected?.iface, busy ? speed.iface : null]);
        if (key === this._speedPanelKey)
            return;
        this._speedPanelKey = key;
        section.removeAll();
        const pal = this._speedPalette();
        const box = new St.BoxLayout({vertical: true, style_class: 'netpulse-speed-panel', x_expand: true});
        const speedUnit = this._settings.get_string('speed-unit');
        const fmt = v => formatSpeed(v, speedUnit === 'auto' ? 'mbit' : speedUnit).value;
        const unitLabel = resolveSpeedUnit(speedUnit === 'auto' ? 'mbit' : speedUnit).label;
        const pingColor = ms => !Number.isFinite(ms) ? pal.muted : ms < 40 ? pal.good : ms < 100 ? pal.warn : pal.bad;

        if (style === 'compact' || (!selected && !busy)) {
            for (const r of results) {
                const card = new St.BoxLayout({vertical: true, style_class: 'netpulse-speed-result', x_expand: true});
                if (results.length > 1)
                    card.add_child(new St.Label({text: r.iface, style_class: 'netpulse-speed-result-name netpulse-mono'}));
                const grid = new St.BoxLayout({x_expand: true, style_class: 'netpulse-speed-stats'});
                const stat = (value, unit, caption) => {
                    const col = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'netpulse-speed-stat'});
                    const line = new St.BoxLayout({});
                    line.add_child(new St.Label({text: value, style_class: 'netpulse-speed-stat-value netpulse-mono'}));
                    line.add_child(new St.Label({text: ` ${unit}`, style_class: 'netpulse-speed-stat-unit', y_align: Clutter.ActorAlign.END}));
                    col.add_child(line);
                    col.add_child(new St.Label({text: caption, style_class: 'netpulse-speed-stat-caption'}));
                    grid.add_child(col);
                };
                stat(fmt(r.down), unitLabel, 'Download');
                stat(fmt(r.up), unitLabel, 'Upload');
                stat(fmt(r.latency), 'ms', Number.isFinite(r.jitter) ? `Ping · ±${r.jitter.toFixed(1)}` : 'Ping');
                card.add_child(grid);
                if (r.error)
                    card.add_child(new St.Label({text: formatSpeedTestError(r.error), style_class: 'netpulse-speed-result-error'}));
                box.add_child(card);
            }
        } else {
            const google = style === 'google';
            const head = new St.BoxLayout({x_expand: true, style_class: 'netpulse-speed-dial-head'});
            const nameOf = r => `${this._networkResults.get(r.iface)?.kind ?? ''} · ${r.iface}`.replace(/^ · /, '');
            const busyIface = String(speed.iface ?? '').split(' · ').slice(1).join(' · ').replace(/ \(\d+\/\d+\)$/, '');
            head.add_child(new St.Label({text: selected ? nameOf(selected) : (this._networkResults.get(busyIface)?.kind ? `${this._networkResults.get(busyIface).kind} · ${busyIface}` : busyIface),
                x_expand: true, style_class: 'netpulse-speed-result-name'}));
            if (selected) {
                const ping = new St.Label({text: Number.isFinite(selected.latency) ? `${selected.latency.toFixed(1)} ms` : '—',
                    style_class: 'netpulse-mono'});
                ping.set_style(`color: ${pingColor(selected.latency)}; font-size: 12px;`);
                head.add_child(ping);
            }
            box.add_child(head);
            if (!busy)
                this._dial = {mbps: selected?.down ?? null, phase: 'download', status: 'Test complete'};
            const area = new St.DrawingArea({width: 230, height: 192, x_align: Clutter.ActorAlign.CENTER});
            area.connect('repaint', () => this._drawSpeedDial(area, style, this._dial, pal));
            this._dialArea = area;
            box.add_child(area);
            const foot = new St.BoxLayout({x_expand: true, style_class: 'netpulse-speed-foot'});
            const cell = (caption, first) => {
                const col = new St.BoxLayout({vertical: true, x_expand: true, style_class: `netpulse-speed-foot-cell${first ? ' first' : ''}`});
                const v = new St.Label({text: '—', x_align: Clutter.ActorAlign.CENTER, style_class: 'netpulse-speed-foot-value netpulse-mono'});
                col.add_child(v);
                col.add_child(new St.Label({text: caption, x_align: Clutter.ActorAlign.CENTER, style_class: 'netpulse-speed-stat-caption'}));
                foot.add_child(col);
                return v;
            };
            const downLabel = cell(`${unitLabel} download`, true);
            const upLabel = cell(`${unitLabel} upload`, false);
            if (busy) {
                this._footDown = downLabel;
                this._footUp = upLabel;
                this._refreshDialFooter();
            } else {
                this._footDown = this._footUp = null;
                downLabel.text = fmt(selected?.down);
                upLabel.text = fmt(selected?.up);
            }
            box.add_child(foot);
            if (selected?.error)
                box.add_child(new St.Label({text: formatSpeedTestError(selected.error), style_class: 'netpulse-speed-result-error'}));
            if (results.length > 1) {
                const list = new St.BoxLayout({vertical: true, style_class: 'netpulse-speed-rows', x_expand: true});
                for (const r of results) {
                    const row = new St.Button({style_class: `netpulse-speed-row-item${r === selected ? ' active' : ''}`,
                        can_focus: true, x_expand: true});
                    const line = new St.BoxLayout({x_expand: true});
                    line.add_child(new St.Label({text: r.iface, x_expand: true, style_class: 'netpulse-mono'}));
                    line.add_child(new St.Label({text: `↓ ${fmt(r.down)}   ↑ ${fmt(r.up)} ${unitLabel}   `, style_class: 'netpulse-mono netpulse-speed-row-values'}));
                    const rowPing = new St.Label({text: Number.isFinite(r.latency) ? `${Math.round(r.latency)} ms` : '—', style_class: 'netpulse-mono'});
                    rowPing.set_style(`color: ${pingColor(r.latency)};`);
                    line.add_child(rowPing);
                    row.set_child(line);
                    row.connect('clicked', () => {
                        this._gaugeIface = r.iface;
                        this._updateSpeedPanel();
                    });
                    list.add_child(row);
                }
                box.add_child(list);
            }
        }

        if (box.get_n_children() > 0)
            section.addMenuItem(this._holder(box));
    }

    // Fewer streams on metered links: a quarter of the data.
    _speedStreams() {
        return this._speedMetered ? 1 : 4;
    }

    // Mb/s over the time bytes were moving, excluding process start, DNS and TLS setup.
    _transferRate(total, timings, fallbackSeconds) {
        const starts = timings.map(t => t.start).filter(Number.isFinite);
        const ends = timings.map(t => t.end).filter(Number.isFinite);
        const window = starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : 0;
        return (total * 8) / (window > 0 ? window : fallbackSeconds) / 1e6;
    }

    // curl --interface uses SO_BINDTODEVICE, so the download really leaves via
    // the chosen link (binding only a source IP does not).
    // The configured URL is tried first; if the server refuses (429 busy,
    // 403, 5xx) we fall back to other public test files instead of failing.
    async _speedRunCurl(iface, uri, preferIpv6, cancellable) {
        const candidates = [uri, 'https://proof.ovh.net/files/100Mb.dat'];
        let lastError = null;
        for (const candidate of candidates) {
            try {
                return await this._speedRunCurlOnce(iface, candidate, preferIpv6, cancellable);
            } catch (e) {
                lastError = e;
                if (cancellable.is_cancelled() || !/HTTP|busy|denied|not found|empty|failed/i.test(e.message))
                    throw e;
            }
        }
        throw lastError;
    }

    // On a fast link one request per stream ends before reaching full speed, so
    // measure again with more requests over the same connections (not on metered links).
    async _speedRunCurlOnce(iface, uri, preferIpv6, cancellable) {
        const first = await this._speedDownloadRound(iface, uri, preferIpv6, cancellable, 1);
        const repeats = this._speedRepeats(first.seconds);
        if (repeats === 1)
            return first.mbps;
        try {
            return (await this._speedDownloadRound(iface, uri, preferIpv6, cancellable, repeats)).mbps;
        } catch (e) {
            if (cancellable.is_cancelled())
                throw e;
            return first.mbps;
        }
    }

    _speedRepeats(seconds) {
        if (this._speedMetered || !(seconds > 0) || seconds >= 3)
            return 1;
        return Math.min(3, Math.ceil(3 / seconds));
    }

    async _speedDownloadRound(iface, uri, preferIpv6, cancellable, repeats) {
        // Several parallel, time-boxed streams: one short stream cannot fill a fast link.
        const STREAMS = this._speedStreams();
        const procs = [];
        const runs = [];
        for (let i = 0; i < STREAMS; i++) {
            const args = ['curl', '-sS', '-L', '--connect-timeout', '4', '-m', '10', '--interface', iface,
                '-w', '%{http_code} %{size_download} %{time_pretransfer} %{time_total}\\n'];
            for (let n = 0; n < repeats; n++)
                args.push('-o', '/dev/null', uri);
            if (preferIpv6 !== null)
                args.splice(1, 0, preferIpv6 ? '-6' : '-4');
            const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            procs.push(proc);
            runs.push(new Promise((resolve, reject) => {
                proc.communicate_utf8_async(null, cancellable, (p, result) => {
                    try {
                        const [, stdout, stderr] = p.communicate_utf8_finish(result);
                        resolve({proc: p, out: stdout ?? '', err: stderr ?? ''});
                    } catch (error) {
                        reject(error);
                    }
                });
            }));
        }
        this._speedProcs = procs;
        const started = GLib.get_monotonic_time();
        const results = await Promise.all(runs);
        const elapsed = Math.max((GLib.get_monotonic_time() - started) / 1e6, 0.001);
        this._speedProcs = null;
        let total = 0;
        let firstError = null;
        let rate = 0;
        let seconds = 0;
        for (const {proc, out, err} of results) {
            let bytes = 0;
            let busy = 0;
            // One line per request; each time is relative to its own request.
            for (const line of out.trim().split('\n')) {
                const [code, size, start, end] = line.split(' ').map(Number);
                const httpError = speedTestHttpError(code);
                // Exit 28 = hit the 10 s cap, which is expected on fast links.
                if (httpError)
                    firstError ??= httpError;
                else if (proc.get_successful() || proc.get_exit_status() === 28) {
                    bytes += size || 0;
                    busy += end > start ? end - start : 0;
                } else
                    firstError ??= (err.trim().split('\n').pop() || 'Download failed').slice(0, 80);
            }
            total += bytes;
            rate += (bytes * 8) / (busy > 0 ? busy : elapsed) / 1e6;
            seconds = Math.max(seconds, busy);
        }
        if (!(total > 0))
            throw new Error(firstError || 'Test server returned an empty file');
        return {mbps: rate, seconds};
    }

    // The interface's own address (for binding by source IP when binding by device name gets no reply).
    _ifaceAddress(iface, preferIpv6) {
        const result = [...this._networkResults.values()].find(r => r.iface === iface);
        const addresses = result?.addresses ?? [];
        const wantV6 = preferIpv6 === true;
        return (addresses.find(a => a.ipv6 === wantV6) ?? addresses.find(a => !a.ipv6))?.address ?? null;
    }

    // Binding to the device name (SO_BINDTODEVICE) is preferred because it really uses that link.
    // On hosts where two interfaces share a subnet (ARP flux) replies can arrive on the other
    // card and the test times out, so fall back to binding the interface's IP address.
    async _withBind(iface, preferIpv6, run) {
        const ip = this._ifaceAddress(iface, preferIpv6);
        this._ipBindUntil ??= new Map();
        if (ip && (this._ipBindUntil.get(iface) ?? 0) > Date.now()) {
            this._markIpBound();
            return await run(ip);
        }
        try {
            return await run(iface);
        } catch (e) {
            if (!ip || this._destroyed || !/HTTP 0|timed out|timeout|connect|No ping reply|failed|empty/i.test(e.message))
                throw e;
            try {
                this._markIpBound();
                const value = await run(ip);
                this._ipBindUntil.set(iface, Date.now() + 10 * 60_000);
                return value;
            } catch (_second) {
                throw e;
            }
        }
    }

    // When binding by IP, replies may arrive on another card (ARP flux), so the live
    // dial must count every interface instead of only the tested one.
    _markIpBound() {
        if (this._speedPhase && !this._speedPhase.viaIp) {
            this._speedPhase.viaIp = true;
            this._speedLast = null;
        }
    }

    async _speedRunPing(iface, host, cancellable) {
        const proc = Gio.Subprocess.new(['ping', '-n', '-q', '-c', '5', '-i', '0.2', '-W', '2', '-I', iface, host],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        this._speedProcs = [proc];
        const out = await new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, cancellable, (p, result) => {
                try { resolve(p.communicate_utf8_finish(result)[1] ?? ''); } catch (error) { reject(error); }
            });
        });
        this._speedProcs = null;
        const match = /= ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+) ms/.exec(out);
        if (!match)
            throw new Error('No ping reply');
        return {avg: parseFloat(match[2]), jitter: parseFloat(match[4])};
    }

    async _speedRunUpload(iface, uri, preferIpv6, cancellable) {
        const STREAMS = this._speedStreams();
        const file = GLib.build_filenamev([GLib.get_user_cache_dir(), 'netpulse-upload.bin']);
        if (!GLib.file_test(file, GLib.FileTest.EXISTS)) {
            await new Promise((resolve, reject) => {
                Gio.File.new_for_path(file).replace_contents_bytes_async(
                    new GLib.Bytes(new Uint8Array(8 * 1000 * 1000)), null, false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable, (f, result) => {
                        try { f.replace_contents_finish(result); resolve(); } catch (error) { reject(error); }
                    });
            });
        }
        const runs = [];
        const procs = [];
        for (let i = 0; i < STREAMS; i++) {
            const args = ['curl', '-sS', '-o', '/dev/null', '--connect-timeout', '4', '-m', '8', '--interface', iface,
                '--data-binary', `@${file}`, '-w', '%{http_code} %{size_upload} %{time_pretransfer} %{time_total}', uri];
            if (preferIpv6 !== null)
                args.splice(1, 0, preferIpv6 ? '-6' : '-4');
            const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            procs.push(proc);
            runs.push(new Promise((resolve, reject) => {
                proc.communicate_utf8_async(null, cancellable, (p, result) => {
                    try {
                        const [, stdout, stderr] = p.communicate_utf8_finish(result);
                        resolve({proc: p, out: stdout ?? '', err: stderr ?? ''});
                    } catch (error) { reject(error); }
                });
            }));
        }
        this._speedProcs = procs;
        const started = GLib.get_monotonic_time();
        const finished = Promise.all(runs);
        const [sentBefore, results] = await Promise.all([this._sentBytes(iface), finished]);
        const elapsed = Math.max((GLib.get_monotonic_time() - started) / 1e6, 0.001);
        const sentAfter = await this._sentBytes(iface);
        this._speedProcs = null;
        let total = 0;
        let timedOut = false;
        const timings = [];
        let firstError = null;
        for (const {proc, out, err} of results) {
            const [code, size, start, end] = out.trim().split(' ').map(Number);
            timedOut ||= !proc.get_successful() && proc.get_exit_status() === 28;
            if (code >= 400)
                firstError ??= `Upload rejected (HTTP ${code})`;
            else if (proc.get_successful() || proc.get_exit_status() === 28) {
                total += size || 0;
                timings.push({start, end});
            } else
                firstError ??= (err.trim().split('\n').pop() || 'Upload failed').slice(0, 80);
        }
        if (!(total > 0))
            throw new Error(firstError || 'Upload failed');
        const mbps = this._transferRate(total, timings, elapsed);
        // A cut-off upload counts bytes still waiting in socket buffers, so cap it
        // at what the interface really sent.
        if (timedOut && sentBefore !== null && sentAfter > sentBefore)
            return Math.min(mbps, ((sentAfter - sentBefore) * 8) / elapsed / 1e6);
        return mbps;
    }

    async _sentBytes(iface) {
        try {
            const counters = parseProcNetDev(await readProcText('/proc/net/dev')).get(iface);
            return counters ? Number(counters.txBytes) : null;
        } catch (_) {
            return null;
        }
    }

    async _speedTestImpl() {
        if (this._speedResult?.status === 'testing' || this._destroyed)
            return;
        const generation = this._lifecycleGeneration;
        const isCurrent = () => !this._destroyed && generation === this._lifecycleGeneration;
        if (this._overallState() === 'offline') {
            this._speedResult = {status: 'offline'};
            this._render();
            return;
        }
        this._speedResult = {status: 'testing', progress: 0.02};
        this._render();
        const cancellable = new Gio.Cancellable();
        const cancellableSet = this._cancellables;
        cancellableSet.add(cancellable);
        try {
            const uri = this._settings.get_string('speed-test-url');
            const parsedUri = GLib.Uri.parse(uri, GLib.UriFlags.NONE);
            if (!['http', 'https'].includes(parsedUri.get_scheme()))
                throw new Error('Enter a valid HTTP or HTTPS download URL');
            const remoteAddress = Gio.InetAddress.new_from_string(parsedUri.get_host() ?? '');
            const internetTarget = Gio.InetAddress.new_from_string(this._settings.get_string('internet-host').trim());
            const preferIpv6 = remoteAddress
                ? remoteAddress.get_family() === Gio.SocketFamily.IPV6
                : internetTarget ? internetTarget.get_family() === Gio.SocketFamily.IPV6 : null;
            const results = [...this._networkResults.values()];
            const chosen = this._settings.get_string('speed-test-interface');
            const online = results.filter(r => r.iface && r.internet?.online === true).map(r => r.iface);
            let ifaces;
            if (chosen === 'all') {
                ifaces = online;
            } else if (chosen) {
                if (!online.includes(chosen))
                    throw new Error(`${chosen} has no internet`);
                ifaces = [chosen];
            } else {
                const source = selectSpeedTestSource(results, preferIpv6);
                ifaces = source ? [source.iface] : [];
            }
            if (!ifaces.length)
                throw new Error('No interface with internet');
            const multi = chosen === 'all';
            const measured = [];
            for (let i = 0; i < ifaces.length; i++) {
                const iface = ifaces[i];
                const label = multi ? `${iface} (${i + 1}/${ifaces.length})` : iface;
                const entry = {iface, down: null, up: null, latency: null, jitter: null};
                this._liveEntry = entry;
                this._speedMetered = results.find(r => r.iface === iface)?.metered === true;
                let phaseNo = 0;
                const phase = async (name, fn) => {
                    this._speedResult = {status: 'testing', progress: 0.02, iface: `${name} · ${label}`};
                    this._speedPhase = {name, iface, index: i * 3 + phaseNo++, count: ifaces.length * 3,
                        start: GLib.get_monotonic_time() / 1e6, duration: name === 'Latency' ? 1.5 : name === 'Download' ? 10 : 8};
                    this._speedLast = null;
                    this._render();
                    this._speedIndeterminate = true;
                    this._scheduleSpeedProgress();
                    try {
                        await fn();
                    } catch (e) {
                        if (!isCurrent())
                            throw e;
                        logError(e, `NetPulse speed test ${name} failed on ${iface}`);
                        entry.error ??= e.message;
                    }
                    this._clearSpeedProgressTimer();
                    if (!isCurrent())
                        throw new Error('cancelled');
                };
                await phase('Latency', async () => {
                    const ping = await this._withBind(iface, preferIpv6, bind => this._speedRunPing(bind, this._settings.get_string('internet-host').trim(), cancellable));
                    entry.latency = ping.avg;
                    entry.jitter = ping.jitter;
                });
                await phase('Download', async () => {
                    entry.down = await this._withBind(iface, preferIpv6, bind => this._speedRunCurl(bind, uri, preferIpv6, cancellable));
                });
                await phase('Upload', async () => {
                    entry.up = await this._withBind(iface, preferIpv6, bind => this._speedRunUpload(bind, this._settings.get_string('speed-test-upload-url'), preferIpv6, cancellable));
                });
                // A single-link run still fails loudly when nothing at all worked.
                if (!multi && entry.down === null && entry.up === null && entry.latency === null)
                    throw new Error(entry.error ?? 'Speed test failed');
                measured.push(entry);
            }
            const mbps = measured[0].down ?? 0;
            this._speedPhase = null;
            this._liveEntry = null;
            const source = {iface: ifaces[0]};
            this._speedIndeterminate = false;
            this._speedResult = {...this._speedResult, progress: 1};
            this._updateDock();
            await new Promise(resolve => {
                const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                    this._speedPause = null;
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
                this._speedPause = {id, resolve};
            });
            if (isCurrent())
                this._speedResult = {status: 'done', mbps, iface: source.iface, results: measured};
            if (isCurrent())
                this._saveSpeedHistory(measured);
        } catch (e) {
            if (isCurrent()) {
                this._speedResult = {status: 'failed', error: e.message};
                logError(e, 'NetPulse speed test failed');
            }
        } finally {
            for (const p of this._speedProcs ?? [])
                p.force_exit();
            this._speedProcs = null;
            try {
                Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(), 'netpulse-upload.bin'])).delete(null);
            } catch (_) { /* never created */ }
            cancellableSet.delete(cancellable);
            if (isCurrent()) {
                this._clearSpeedProgressTimer();
                this._render();
            }
        }
    }

    _onSettingsChanged(key) {
        if (key === 'history-clear-token') {
            this._historyBuckets = new Map();
            this._unsavedBuckets = new Map();
            this._historyLoadFailed = false;
            // A load still in flight must not bring the cleared rows back.
            this._historyLoadGeneration = (this._historyLoadGeneration ?? 0) + 1;
            this._historyLoading = false;
            if (this._settings.get_boolean('history-enabled')) {
                try { this._saveTrafficHistory(); }
                catch (error) { this._logHistoryError(error); }
            }
            this._renderTrafficHistory();
            return;
        }
        if (key === 'sound-alerts' && !this._settings.get_boolean('sound-alerts'))
            this._stopSound();
        if (key === 'indicator-position')
            this._createIndicator();
        else if (key.startsWith('indicator-'))
            this._updateLabel();
        if (['skin', 'color-scheme'].includes(key))
            this._applySkin();
        if (['skin', 'color-scheme', 'speed-style', 'speed-unit'].includes(key)) {
            this._render();
            this._speedPanelKey = '';
            this._updateSpeedPanel();
        }
        if (key === 'interval-seconds')
            this._restartTimer();
        if (key === 'traffic-visible' || key === 'traffic-interval-seconds' || key === 'history-enabled')
            this._configureTrafficMonitor();
        else if (key.startsWith('traffic-'))
            this._updateLabel();
        if (key === 'history-enabled') {
            if (this._settings.get_boolean('history-enabled'))
                this._loadTrafficHistory();
            else {
                try { this._saveTrafficHistory(true); }
                catch (error) { this._logHistoryError(error); }
                this._renderTrafficHistory();
            }
        }
        if (key === 'history-retention-days' && this._settings.get_boolean('history-enabled')) {
            this._historyBuckets = pruneTrafficHistory(this._historyBuckets, Date.now(),
                this._settings.get_uint('history-retention-days'));
            try { this._saveTrafficHistory(true); }
            catch (error) { this._logHistoryError(error); }
            this._renderTrafficHistory();
        }
        if (key === 'history-timezone' && this._settings.get_boolean('history-enabled')) {
            try { this._saveTrafficHistory(true); }
            catch (error) { this._logHistoryError(error); }
            this._loadTrafficHistory();
        }
        if (key === 'network-interface' || key === 'router-use-gateway' ||
            key === 'router-host' || key === 'router-port' ||
            key === 'internet-host' || key === 'internet-port' ||
            key === 'failure-threshold')
            this._scheduleCheck();
    }

    _applySkin() {
        const g = this._settings;
        const menu = this._indicator?.menu;
        if (!g || !menu)
            return;
        const skin = ['yaru', 'adwaita'].includes(g.get_string('skin')) ? g.get_string('skin') : 'yaru';
        const box = menu.box;
        const actor = menu.actor;
        for (const w of [box, actor]) {
            for (const c of w.get_style_class_name()?.split(' ') ?? []) {
                if (['np-yaru', 'np-adwaita', 'np-light', 'np-dark'].includes(c))
                    w.remove_style_class_name(c);
            }
        }
        const schemeSetting = g.get_string('color-scheme');
        let isDark = schemeSetting !== 'light';
        if (schemeSetting === 'system') {
            try {
                isDark = this._systemSettings?.get_string('color-scheme') !== 'prefer-light';
            } catch (_e) {
                isDark = true;
            }
        }
        for (const w of [box, actor]) {
            w.add_style_class_name(`np-${skin}`);
            w.add_style_class_name(isDark ? 'np-dark' : 'np-light');
        }
        box.add_style_class_name('netpulse-box');
        actor.set_style(null);
        if (this._openId && this._openMenu) {
            try {
                this._openMenu.disconnect(this._openId);
            } catch (_e) { /* menu already destroyed */ }
        }
        this._openMenu = menu;
        this._openId = menu.connect('open-state-changed', (_m, open) => {
            this._menuOpen = open;
            if (!open) {
                // Interface details are only shown when tapped; never remembered.
                this._expandedInterface = null;
                this._historyOpen = false;
                this._historyConfirm = false;
                this._speedPicker.actor.visible = false;
                // A speed test is a point-in-time measurement: don't show a stale
                // result next time (a test still running keeps going).
                if (this._speedResult && this._speedResult.status !== 'testing') {
                    this._speedResult = null;
                    this._speedPanelKey = '';
                }
                this._applyViews();
            }
            // Freeze the top-bar button width while the menu is open so the
            // popup stays put when latency/traffic text changes length.
            if (this._indicator)
                this._indicator.set_width(open ? Math.ceil(this._indicator.width) : -1);
            if (open) {
                this._render();
                this._renderTrafficHistory();
                this._updateDockUnsafe();
            }
            this._updateHeaderStatus();
        });
    }

    _restartTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            this._settings.get_uint('interval-seconds'), () => {
                if (!this._running)
                    this._check();
                return this._destroyed ? GLib.SOURCE_REMOVE : GLib.SOURCE_CONTINUE;
            });
    }

    disable() {
        this._destroyed = true;
        if (this._historyRenderSource) {
            GLib.source_remove(this._historyRenderSource);
            this._historyRenderSource = 0;
        }
        this._stopSound();
        this._lifecycleGeneration = (this._lifecycleGeneration ?? 0) + 1;
        if (this._settings?.get_boolean('history-enabled')) {
            try { this._saveTrafficHistory(true); }
            catch (error) { this._logHistoryError(error); }
        }
        if (this._trafficTimer) {
            GLib.source_remove(this._trafficTimer);
            this._trafficTimer = 0;
        }
        if (this._offlineClockTimer) {
            GLib.source_remove(this._offlineClockTimer);
            this._offlineClockTimer = 0;
        }
        this._clearSpeedProgressTimer();
        if (this._speedPause) {
            GLib.source_remove(this._speedPause.id);
            this._speedPause.resolve();
            this._speedPause = null;
        }
        this._stopSpins();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        if (this._checkSource)
            GLib.source_remove(this._checkSource);
        this._checkSource = 0;
        if (this._settingsChanged)
            this._settings.disconnect(this._settingsChanged);
        this._settingsChanged = 0;
        for (const cancellable of this._cancellables)
            cancellable.cancel();
        this._cancellables.clear();
        for (const cancellable of this._probeCancellables)
            cancellable.cancel();
        this._probeCancellables.clear();
        for (const [device, ids] of this._deviceSignals) {
            for (const id of ids)
                GObject.signal_handler_disconnect(device, id);
        }
        this._deviceSignals.clear();
        if (this._nmSignals) {
            for (const id of this._nmSignals)
                if (this._nmClient)
                    GObject.signal_handler_disconnect(this._nmClient, id);
        }
        this._nmSignals = null;
        for (const p of this._speedProcs ?? [])
            p.force_exit();
        this._indicator?.destroy();
        this._indicator = null;
        this._dialArea = null;
        this._historySection = null;
        this._indicatorContent = null;
        this._indicatorDot = null;
        this._indicatorLatency = null;
        this._indicatorText = null;
        this._measureFill = null;
        this._pillRx = null;
        this._pillTx = null;
        this._speedAction = null;
        this._speedCap = null;
        this._speedCapIcon = null;
        this._speedChoices = null;
        this._speedIcon = null;
        this._speedPicker = null;
        this._speedTitle = null;
        this._statusSection = null;
        this._summary = null;
        this._summaryTime = null;
        this._summaryTitle = null;
        this._topRefreshIcon = null;
        this._trafficLabel = null;
        this._trafficPill = null;
        this._trafficPillRxIcon = null;
        this._trafficPillTxIcon = null;
        this._speedCard = this._speedItem = this._topItem = null;
        this._menuOpen = false;
        this._footDown = this._footUp = null;
        this._historyLive = null;
        this._speedProgressBusy = false;
        this._historyLoadGeneration = (this._historyLoadGeneration ?? 0) + 1;
        this._historyLoading = false;
        this._trafficEpoch = (this._trafficEpoch ?? 0) + 1;
        this._settings = null;
        if (this._systemSettings && this._systemSchemeChanged)
            this._systemSettings.disconnect(this._systemSchemeChanged);
        this._systemSettings = null;
        this._systemSchemeChanged = 0;
        if (this._openId && this._openMenu) {
            try {
                this._openMenu.disconnect(this._openId);
            } catch (_e) { /* menu already destroyed */ }
        }
        this._openId = 0;
        this._openMenu = null;
    }
}
