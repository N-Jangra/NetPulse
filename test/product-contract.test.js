import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const extensionSource = await readFile(new URL('../extension.js', import.meta.url), 'utf8');
const soundsSource = await readFile(new URL('../lib/sounds.js', import.meta.url), 'utf8');
const preferencesSource = await readFile(new URL('../prefs.js', import.meta.url), 'utf8');
const stylesheetSource = await readFile(new URL('../stylesheet.base.css', import.meta.url), 'utf8');
const generatedStylesheetSource = await readFile(new URL('../stylesheet.css', import.meta.url), 'utf8');
const testGuideSource = await readFile(new URL('./README.md', import.meta.url), 'utf8');
const readmeSource = await readFile(new URL('../README.md', import.meta.url), 'utf8');
const schemaSource = await readFile(new URL('../schemas/org.gnome.shell.extensions.netpulse.gschema.xml', import.meta.url), 'utf8');
const packageSource = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const checkScriptSource = await readFile(new URL('../scripts/check.sh', import.meta.url), 'utf8');
const shellLayoutScriptSource = await readFile(new URL('./shell-layout-smoke.sh', import.meta.url), 'utf8');
const installScriptSource = await readFile(new URL('../scripts/install.sh', import.meta.url), 'utf8');
const packageScriptSource = await readFile(new URL('../scripts/package.sh', import.meta.url), 'utf8');

test('one documented command runs the complete automated validation workflow', () => {
    assert.equal(packageSource.scripts.check, './scripts/check.sh');
    for (const command of [
        'npm test',
        'node --input-type=module --check < extension.js',
        'node --input-type=module --check < prefs.js',
        'gjs -m test/gjs-smoke.js',
        'glib-compile-schemas --strict schemas',
        './scripts/package.sh',
        'unzip -t dist/netpulse@n-jangra.github.io.shell-extension.zip',
        'XDG_DATA_HOME="$INSTALL_ROOT" GSETTINGS_BACKEND=memory ./scripts/install.sh',
        'gnome-extensions install --force "$ROOT/dist/netpulse@n-jangra.github.io.shell-extension.zip"',
    ])
        assert.ok(checkScriptSource.includes(command), `check workflow must include ${command}`);
    assert.match(testGuideSource, /npm run check/);
    assert.equal(packageSource.scripts['shell-smoke'], './test/shell-layout-smoke.sh');
    assert.match(testGuideSource, /npm run shell-smoke/);
    assert.match(testGuideSource, /left of Quick Settings/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: idle=52/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: measuring=52/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: popup-width=368/);
    assert.match(shellLayoutScriptSource,
        /NETPULSE_LAYOUT_SMOKE: measuring-accents=yaru-dark,yaru-light,adwaita-dark,adwaita-light/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: history-total-only=true items=2/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: speed-loading-copy=true/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: speed-refresh-spins=true/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: speed-fill-behind-controls=true/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: speed-progress=/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: speed-offline=offline session=false/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: clock-start=/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: clock-closed=/);
    assert.match(shellLayoutScriptSource, /NETPULSE_LAYOUT_SMOKE: clock-resumed=/);
    assert.match(checkScriptSource, /history-invalid-rows/);
    assert.match(checkScriptSource, /LEGACY_SCHEMA_ROOT/);
});

test('direct installer copies all runtime modules and compiles the settings schema', () => {
    assert.match(installScriptSource, /cp "\$ROOT\/lib\/monitoring\.js" "\$DEST\/monitoring\.js"/);
    assert.match(installScriptSource, /cp "\$ROOT\/lib\/traffic\.js" "\$DEST\/traffic\.js"/);
    assert.match(installScriptSource, /cp "\$ROOT\/lib\/sounds\.js" "\$DEST\/sounds\.js"/);
    assert.match(installScriptSource, /glib-compile-schemas --strict "\$DEST\/schemas"/);
    assert.match(packageScriptSource, /--extra-source="\$STAGE\/sounds\.js"/);
    assert.match(packageScriptSource, /'sounds\.js'/);
});

test('network monitoring contains no NetworkManager mutation or disconnect controls', () => {
    const networkCode = `${extensionSource}\n${preferencesSource}`;
    for (const forbidden of [
        'disconnect_async',
        'activate_connection_async',
        'deactivate_connection_async',
        'add_connection_async',
        'add_and_activate_connection_async',
        'delete_connection_async',
        'update2_async',
        '_toggleDevice',
    ])
        assert.equal(networkCode.includes(forbidden), false, `${forbidden} must not be present`);
    assert.doesNotMatch(networkCode, /\.(?:activate_connection|deactivate_connection|add_connection|add_and_activate_connection|delete_connection|update2_async)\s*\(/);
    // 'Disconnected' is allowed as a read-only status word; action labels are not.
    assert.doesNotMatch(networkCode, /['"`][^'"`]*(?:Disconnect(?!ed)|Reconnect)[^'"`]*['"`]/);
});

test('connection alerts use clear event wording instead of probe implementation terms', () => {
    assert.match(extensionSource, /formatConnectivityAlert\(endpoint, transition, iface\.label\)/);
    assert.match(extensionSource, /const internetTransition = internetAlertTransition\(previousResults, updated, this\._internetOutageActive\)/);
    assert.match(extensionSource, /if \(event\.endpoint !== 'internet'\)[\s\S]*?if \(internetTransition\)\s+this\._alert\(/);
    assert.doesNotMatch(extensionSource, /Internet check failed|Router TCP check failed/);
    assert.match(testGuideSource, /leave one online while the other fails and confirm no global internet-loss alert appears/);
});

test('activated devices without assigned usable addresses never become monitored links', () => {
    assert.match(extensionSource, /if \(isUsableInterfaceAddress\(address\)\)\s+addresses\.push/);
    assert.match(extensionSource, /if \(!addresses\.length\)\s+return null/);
    assert.match(extensionSource, /if \(!device\)\s+return \[this\._noActiveInterface\('Selected interface is not connected'\)\][\s\S]*?const info = this\._deviceInfo\(device\)[\s\S]*?Selected interface has no IP address/);
});

test('offline status and duration wait for a confirmed outage across monitored links', () => {
    assert.match(extensionSource, /const noActiveInterfaces = updated\.length === 1 && updated\[0\]\.id === 'no-active-interface'/);
    assert.match(extensionSource, /const hadActiveInterfaces = previousResults\.some\(result => result\.id !== 'no-active-interface'\)/);
    assert.match(extensionSource, /offlineDurationState\(state, noActiveInterfaces, hadActiveInterfaces\)/);
    assert.match(extensionSource, /const failedInternetStarts = updated[\s\S]*?\.filter\(Number\.isFinite\)/);
    assert.match(extensionSource, /this\._summaryTime\.text = this\._lastCheckError \? 'Could not check · retrying' : offlineDuration \?\?/);
    assert.match(testGuideSource, /disconnect the final monitored adapter and confirm the timer starts/);
});

test('interface drawer matches the compact four-field reference layout', () => {
    for (const field of ['Interface', 'Router', 'Internet', 'IPv4'])
        assert.match(extensionSource, new RegExp(`\\['${field}',`));
    assert.match(extensionSource, /list\.add_child\(dr\)[\s\S]*?drawer\.add_child\(list\)/);
    assert.equal((extensionSource.match(/clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/g) ?? []).length >= 3, true);
    assert.match(extensionSource, /row\.accessible_name = `\$\{result\.kind\}[^\n]*IP \$\{primaryAddress\}/);
    assert.match(testGuideSource, /long address does not widen the menu and remains available to screen readers/);
    assert.doesNotMatch(extensionSource, /Router target/);
});

test('preferences expose exactly the Yaru and Adwaita themes', () => {
    assert.match(preferencesSource,
        /_combo\(settings, 'skin', 'Theme', \['yaru', 'adwaita'\], \['Ubuntu Yaru', 'GNOME Adwaita'\]\)/);
});

test('fixed-choice settings schemas match the offered preference values', () => {
    const expectedChoices = {
        'indicator-position': ['before-activities', 'after-activities', 'before-calendar', 'after-calendar', 'before-quick-settings'],
        'indicator-display': ['dot', 'text', 'both'],
        'traffic-direction': ['inbound', 'outbound', 'both', 'total', 'both-total'],
        'traffic-presentation': ['text', 'icons', 'both'],
        'traffic-units': ['auto', 'B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s'],
        skin: ['yaru', 'adwaita'],
        'color-scheme': ['system', 'dark', 'light'],
    };
    for (const [key, expected] of Object.entries(expectedChoices)) {
        const keyStart = schemaSource.indexOf(`<key name="${key}"`);
        const keyEnd = schemaSource.indexOf('</key>', keyStart);
        const schemaKey = schemaSource.slice(keyStart, keyEnd);
        const actual = [...schemaKey.matchAll(/<choice value="([^"]+)"\/>/g)].map(match => match[1]);
        assert.deepEqual(actual, expected, `${key} schema choices`);
    }
});

test('numeric preference controls stay within their GSettings schema ranges', () => {
    const ranges = {
        'interval-seconds': [2, 3600],
        'failure-threshold': [1, 20],
        'traffic-interval-seconds': [1, 60],
        'history-retention-days': [1, 365],
        'traffic-font-size': [8, 20],
        'sound-duration-seconds': [1, 60],
        'indicator-font-size': [8, 24],
    };
    for (const [key, [minimum, maximum]] of Object.entries(ranges)) {
        const keyStart = schemaSource.indexOf(`<key name="${key}"`);
        const keyEnd = schemaSource.indexOf('</key>', keyStart);
        const schemaKey = schemaSource.slice(keyStart, keyEnd);
        assert.match(schemaKey, new RegExp(`<range min="${minimum}" max="${maximum}"\\s*/>`), `${key} schema range`);
        assert.match(preferencesSource, new RegExp(`_spin\\(settings, '${key}',[^\\n]*, ${minimum}, ${maximum}\\)`), `${key} preference range`);
    }
});

test('traffic unit preferences include TB/s and automatic formatting scales to it', () => {
    assert.match(preferencesSource, /\['auto', 'B\/s', 'KB\/s', 'MB\/s', 'GB\/s', 'TB\/s'\]/);
    assert.match(testGuideSource, /automatic and fixed units/);
});

test('top-bar rates expose typography controls and no per-direction color options', () => {
    assert.doesNotMatch(preferencesSource, /Incoming color|Outgoing color|Total color|_colorRow/);
    assert.doesNotMatch(schemaSource, /traffic-color-(inbound|outbound|total)/);
    assert.match(preferencesSource, /_fontFamilyRow\(settings, 'traffic-font-family'/);
    assert.match(preferencesSource, /_switch\(settings, 'traffic-font-bold', 'Bold text'\)/);
    assert.match(preferencesSource, /_spin\(settings, 'traffic-font-size'/);
    assert.match(extensionSource, /this\._trafficLabel\.text = visibleRates/);
    assert.match(extensionSource, /font-size: \$\{fontSize\}px; font-weight: \$\{fontWeight\}/);
    assert.match(preferencesSource, /PangoCairo\.FontMap\.get_default\(\)/);
    assert.match(extensionSource, /font-size: \$\{indicatorFontSize\}px; font-weight: \$\{indicatorWeight\}/);
    assert.match(preferencesSource, /_fontFamilyRow\(settings, 'indicator-font-family'/);
});

test('Preferences include About information, confirmed reset, and anchor-based panel positions', () => {
    for (const placement of ['before-activities', 'after-activities', 'before-calendar', 'after-calendar', 'before-quick-settings'])
        assert.match(schemaSource, new RegExp(`<choice value="${placement}"/>`));
    assert.match(preferencesSource, /const pAbout = mk\('About'/);
    assert.match(preferencesSource, /Reset all settings to defaults/);
    assert.match(preferencesSource, /heading: 'Reset all settings\?'/);
    assert.match(preferencesSource, /for \(const key of settings\.list_keys\(\)\)\s+settings\.reset\(key\)/);
    assert.match(extensionSource, /_placeIndicator\(this\._settings\.get_string\('indicator-position'\)\)/);
    assert.match(extensionSource, /const migratedPosition = \{left: 'before-activities', center: 'after-activities', right: 'before-calendar'\}/);
    assert.match(extensionSource, /statusArea\.activities/);
    assert.match(extensionSource, /statusArea\.dateMenu/);
    assert.match(shellLayoutScriptSource,
        /panel-placements=\$\{placementResults\.join\(','\)\}/);
    for (const placement of ['before-activities', 'after-activities', 'before-calendar', 'after-calendar', 'before-quick-settings'])
        assert.match(shellLayoutScriptSource, new RegExp(`'${placement}'`));
    assert.match(extensionSource, /statusArea\.quickSettings/);
});

test('notification and sound controls live in Preferences, outside the menu header', () => {
    const menuBuilder = extensionSource.slice(extensionSource.indexOf('_buildMenu() {'), extensionSource.indexOf('_makeDetailRow('));
    assert.doesNotMatch(menuBuilder, /notification|audio-volume|sound-alerts/i);
    assert.match(preferencesSource, /_switch\(settings, 'notifications', 'Show desktop notifications'\)/);
    assert.match(preferencesSource, /_switch\(settings, 'sound-alerts', 'Play a sound on connection changes'\)/);
    assert.match(preferencesSource, /'notify-internet-down'/);
    assert.match(preferencesSource, /'notify-internet-up'/);
    assert.match(preferencesSource, /'sound-internet-down'/);
    assert.match(preferencesSource, /'sound-internet-up'/);
    assert.match(preferencesSource, /Stop alert sound after \(seconds\)/);
    assert.match(extensionSource, /player\.play_from_file\(file, 'NetPulse alert', cancellable\)/);
    assert.match(extensionSource, /this\._scheduleSoundStop\(cancellable\)/);
});

test('menu header omits duplicate interface latency and link count', () => {
    assert.doesNotMatch(extensionSource, /_topPill|_topDot|_topText|_topLinks/);
    assert.match(extensionSource, /headerRow\.add_child\(actionBox\)/);
    assert.match(shellLayoutScriptSource, /duplicate-header-latency-removed=true/);
});

test('check, interface, and speed actions are keyboard-focusable and named', () => {
    assert.match(extensionSource, /accessible_name: 'Check connectivity now'/);
    assert.match(extensionSource, /accessible_name: 'Run download speed estimate'/);
    assert.match(extensionSource, /new St\.Button\(\{style_class: 'netpulse-speed-action',[\s\S]*?can_focus: true,[\s\S]*?accessible_name: 'Run download speed estimate'/);
    assert.match(extensionSource, /new St\.Button\(\{style_class: 'netpulse-iface-toggle', can_focus: true,[\s\S]*?accessible_name: `\$\{result\.kind\}/);
});

test('preferences use supported row tracking instead of unavailable group enumeration', () => {
    assert.doesNotMatch(preferencesSource, /\.get_rows\(/);
});

test('custom alert sounds have editable paths and native audio file pickers', () => {
    for (const key of ['sound-file', 'sound-file-down', 'sound-file-up'])
        assert.match(preferencesSource, new RegExp(`_soundEntry\\(settings, '${key}'`));
    assert.match(preferencesSource, /Gtk\.FileChooserNative\.new/);
    assert.match(preferencesSource, /Gtk\.FileChooserAction\.OPEN/);
    assert.match(preferencesSource, /Gtk\.ResponseType\.ACCEPT/);
    assert.match(preferencesSource, /row\.text = path/);
    assert.match(preferencesSource, /settings\.set_string\(key, path\)/);
    assert.match(preferencesSource, /nativeDialog\.destroy\(\)/);
});

test('an unusable custom sound still falls through to the default file and theme sound', () => {
    const start = extensionSource.indexOf('_playSound(customPath = null)');
    const end = extensionSource.indexOf('_endpointClass(', start);
    const playback = extensionSource.slice(start, end);
    assert.match(playback, /playFirstAvailableSound\(\[customPath, defaultPath\], path =>/);
    assert.match(playback, /file\.query_exists\(null\)/);
    assert.match(playback, /file\.query_info\('standard::type,access::can-read'[\s\S]*?info\.get_file_type\(\) !== Gio\.FileType\.REGULAR[\s\S]*?!info\.get_attribute_boolean\('access::can-read'\)/);
    assert.match(playback, /catch \(error\) \{\s*logError\(error, `NetPulse could not play sound file/);
    assert.match(playback, /player\.play_from_theme\('complete'/);
    assert.match(soundsSource, /for \(const path of \[\.\.\.new Set\(paths\.filter\(Boolean\)\)\]\)/);
    assert.match(soundsSource, /if \(tryPlay\(path\)\)\s+return path/);
});

test('alert settings disable dependent options when their master controls are off', () => {
    assert.match(preferencesSource, /import \{getAlertControlSensitivity\} from '\.\/monitoring\.js'/);
    assert.match(preferencesSource, /getAlertControlSensitivity\(\{/);
    assert.match(extensionSource, /recovery: this\._settings\.get_boolean\('alert-recovery'\)/);
    assert.match(extensionSource, /const policy = getAlertPolicy\([\s\S]*?recovery: this\._settings\.get_boolean\('alert-recovery'\)/);
    for (const control of ['recoveryMaster', 'startupNotice', 'internetDownNotice', 'internetUpNotice',
        'internetDownSound', 'internetUpSound', 'defaultSound', 'internetDownSoundFile', 'internetUpSoundFile'])
        assert.match(preferencesSource, new RegExp(`${control}\\.sensitive = sensitivity\\.${control}`));
    assert.match(preferencesSource, /soundDuration\.sensitive = settings\.get_boolean\('sound-alerts'\)/);
});

test('preference controls stay synchronized with GSettings changes made outside the window', () => {
    assert.match(preferencesSource, /settings\.bind\(key, row, 'active', Gio\.SettingsBindFlags\.DEFAULT\)/);
    assert.match(preferencesSource, /settings\.bind\(key, row, 'text', Gio\.SettingsBindFlags\.DEFAULT\)/);
    assert.match(preferencesSource, /settings\.connect\(`changed::\$\{key\}`, syncSelection\)/);
    assert.match(preferencesSource, /if \(row\.value !== value\)\s+row\.value = value/);
    assert.match(preferencesSource, /settings\.connect\('changed::network-interface', refreshOptions\)/);
    assert.match(preferencesSource, /settings\.bind\('router-use-gateway', useGateway, 'active', Gio\.SettingsBindFlags\.DEFAULT\)/);
});

test('interface selector refreshes for NetworkManager device changes and releases handlers', () => {
    const start = preferencesSource.indexOf('_interfaceRow(settings) {');
    const end = preferencesSource.indexOf('\n    _deviceKind(device)', start);
    const selector = preferencesSource.slice(start, end);
    assert.match(selector, /client\.connect\('device-added', refreshOptions\)/);
    assert.match(selector, /client\.connect\('device-removed', refreshOptions\)/);
    assert.match(selector, /model\.splice\(0, model\.get_n_items\(\), labels\)/);
    assert.match(selector, /addInterface\(current, `Saved interface/);
    assert.match(selector, /row\.connect\('notify::root', cleanup\)/);
    assert.match(selector, /if \(cleanedUp \|\| row\.get_root\(\)\)/);
    assert.doesNotMatch(selector, /window\.connect/);
    assert.match(selector, /client\?\.disconnect\(signalId\)/);
    assert.match(testGuideSource, /Keep \*\*Settings → Monitoring\*\* open while adding and removing a test adapter.*interface selector refreshes/);
});

test('every literal GSettings key used by the extension exists in the schema', () => {
    const keys = new Set([...schemaSource.matchAll(/<key name="([^"]+)"/g)].map(match => match[1]));
    const source = `${extensionSource}\n${preferencesSource}`;
    const used = new Set([...source.matchAll(/(?:get_boolean|get_string|get_uint|get_int64|set_boolean|set_string|set_uint|set_int64)\(['"]([^'"]+)/g)]
        .map(match => match[1]));
    assert.deepEqual([...used].filter(key => !keys.has(key)), []);
});

test('download card keeps the redesign reference height while measuring', () => {
    assert.match(stylesheetSource,
        /\.popup-menu-content\.netpulse-box \.netpulse-speed-card \{ height: 52px; min-height: 52px; max-height: 52px;/);
    assert.match(stylesheetSource,
        /\.netpulse-speed-layer \{ height: 52px; min-height: 52px; max-height: 52px;/);
    assert.match(stylesheetSource,
        /\.netpulse-speed-progress-layer \{ height: 52px; min-height: 52px; max-height: 52px;/);
    assert.match(stylesheetSource,
        /\.netpulse-speed-row \{ height: 52px; min-height: 52px; max-height: 52px;/);
    assert.match(stylesheetSource,
        /\.netpulse-speed-action-content \{ height: 52px; min-height: 52px; max-height: 52px;/);
    assert.match(stylesheetSource,
        /\.netpulse-speed-copy \{ min-width: 0; height: 34px; min-height: 34px; max-height: 34px;/);
    assert.match(extensionSource,
        /this\._speedTitle\.clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/);
    assert.match(extensionSource,
        /this\._speedItem\.label\.clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/);
    assert.match(extensionSource,
        /style_class: 'netpulse-speed-progress',[\s\S]*?y_expand: false/);
    assert.match(extensionSource,
        /style_class: 'netpulse-speed-progress-layer',[\s\S]*?progressLayer\.add_child\(this\._measureFill\);[\s\S]*?speedCol\.add_child\(progressLayer\)/);
    assert.match(extensionSource, /speedCol\.set_child_below_sibling\(progressLayer, speedRow\)/);
    assert.doesNotMatch(extensionSource, /set_child_above_sibling\(progressLayer, speedRow\)/);
    assert.match(extensionSource,
        /style_class: 'netpulse-speed-row', x_expand: true, y_expand: false/);
    assert.match(extensionSource,
        /style_class: 'netpulse-speed-action', x_expand: true, y_expand: false/);
    assert.match(extensionSource,
        /style_class: 'netpulse-speed-cap', x_expand: false, y_expand: false/);
    assert.match(extensionSource, /this\._measureFill\.set_size\(0, 52\)/);
    assert.match(extensionSource, /this\._measureFill\.set_size\(fullWidth, 52\)/);
    assert.doesNotMatch(extensionSource, /const h = this\._speedCard\.height/);
    assert.match(extensionSource, /this\._speedCard\.add_style_class_name\('measuring'\)/);
    assert.match(extensionSource, /Running speed test…/);
    assert.match(extensionSource, /_speedSubtitle\(\) \{/);
    assert.match(stylesheetSource, /\.netpulse-speed-card\.measuring \{ background-color: #d34615; \}/);
    assert.match(stylesheetSource, /\.np-adwaita\.netpulse-box \.netpulse-speed-card\.measuring \{ background-color: #3584e4; \}/);
    assert.match(stylesheetSource, /\.popup-menu-content\.np-light\.netpulse-box \.netpulse-speed-card\.measuring \{ background-color: #d94816; \}/);
    assert.match(stylesheetSource, /\.popup-menu-content\.np-light\.np-adwaita\.netpulse-box \.netpulse-speed-card\.measuring \{ background-color: #3584e4; \}/);
    assert.match(extensionSource, /this\._speedResult = \{status: 'testing', progress: 0\.02\}/);
    assert.match(extensionSource, /_scheduleSpeedProgress\(\) \{[\s\S]*GLib\.timeout_add\(GLib\.PRIORITY_DEFAULT, 190[\s\S]*Math\.min\(0\.98/);
    assert.doesNotMatch(extensionSource, /_shimmer\(|_netpulseShimmer/);
    assert.match(extensionSource, /this\._measureFill\.set_clip\(0, 0, filled, 52\)/);
});

test('packaged stylesheet is generated from the canonical redesign stylesheet', () => {
    assert.equal(generatedStylesheetSource, stylesheetSource);
});

test('interface rows keep the reference 48px minimum height', () => {
    assert.match(stylesheetSource,
        /\.netpulse-iface-toggle \{ min-height: 48px; padding: 6px 10px; spacing: 10px;/);
});

test('popover width matches the 368px redesign reference', () => {
    assert.match(stylesheetSource, /\.netpulse-menu \{ min-width: 368px; max-width: 368px; \}/);
    assert.match(stylesheetSource,
        /\.popup-menu-content\.netpulse-box \{ min-width: 366px; max-width: 366px;/);
});

test('speed test checks HTTP status and shows the failure detail in the menu', () => {
    assert.match(extensionSource, /speedTestHttpError\(code\)/);
    assert.match(extensionSource, /if \(!\(total > 0\)\)[\s\S]*?Test server returned an empty file/);
    assert.match(extensionSource, /Failed · \$\{formatSpeedTestError\(speed\.error\)\}/);
});

test('speed test reports offline immediately without opening a download request', () => {
    const start = extensionSource.indexOf('async _speedTestImpl()');
    const end = extensionSource.indexOf('_onSettingsChanged(key)', start);
    const speedTest = extensionSource.slice(start, end);
    assert.match(speedTest,
        /if \(this\._overallState\(\) === 'offline'\) \{\s*this\._speedResult = \{status: 'offline'\};\s*this\._render\(\);\s*return;/);
    assert.match(extensionSource, /speed\.status === 'offline'[\s\S]*?'Offline'/);
    assert.ok(speedTest.indexOf("this._overallState() === 'offline'") < speedTest.indexOf('_speedRunCurl('));
    assert.match(testGuideSource, /Temporarily disconnect all monitored links[\s\S]*?card reports \*\*Offline\*\* immediately without waiting for a request timeout/);
});

test('speed test binds to the selected link before labeling its result', () => {
    assert.match(extensionSource, /selectSpeedTestSource\(results, preferIpv6\)/);
    assert.match(extensionSource, /'--interface', iface/);
    assert.match(extensionSource, /speed-test-interface/);
    assert.match(extensionSource, /iface: source\.iface, results: measured/);
    assert.match(extensionSource, /_speedSubtitle\(\)/);
    assert.doesNotMatch(extensionSource, /Measuring…[\s\S]{0,140}find\(item => item\.internet\?\.online\)/);
    assert.match(extensionSource, /p\.force_exit\(\);[\s\S]*?cancellableSet\.delete\(cancellable\)/);
});

test('invalid speed-test URLs leave the testing state through the normal error path', () => {
    const start = extensionSource.indexOf('async _speedTestImpl()');
    const end = extensionSource.indexOf('_onSettingsChanged(key)', start);
    const speedTest = extensionSource.slice(start, end);
    assert.match(speedTest, /try \{[\s\S]*GLib\.Uri\.parse\(uri[\s\S]*if \(!\['http'[\s\S]*catch \(e\)[\s\S]*status: 'failed'[\s\S]*finally/);
    assert.match(speedTest, /Enter a valid HTTP or HTTPS download URL/);
});

test('speed test prevents overlap and closes its response stream on every exit path', () => {
    const start = extensionSource.indexOf('async _speedTestImpl()');
    const end = extensionSource.indexOf('_onSettingsChanged(key)', start);
    const speedTest = extensionSource.slice(start, end);
    assert.match(speedTest, /if \(this\._speedResult\?\.status === 'testing' \|\| this\._destroyed\)\s+return/);
    assert.match(speedTest, /finally \{[\s\S]*p\.force_exit\(\)[\s\S]*cancellableSet\.delete\(cancellable\)/);
    assert.match(speedTest, /if \(isCurrent\(\)\) \{\s*this\._clearSpeedProgressTimer\(\)/);
});

test('speed-test results and cleanup cannot cross extension enable/disable cycles', () => {
    assert.match(extensionSource, /this\._lifecycleGeneration = \(this\._lifecycleGeneration \?\? 0\) \+ 1/);
    assert.match(extensionSource, /const isCurrent = \(\) => !this\._destroyed && generation === this\._lifecycleGeneration/);
    assert.match(extensionSource, /if \(isCurrent\(\)\)\s+this\._speedResult = \{status: 'done'/);
    assert.match(extensionSource, /if \(isCurrent\(\)\) \{\s+this\._clearSpeedProgressTimer\(\)[\s\S]*?this\._render\(\)/);
    assert.match(testGuideSource, /disable NetPulse before it finishes; re-enable it and confirm there is no stuck measuring state or leftover request error/);
});

test('manual smoke-test guide covers loading layout, toggles, and speed-test recovery', () => {
    assert.match(testGuideSource, /pill stays 52px tall/);
    assert.match(testGuideSource, /dial needle moves live through latency, download and upload/);
    assert.match(testGuideSource, /menu header has no notification bell or sound button/);
    assert.match(testGuideSource, /choose a sound duration/);
    assert.match(testGuideSource, /selected timezone's hour ranges/);
    assert.match(testGuideSource, /both, total, and both plus total/);
    assert.match(testGuideSource, /dependent options become insensitive/);
    assert.match(testGuideSource, /invalid download URL/);
    assert.match(testGuideSource, /restore the original URL/);
    assert.match(testGuideSource, /Tab and Enter\/Space/);
});

test('traffic timer and preferences share the optional sampling rule', () => {
    assert.equal((extensionSource.match(/shouldSampleTraffic\(/g) ?? []).length, 2);
    assert.match(extensionSource, /this\._configureTrafficMonitor\(\)/);
    assert.match(extensionSource, /trafficSampleInterval\(this\._settings\.get_boolean\('traffic-visible'\)/);
    assert.match(testGuideSource, /history-only counter reads run once per minute/);
    assert.match(preferencesSource, /row\.sensitive = enabled/);
});

test('default-route traffic fallback avoids summing unrelated interfaces', () => {
    assert.match(extensionSource, /if \(selectedInterfaces === null\)\s+selectedInterfaces = await this\._defaultTrafficInterfaces\(\)/);
    assert.match(extensionSource, /parseProcDefaultRouteInterfaces\([\s\S]*?\/proc\/net\/route[\s\S]*?\/proc\/net\/ipv6_route/);
    assert.match(readmeSource, /limits sampling to the active default-route interfaces/);
});

test('extension shutdown removes background timers and cancels pending network work', () => {
    const start = extensionSource.indexOf('    disable() {');
    const end = extensionSource.indexOf('\n    }\n}', start) + 6;
    const shutdown = extensionSource.slice(start, end);
    assert.match(shutdown, /this\._destroyed = true/);
    for (const timer of ['_trafficTimer', '_offlineClockTimer', '_timer', '_checkSource'])
        assert.match(shutdown, new RegExp(`if \\(this\\.${timer}\\)[\\s\\S]*?GLib\\.source_remove\\(this\\.${timer}\\)`));
    assert.match(shutdown, /for \(const cancellable of this\._cancellables\)\s+cancellable\.cancel\(\)/);
    assert.match(shutdown, /p\.force_exit\(\)/);
    assert.match(shutdown, /this\._indicator\?\.destroy\(\)/);
});

test('periodic connectivity checks do not queue a second probe while one is running', () => {
    const start = extensionSource.indexOf('    _restartTimer() {');
    const end = extensionSource.indexOf('\n    disable() {', start);
    const timer = extensionSource.slice(start, end);
    assert.match(timer, /if \(!this\._running\)\s+this\._check\(\)/);
});

test('changed monitoring settings cancel old probes and suppress stale check results', () => {
    const schedulerStart = extensionSource.indexOf('    _scheduleCheck() {');
    const schedulerEnd = extensionSource.indexOf('\n    _createIndicator()', schedulerStart);
    const scheduler = extensionSource.slice(schedulerStart, schedulerEnd);
    assert.match(scheduler, /this\._monitoringRevision\+\+/);
    assert.match(scheduler, /for \(const cancellable of this\._probeCancellables\)\s+cancellable\.cancel\(\)/);

    const checkStart = extensionSource.indexOf('    async _checkImpl() {');
    const checkEnd = extensionSource.indexOf('    async _probeOnInterface(', checkStart);
    const check = extensionSource.slice(checkStart, checkEnd);
    assert.match(check, /const revision = this\._monitoringRevision/);
    assert.match(check, /if \(!isCurrent\(\) \|\| revision !== this\._monitoringRevision\)\s+return/);
    assert.match(check, /isCurrent\(\) && revision === this\._monitoringRevision/);
    assert.match(check, /_probeOnInterface\(internetHost, internetPort, iface, revision\)/);
    assert.match(testGuideSource, /During a deliberately slow check, change the internet host and confirm the old target result is discarded/);
});

test('offline duration ticks once a second only while the menu is open', () => {
    const start = extensionSource.indexOf('_syncOfflineClock(isOffline) {');
    const end = extensionSource.indexOf('_timeSince(date)', start);
    const clock = extensionSource.slice(start, end);
    assert.match(clock, /!isOffline \|\| !this\._menuOpen \|\| this\._destroyed/);
    assert.match(clock, /GLib\.timeout_add_seconds\(GLib\.PRIORITY_DEFAULT, 1/);
    assert.match(clock, /formatOfflineDuration\(this\._offlineSince, Date\.now\(\)\)/);
    assert.match(extensionSource, /open-state-changed'[\s\S]{0,1500}this\._updateHeaderStatus\(\)/);
});

test('a saved offline duration restores outage-alert state on extension startup', () => {
    assert.match(extensionSource,
        /this\._offlineSince = this\._settings\.get_int64\('offline-since'\) \|\| null;\s+this\._internetOutageActive = this\._offlineSince !== null/);
    assert.match(testGuideSource, /restart GNOME Shell with a confirmed outage in progress[\s\S]*confirm the offline duration advances/);
});

test('panel traffic accessibility text uses the selected direction and units', () => {
    assert.match(extensionSource, /describeTrafficRates\(this\._trafficRates, direction, units\)/);
    const start = extensionSource.indexOf('_updateLabel() {');
    const end = extensionSource.indexOf('_configureTrafficMonitor()', start);
    const label = extensionSource.slice(start, end);
    assert.match(label, /this\._trafficLabel\.accessible_name = spokenRates/);
    assert.match(label, /if \(spokenRates\)\s+accessibleParts\.push\(spokenRates\)/);
    assert.match(label, /if \(this\._indicatorLatency\.visible\)\s+accessibleParts\.push\(`latency \$\{this\._indicatorLatency\.text\}`\)/);
    assert.match(extensionSource, /this\._trafficLabel\.clutter_text\.set_ellipsize\(Pango\.EllipsizeMode\.END\)/);
    assert.match(stylesheetSource, /\.netpulse-traffic-indicator \{ margin-left: 5px; margin-top: 2px; max-width: 175px;/);
    assert.match(shellLayoutScriptSource, /traffic-label-bounded=true width=/);
});

test('top-bar connectivity indicator matches menu latency and check-error states', () => {
    const start = extensionSource.indexOf('_updateLabel() {');
    const end = extensionSource.indexOf('_configureTrafficMonitor()', start);
    const label = extensionSource.slice(start, end);
    assert.match(label, /const checkError = Boolean\(this\._lastCheckError\)/);
    assert.match(label, /internetDotState\(this\._overallState\(\), \{checkError, bestLatency\}\)/);
    assert.match(label, /this\._indicatorLatency\.text = `\$\{bestLatency\.toFixed\(0\)\} ms`/);
    assert.match(label, /NetPulse, connection check failed/);
});

test('history reload keeps the current session data if the CSV read fails', () => {
    const start = extensionSource.indexOf('_loadTrafficHistory() {');
    const end = extensionSource.indexOf('_recordTrafficHistory(', start);
    const loader = extensionSource.slice(start, end);
    assert.match(loader, /let loadedBuckets;/);
    assert.match(loader, /this\._historyBuckets = loadedBuckets/);
    assert.match(loader, /catch \(error\) \{\s*this\._historyLoading = false;\s*this\._logHistoryError\(error\);\s*this\._renderTrafficHistory\(\);\s*return;/);
    assert.doesNotMatch(loader, /this\._historyBuckets\.clear\(\)/);
    assert.match(loader, /Gio\.IOErrorEnum\.NOT_FOUND/);
    assert.match(testGuideSource, /make the CSV unreadable and click \*\*Refresh\*\*.*before the next periodic CSV flush/);
    assert.match(testGuideSource, /reopen the menu and confirm its last loaded totals remain/);
    assert.doesNotMatch(testGuideSource, /make the CSV unreadable, change the retention setting/);
});

test('retention changes prune live buckets without replacing them from a stale CSV', () => {
    const start = extensionSource.indexOf("if (key === 'history-retention-days'");
    const end = extensionSource.indexOf("if (key === 'history-timezone'", start);
    const handler = extensionSource.slice(start, end);
    assert.match(handler, /this\._historyBuckets = pruneTrafficHistory\(this\._historyBuckets/);
    assert.match(handler, /this\._saveTrafficHistory\(true\)/);
    assert.doesNotMatch(handler, /this\._loadTrafficHistory\(\)/);
    assert.match(testGuideSource, /Set a shorter retention period and confirm expired hours disappear/);
});

test('history page separates retained totals from local hourly rows', () => {
    assert.match(preferencesSource, /summarizeTrafficHistory\(dayBuckets\)/);
    assert.match(preferencesSource, /title: 'Traffic totals'/);
    assert.match(preferencesSource, /title: 'By hour'/);
    assert.doesNotMatch(preferencesSource, /pBar\.add\(historySummary\)/);
    assert.match(testGuideSource, /On \*\*Settings → History\*\*, enable \*\*Record traffic history\*\*/);
    const start = preferencesSource.indexOf('_populateHistory(summaryGroup, hourlyGroup, settings, rows) {');
    const end = preferencesSource.indexOf('\n    _interfaceRow(settings)', start);
    const historyView = preferencesSource.slice(start, end);
    assert.match(historyView, /const trackingEnabled = settings\.get_boolean\('history-enabled'\)/);
    assert.match(historyView, /if \(!trackingEnabled\)\s+addRow\(summaryGroup, new Adw\.ActionRow\(\{title: 'Tracking is off'/);
    assert.match(historyView, /const file = Gio\.File\.new_for_path/);
    assert.match(testGuideSource, /saved totals remain visible on the History page/);
    assert.match(preferencesSource, /\['Received', 'network-receive-symbolic', totals\.rxBytes\]/);
    assert.match(preferencesSource, /\['Sent', 'network-transmit-symbolic', totals\.txBytes\]/);
    assert.match(preferencesSource, /formatTrafficHourRange\(bucket\.hourStart, timezone\)/);
    assert.match(preferencesSource, /History timezone/);
    assert.match(preferencesSource, /Intl\.supportedValuesOf\('timeZone'\)/);
    assert.match(extensionSource, /this\._settings\.get_string\('history-timezone'\)/);
    assert.match(preferencesSource, /\.sort\(\(a, b\) => b\.hourStart - a\.hourStart\)\.slice\(0, selectedDay \? 24 : 48\)/);
    assert.match(preferencesSource, /\['Received', 'network-receive-symbolic', totals\.rxBytes\],[\s\S]*\['Sent', 'network-transmit-symbolic', totals\.txBytes\]/);
    assert.match(extensionSource, /_trafficPill = new St\.Button/);
    const menuHistoryStart = extensionSource.indexOf('_renderTrafficHistory() {');
    const menuHistoryEnd = extensionSource.indexOf('_sampleTraffic() {', menuHistoryStart);
    const menuHistory = extensionSource.slice(menuHistoryStart, menuHistoryEnd);
    assert.match(menuHistory, /summarizeTrafficHistory\(filterTrafficByDay\(this\._historyBuckets/);
    assert.doesNotMatch(menuHistory, /HOURLY TRAFFIC|for \(const bucket of buckets\)/);
    assert.match(testGuideSource, /the menu shows today's combined received and sent totals in a pill/);
});

test('history page explains malformed CSV rows without hiding valid totals', () => {
    assert.match(preferencesSource, /inspectTrafficHistory\(new TextDecoder\(\)\.decode\(contents\)/);
    assert.match(preferencesSource, /History rows were skipped/);
    assert.match(preferencesSource, /Some history rows could not be read/);
    assert.match(preferencesSource, /valid hourly totals are shown below/);
    assert.match(extensionSource, /skipped \$\{parsed\.invalidRows\} malformed traffic history row/);
    assert.match(preferencesSource, /settings\.set_uint\('history-invalid-rows', 0\)/);
    assert.match(extensionSource, /this\._settings\.set_uint\('history-invalid-rows', parsed\.invalidRows\)/);
    assert.match(preferencesSource, /resolveHistoryWarningCount\(\s*invalidRows, settings\.get_uint\('history-invalid-rows'\)\)/);
});

test('manual history checks account for the one-minute persistence interval', () => {
    assert.match(extensionSource, /timestamp - this\._lastHistoryWriteAt >= 60_000/);
    assert.match(testGuideSource, /wait at least one minute for the first periodic CSV flush/);
});

test('speed test measures latency, download and upload per interface', () => {
    assert.match(extensionSource, /_speedRunPing\(iface/);
    assert.match(extensionSource, /_speedRunCurl\(iface/);
    assert.match(extensionSource, /_speedRunUpload\(iface/);
    assert.match(extensionSource, /'--data-binary'/);
    assert.match(extensionSource, /_updateSpeedPanel\(\)/);
});

test('speed units convert from megabits per second', async () => {
    const {formatSpeed} = await import('../lib/traffic.js');
    assert.deepEqual(formatSpeed(80, 'mbyte'), {value: '10.0', unit: 'MB/s', name: 'Megabytes per second'});
    assert.equal(formatSpeed(2000, 'auto').unit, 'Gb/s');
    assert.equal(formatSpeed(0.5, 'auto').unit, 'Kb/s');
    assert.equal(formatSpeed(40, 'kbyte').value, '5000');
    assert.equal(formatSpeed(1600, 'gbyte').value, '0.20');
});
