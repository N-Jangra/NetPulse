#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
for command in dbus-run-session gnome-shell rg timeout; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "Missing required command for the Shell layout smoke test: $command" >&2
        exit 2
    fi
done

QA_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/netpulse-shell-layout.XXXXXX")"
trap 'rm -rf "$QA_ROOT"' EXIT
mkdir -p "$QA_ROOT/data" "$QA_ROOT/config" "$QA_ROOT/cache" "$QA_ROOT/runtime" \
    "$QA_ROOT/data/gnome-shell/extensions/netpulse-height-qa@local"
chmod 700 "$QA_ROOT/runtime"

export XDG_DATA_HOME="$QA_ROOT/data"
export XDG_CONFIG_HOME="$QA_ROOT/config"
export XDG_CACHE_HOME="$QA_ROOT/cache"
export XDG_RUNTIME_DIR="$QA_ROOT/runtime"
export DCONF_PROFILE="$QA_ROOT/config/dconf-profile"
export GSETTINGS_SCHEMA_DIR=/usr/share/glib-2.0/schemas
printf 'user-db:qa\n' > "$DCONF_PROFILE"

"$ROOT/scripts/install.sh" >/dev/null
PROBE_DIR="$XDG_DATA_HOME/gnome-shell/extensions/netpulse-height-qa@local"
cat > "$PROBE_DIR/metadata.json" <<'JSON'
{"uuid":"netpulse-height-qa@local","name":"NetPulse layout smoke test","description":"Temporary layout measurement","shell-version":["45","46","50"]}
JSON
cat > "$PROBE_DIR/extension.js" <<'JS'
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GLib from 'gi://GLib';
import St from 'gi://St';

export default class NetPulseLayoutSmoke extends Extension {
    enable() {
        this._openTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            let indicator = Main.panel.statusArea['netpulse@n-jangra.github.io'];
            if (!indicator) {
                log('NETPULSE_LAYOUT_SMOKE: extension did not load');
                return GLib.SOURCE_REMOVE;
            }
            indicator.menu.open();
            log(`NETPULSE_LAYOUT_SMOKE: popup-width=${indicator.menu.box.width}`);
            const extensionPath = GLib.build_filenamev([
                GLib.get_user_data_dir(), 'gnome-shell', 'extensions',
                'netpulse@n-jangra.github.io', 'extension.js',
            ]);
            const extension = Extension.lookupByURL(`file://${extensionPath}`);
            if (!extension) {
                log('NETPULSE_LAYOUT_SMOKE: extension instance was not found');
                return GLib.SOURCE_REMOVE;
            }
            const walk = actor => [actor, ...(actor.get_children?.() ?? []).flatMap(walk)];
            const menuHeader = walk(extension?._topItem?.actor ?? global.stage);
            const menuHeaderButtons = menuHeader.filter(actor => actor instanceof St.Button);
            const menuHeaderNoDuplicateLatency = menuHeaderButtons.length === 3 &&
                !menuHeader.some(actor => (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-top-pill'));
            log(`NETPULSE_LAYOUT_SMOKE: duplicate-header-latency-removed=${menuHeaderNoDuplicateLatency}`);
            const originalClient = extension._nmClient;
            extension._nmClient = null;
            const fallbackInterfaces = extension._getInterfaces();
            extension._nmClient = originalClient;
            const fallbackWorks = fallbackInterfaces.length === 1 &&
                fallbackInterfaces[0].id === 'default' && fallbackInterfaces[0].kind === 'Default route';
            log(`NETPULSE_LAYOUT_SMOKE: no-networkmanager-fallback=${fallbackWorks}`);
            extension._networkResults = new Map([['qa-wifi', {
                id: 'qa-wifi', iface: 'wlan0', kind: 'Wi-Fi', label: 'Wi-Fi',
                icon: 'network-wireless-symbolic',
                addresses: [{address: '192.0.2.10', ipv6: false}],
                router: {online: true, latency: 1},
                internet: {online: true, latency: 15},
            }]]);
            extension._expandedInterface = 'qa-wifi';
            extension._render();
            const settings = extension.getSettings();
            const originalSkin = settings.get_string('skin');
            const originalScheme = settings.get_string('color-scheme');
            const appliedModes = [];
            for (const [skin, scheme] of [
                ['yaru', 'dark'], ['yaru', 'light'],
                ['adwaita', 'dark'], ['adwaita', 'light'],
            ]) {
                settings.set_string('skin', skin);
                settings.set_string('color-scheme', scheme);
                extension._applySkin();
                const classes = new Set([
                    ...indicator.menu.box.get_style_class_name().split(' '),
                    ...indicator.menu.actor.get_style_class_name().split(' '),
                ]);
                if (classes.has(`np-${skin}`) && classes.has(`np-${scheme}`))
                    appliedModes.push(`${skin}-${scheme}`);
            }
            settings.set_string('skin', originalSkin);
            settings.set_string('color-scheme', originalScheme);
            extension._applySkin();
            log(`NETPULSE_LAYOUT_SMOKE: theme-modes=${appliedModes.join(',')}`);
            const originalHistoryEnabled = settings.get_boolean('history-enabled');
            const originalHistory = extension._historyBuckets;
            settings.set_boolean('history-enabled', true);
            const currentHour = new Date();
            currentHour.setMinutes(0, 0, 0);
            extension._historyBuckets = new Map([[String(currentHour.getTime()), {
                hourStart: currentHour.getTime(), rxBytes: 638_700_000, txBytes: 88_700_000,
            }]]);
            extension._renderTrafficHistory();
            const pillValues = [extension._pillRx.text, extension._pillTx.text];
            const historyTotalOnly = extension._trafficPill.visible &&
                pillValues[0] === '638.7 MB' && pillValues[1] === '88.7 MB' &&
                extension._historySection.actor.get_children().length === 0;
            log(`NETPULSE_LAYOUT_SMOKE: history-total-only=${historyTotalOnly} items=${pillValues.length}`);
            extension._historyBuckets = originalHistory;
            settings.set_boolean('history-enabled', originalHistoryEnabled);
            extension._renderTrafficHistory();
            settings.set_boolean('traffic-visible', true);
            settings.set_string('traffic-direction', 'both');
            settings.set_string('traffic-presentation', 'both');
            settings.set_string('traffic-units', 'KB/s');
            extension._trafficRates = {rxBytesPerSecond: 12_345_678_000, txBytesPerSecond: 4_567_890_000};
            extension._updateLabel();
            const trafficLabel = extension._trafficLabel;
            const trafficPreferredWidth = trafficLabel.get_preferred_width(-1)[1];
            const trafficSpoken = trafficLabel.accessible_name ===
                'Incoming 12345678 kilobytes per second; Outgoing 4567890 kilobytes per second';
            log(`NETPULSE_LAYOUT_SMOKE: traffic-label-bounded=${trafficPreferredWidth <= 180} width=${trafficPreferredWidth} spoken=${trafficSpoken} name=${trafficLabel.accessible_name}`);
            const originalIndicatorText = settings.get_string('indicator-text');
            const originalIndicatorFontSize = settings.get_uint('indicator-font-size');
            settings.set_string('indicator-text', 'A long custom network status label');
            settings.set_uint('indicator-font-size', 24);
            extension._updateLabel();
            const statusTextWidth = extension._indicatorText.get_preferred_width(-1)[1];
            log(`NETPULSE_LAYOUT_SMOKE: status-label-bounded=${statusTextWidth <= 100} width=${statusTextWidth}`);
            settings.set_string('indicator-text', originalIndicatorText);
            settings.set_uint('indicator-font-size', originalIndicatorFontSize);
            extension._updateLabel();
            const ifaceItem = walk(global.stage).find(actor =>
                (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-iface'));
            const drawer = walk(ifaceItem ?? global.stage).find(actor =>
                (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-drawer'));
            const drawerActors = walk(drawer ?? global.stage);
            const detailLabels = new Set(drawerActors.map(actor => actor.text).filter(Boolean));
            const interfaceButtons = walk(ifaceItem ?? global.stage).filter(actor => actor instanceof St.Button);
            const readOnlyDetails = interfaceButtons.length === 1 &&
                (interfaceButtons[0].get_style_class_name?.() ?? '').split(' ').includes('netpulse-iface-toggle') &&
                ['Interface', 'Router', 'Internet', 'IPv4', '192.0.2.10'].every(label => detailLabels.has(label));
            log(`NETPULSE_LAYOUT_SMOKE: read-only-details=${readOnlyDetails}`);
            indicator.menu.close();
            const originalPosition = settings.get_string('indicator-position');
            const placementResults = [];
            for (const [placement, boxName, anchorName, offset] of [
                ['before-activities', 'left', 'activities', 0],
                ['after-activities', 'left', 'activities', 1],
                ['before-calendar', 'center', 'dateMenu', 0],
                ['after-calendar', 'center', 'dateMenu', 1],
                ['before-quick-settings', 'right', 'quickSettings', 0],
            ]) {
                settings.set_string('indicator-position', placement);
                indicator = Main.panel.statusArea['netpulse@n-jangra.github.io'];
                const box = boxName === 'left' ? Main.panel._leftBox :
                    boxName === 'center' ? Main.panel._centerBox : Main.panel._rightBox;
                const children = box.get_children();
                const anchor = Main.panel.statusArea[anchorName];
                const directChild = actor => {
                    let child = actor;
                    while (child && child.get_parent?.() !== box)
                        child = child.get_parent?.() ?? null;
                    return child;
                };
                const anchorChild = directChild(anchor);
                const indicatorChild = directChild(indicator);
                const anchorIndex = children.indexOf(anchorChild);
                const actualIndex = children.indexOf(indicatorChild);
                const correctlyPlaced = offset === 0
                    ? actualIndex + 1 === anchorIndex
                    : actualIndex === anchorIndex + 1;
                if (anchorIndex >= 0 && correctlyPlaced)
                    placementResults.push(placement);
            }
            settings.set_string('indicator-position', originalPosition);
            indicator = Main.panel.statusArea['netpulse@n-jangra.github.io'];
            indicator.menu.open();
            log(`NETPULSE_LAYOUT_SMOKE: panel-placements=${placementResults.join(',')}`);
            this._measureTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
                const card = walk(global.stage).find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-card'));
                if (!card) {
                    log('NETPULSE_LAYOUT_SMOKE: speed card was not found');
                    return GLib.SOURCE_REMOVE;
                }
                log(`NETPULSE_LAYOUT_SMOKE: idle=${card.height}`);
                const expectedAccents = [
                    ['yaru', 'dark', [211, 70, 21]],
                    ['yaru', 'light', [217, 72, 22]],
                    ['adwaita', 'dark', [53, 132, 228]],
                    ['adwaita', 'light', [53, 132, 228]],
                ];
                const appliedAccents = [];
                for (const [skin, scheme, expected] of expectedAccents) {
                    settings.set_string('skin', skin);
                    settings.set_string('color-scheme', scheme);
                    extension._applySkin();
                    // A settings change redraws the idle card, so mark it afterwards.
                    card.add_style_class_name('measuring');
                    const color = card.get_theme_node().get_background_color();
                    if ([color.red, color.green, color.blue].every((value, index) => value === expected[index]))
                        appliedAccents.push(`${skin}-${scheme}`);
                }
                settings.set_string('skin', originalSkin);
                settings.set_string('color-scheme', originalScheme);
                extension._applySkin();
                log(`NETPULSE_LAYOUT_SMOKE: measuring-accents=${appliedAccents.join(',')}`);
                card.add_style_class_name('measuring');
                const actors = walk(card);
                const title = actors.find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-title'));
                const status = actors.find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-status'));
                const fill = actors.find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-progress'));
                const progressLayer = actors.find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-progress-layer'));
                const speedRow = actors.find(actor =>
                    (actor.get_style_class_name?.() ?? '').split(' ').includes('netpulse-speed-row'));
                const speedChildren = progressLayer?.get_parent()?.get_children() ?? [];
                const fillIsBehindControls = speedChildren.indexOf(progressLayer) >= 0 &&
                    speedChildren.indexOf(progressLayer) < speedChildren.indexOf(speedRow);
                log(`NETPULSE_LAYOUT_SMOKE: speed-fill-behind-controls=${fillIsBehindControls}`);
                extension._speedResult = {status: 'testing', progress: 0.1, iface: 'Download · enp8s0'};
                extension._render();
                const loadingCopy = title?.text === 'Running speed test…' &&
                    status?.text === 'enp8s0 · Download (10%)';
                const refreshSpins = extension._speedCapIcon._netpulseSpinning === true &&
                    (extension._speedCapIcon._netpulseTransition || extension._speedCapIcon._netpulseSpinScheduled);
                log(`NETPULSE_LAYOUT_SMOKE: speed-loading-copy=${loadingCopy}`);
                log(`NETPULSE_LAYOUT_SMOKE: speed-refresh-spins=${Boolean(refreshSpins)}`);
                extension._speedPhase = {name: 'Latency', index: 0, count: 1, iface: 'enp8s0',
                    start: GLib.get_monotonic_time() / 1e6 - 10, duration: 1.5};
                extension._scheduleSpeedProgress();
                this._settleTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
                    log(`NETPULSE_LAYOUT_SMOKE: measuring=${card.height}`);
                    log(`NETPULSE_LAYOUT_SMOKE: speed-progress=${extension._speedResult.progress}`);
                    extension._clearSpeedProgressTimer();
                    extension._speedResult = {status: 'done', mbps: 42.0, iface: 'enp8s0'};
                    extension._updateDock();
                    const originalResults = extension._networkResults;
                    extension._networkResults = new Map([['qa-offline', {
                        id: 'qa-offline', iface: 'eth0', kind: 'Wired', label: 'Wired',
                        icon: 'network-wired-symbolic', addresses: [],
                        router: {online: false, latency: null}, internet: {online: false},
                    }]]);
                    extension._speedResult = null;
                    void extension._speedTest();
                    log(`NETPULSE_LAYOUT_SMOKE: speed-offline=${extension._speedResult?.status} session=${Boolean(extension._http)}`);
                    extension._networkResults = originalResults;
                    extension._speedResult = {status: 'done', mbps: 42.0, iface: 'enp8s0'};
                    extension._updateDock();
                    extension._running = true;
                    extension._offlineSince = Date.now() - 30_000;
                    extension._lastCheckError = null;
                    extension._updateSummary();
                    log(`NETPULSE_LAYOUT_SMOKE: clock-start=${extension._summaryTime.text} active=${Boolean(extension._offlineClockTimer)}`);
                    this._clockTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2400, () => {
                        log(`NETPULSE_LAYOUT_SMOKE: clock-end=${extension._summaryTime.text}`);
                        indicator.menu.close();
                        this._closeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                            log(`NETPULSE_LAYOUT_SMOKE: clock-closed=${Boolean(extension._offlineClockTimer)}`);
                            indicator.menu.open();
                            this._resumeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                                log(`NETPULSE_LAYOUT_SMOKE: clock-resumed=${Boolean(extension._offlineClockTimer)}`);
                                extension._running = false;
                                return GLib.SOURCE_REMOVE;
                            });
                            return GLib.SOURCE_REMOVE;
                        });
                        return GLib.SOURCE_REMOVE;
                    });
                    return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        for (const timer of [this._openTimer, this._measureTimer, this._settleTimer,
            this._clockTimer, this._closeTimer, this._resumeTimer]) {
            if (timer)
                GLib.source_remove(timer);
        }
    }
}
JS

SHELL_LOG="$QA_ROOT/shell.log"
set +e
dbus-run-session -- bash -c '
    set -euo pipefail
    gsettings set org.gnome.shell enabled-extensions "[\"netpulse@n-jangra.github.io\",\"netpulse-height-qa@local\"]"
    timeout --signal=TERM --kill-after=2s 15s gnome-shell --headless --wayland --no-x11 --virtual-monitor=1024x768
' > "$SHELL_LOG" 2>&1
SHELL_STATUS=$?
set -e

if ! rg -q 'NETPULSE_LAYOUT_SMOKE: idle=52' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not report the expected idle height (exit $SHELL_STATUS)." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: popup-width=368' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell popup content did not match the 368px redesign width (exit $SHELL_STATUS)." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: duplicate-header-latency-removed=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "The menu header still duplicates latency or link-count information." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: history-total-only=true items=2' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not render a total-only traffic summary in the menu." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: measuring-accents=yaru-dark,yaru-light,adwaita-dark,adwaita-light' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not render the reference measuring accent colors in both themes." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: no-networkmanager-fallback=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not verify the no-NetworkManager default-route fallback." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: read-only-details=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not verify the expanded interface details remain read-only." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: traffic-label-bounded=true width=[0-9]+ spoken=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not bound the panel traffic label while preserving its full spoken value." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: status-label-bounded=true width=[0-9]+' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not clip the custom status label at the configured maximum width." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: panel-placements=before-activities,after-activities,before-calendar,after-calendar,before-quick-settings' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not place the indicator beside Activities, the calendar, and Quick Settings." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: theme-modes=yaru-dark,yaru-light,adwaita-dark,adwaita-light' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not apply all four theme and color-scheme combinations." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: measuring=52' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not report the expected measuring height (exit $SHELL_STATUS)." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: speed-loading-copy=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not render the expected speed-test loading labels." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: speed-refresh-spins=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not start the refresh animation while measuring." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: speed-fill-behind-controls=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "The speed-test progress fill is not stacked behind its controls." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: speed-progress=0\.9' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "The reference progress fill did not advance to its running-state cap." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: speed-offline=offline session=false' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not verify the immediate offline speed-test result." >&2
    exit 1
fi
if ! rg -q 'NETPULSE_LAYOUT_SMOKE: clock-start=[0-9]+s offline active=true' "$SHELL_LOG" ||
    ! rg -q 'NETPULSE_LAYOUT_SMOKE: clock-end=[0-9]+s offline' "$SHELL_LOG" ||
    ! rg -q 'NETPULSE_LAYOUT_SMOKE: clock-closed=false' "$SHELL_LOG" ||
    ! rg -q 'NETPULSE_LAYOUT_SMOKE: clock-resumed=true' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "Shell did not verify the offline duration clock lifecycle." >&2
    exit 1
fi
CLOCK_START="$(sed -n 's/.*clock-start=\([0-9][0-9]*\)s offline.*/\1/p' "$SHELL_LOG" | head -1)"
CLOCK_END="$(sed -n 's/.*clock-end=\([0-9][0-9]*\)s offline.*/\1/p' "$SHELL_LOG" | head -1)"
if [[ -z "$CLOCK_START" || -z "$CLOCK_END" || "$CLOCK_END" -le "$CLOCK_START" ]]; then
    cat "$SHELL_LOG" >&2
    echo "Offline duration did not advance while the menu was open." >&2
    exit 1
fi
if rg -q 'Gjs-ERROR.*(NetPulse|netpulse@n-jangra.github.io)|JS ERROR.*(NetPulse|netpulse@n-jangra.github.io)' "$SHELL_LOG"; then
    cat "$SHELL_LOG" >&2
    echo "NetPulse raised a JavaScript error during the Shell layout test." >&2
    exit 1
fi
rg 'NETPULSE_LAYOUT_SMOKE:' "$SHELL_LOG"
