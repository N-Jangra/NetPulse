import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import PangoCairo from 'gi://PangoCairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import {calculateTrafficRates, formatTrafficRate, inspectTrafficHistory, parseProcDefaultRouteInterfaces, parseProcNetDev, resolveHistoryWarningCount, shouldSampleTraffic, summarizeTrafficHistory, trafficInterfacesForResults, trafficSampleInterval} from '../lib/traffic.js';
import {describeInternetState, formatOfflineDuration, getAlertPolicy, internetDotState, isUsableInterfaceAddress, selectSpeedTestSource, updateOfflineSince} from '../lib/monitoring.js';
import {playFirstAvailableSound} from '../lib/sounds.js';

if (typeof Adw.PreferencesGroup.prototype.remove !== 'function' ||
    typeof Adw.PreferencesGroup.prototype.get_rows !== 'undefined')
    throw new Error('Preferences use an unsupported Libadwaita group API');
if (typeof Adw.NavigationSplitView !== 'function' || typeof Adw.SpinRow !== 'function')
    throw new Error('Required GNOME 45/46 Libadwaita widgets are unavailable');
if (typeof Gtk.FileChooserNative.new !== 'function' ||
    typeof Gtk.FileChooserNative.prototype.add_filter !== 'function' ||
    typeof Gtk.NativeDialog.prototype.destroy !== 'function')
    throw new Error('Native sound file chooser APIs are unavailable');
if (typeof Gtk.Widget.prototype.get_root !== 'function')
    throw new Error('GTK widget root lifecycle API is unavailable for preference cleanup');
if (typeof Adw.MessageDialog !== 'function' ||
    typeof Adw.MessageDialog.prototype.set_response_appearance !== 'function')
    throw new Error('Confirmation dialog APIs are unavailable for resetting preferences');
if (!PangoCairo.FontMap.get_default().list_families().length)
    throw new Error('No installed system fonts were returned for the font selectors');
const interfaceModel = new Gtk.StringList();
interfaceModel.append('All active interfaces');
interfaceModel.splice(0, interfaceModel.get_n_items(), ['All active interfaces', 'Wired · enp8s0']);
if (interfaceModel.get_n_items() !== 2 || interfaceModel.get_string(1) !== 'Wired · enp8s0')
    throw new Error('Network interface selector model refresh failed');

const schemaDirectory = GLib.getenv('GSETTINGS_SCHEMA_DIR');
const schemaSource = Gio.SettingsSchemaSource.new_from_directory(
    schemaDirectory, Gio.SettingsSchemaSource.get_default(), false);
const settingsSchema = schemaSource.lookup('org.gnome.shell.extensions.netpulse', false);
for (const keyName of ['indicator-position', 'indicator-display', 'traffic-direction',
    'traffic-presentation', 'traffic-units', 'skin', 'color-scheme']) {
    const key = settingsSchema.get_key(keyName);
    const range = key.get_range();
    const [rangeType] = range.get_child_value(0).get_string();
    if (rangeType !== 'enum')
        throw new Error(`The ${keyName} setting is missing its allowed choices`);
    const choices = range.get_child_value(1).get_variant();
    if (key.range_check(new GLib.Variant('s', '__invalid_netpulse_value__')))
        throw new Error(`The ${keyName} setting accepts an invalid value`);
    if (!choices.n_children())
        throw new Error(`The ${keyName} setting has no allowed choices`);
}

const httpSession = new Soup.Session({timeout: 12});
const boundSession = new Soup.Session({timeout: 12, local_address: new Gio.InetSocketAddress({
    address: Gio.InetAddress.new_from_string('192.0.2.10'),
    port: 0,
})});
if (boundSession.local_address?.address?.to_string() !== '192.0.2.10')
    throw new Error('libsoup local source binding is unavailable');
httpSession.abort();
boundSession.abort();

const soundSmokeDirectory = GLib.dir_make_tmp('netpulse-sound-smoke-XXXXXX');
const soundSmokePath = GLib.build_filenamev([soundSmokeDirectory, 'alert.oga']);
try {
    GLib.file_set_contents(soundSmokePath, 'smoke');
    const soundInfo = Gio.File.new_for_path(soundSmokePath).query_info(
        'standard::type,access::can-read', Gio.FileQueryInfoFlags.NONE, null);
    const directoryInfo = Gio.File.new_for_path(soundSmokeDirectory).query_info(
        'standard::type,access::can-read', Gio.FileQueryInfoFlags.NONE, null);
    if (soundInfo.get_file_type() !== Gio.FileType.REGULAR ||
        !soundInfo.get_attribute_boolean('access::can-read') ||
        directoryInfo.get_file_type() === Gio.FileType.REGULAR)
        throw new Error('Custom sound file validation smoke check failed');
} finally {
    try { Gio.File.new_for_path(soundSmokePath).delete(null); } catch (_error) { /* file may not exist */ }
    Gio.File.new_for_path(soundSmokeDirectory).delete(null);
}

const selectedSource = selectSpeedTestSource([{
    iface: 'test0', internet: {online: true, latency: 10},
    addresses: [{address: '192.0.2.10', ipv6: false}],
}]);
if (selectedSource?.iface !== 'test0' || selectedSource.address !== '192.0.2.10')
    throw new Error('Speed test interface source selection smoke check failed');

const counters = parseProcNetDev('eth0: 9007199254740990 0 0 0 0 0 0 0 10 0 0 0 0 0 0 0\n');
const next = parseProcNetDev('eth0: 9007199254741000 0 0 0 0 0 0 0 30 0 0 0 0 0 0 0\n');
const rates = calculateTrafficRates(counters, next, 2);
if (rates.rxBytesPerSecond !== 5 || rates.txBytesPerSecond !== 10)
    throw new Error('64-bit traffic counter smoke check failed');
if (formatTrafficRate(999_500) !== '1.0 MB/s')
    throw new Error('Automatic traffic unit rollover smoke check failed');
if (shouldSampleTraffic(false, false) || !shouldSampleTraffic(false, true))
    throw new Error('Traffic sampling policy smoke check failed');
if (trafficSampleInterval(false, 1) !== 60 || trafficSampleInterval(true, 3) !== 3)
    throw new Error('Traffic sampling interval smoke check failed');
if (playFirstAvailableSound(['/missing.oga', '/default.oga'], path => path === '/default.oga') !== '/default.oga')
    throw new Error('Custom sound fallback selection smoke check failed');
if (trafficInterfacesForResults([{id: 'eth0', iface: 'eth0'}])[0] !== 'eth0')
    throw new Error('Selected interface traffic mapping smoke check failed');
const defaultRoutes = parseProcDefaultRouteInterfaces(
    'Iface Destination Gateway Flags RefCnt Use Metric Mask\nwifi0 00000000 010200C0 0003 0 0 00000001 00000000', '');
if (defaultRoutes.length !== 1 || defaultRoutes[0] !== 'wifi0')
    throw new Error('Default-route traffic interface smoke check failed');
const historySummary = summarizeTrafficHistory(new Map([
    ['first', {rxBytes: 1200, txBytes: 3400}],
    ['second', {rxBytes: 800, txBytes: 600}],
]));
if (historySummary.rxBytes !== 2000 || historySummary.txBytes !== 4000)
    throw new Error('Traffic history summary smoke check failed');
const historyInspection = inspectTrafficHistory('hour_start_utc,inbound_bytes,outbound_bytes\ninvalid,row\n');
if (historyInspection.invalidRows !== 1 || historyInspection.buckets.size !== 0)
    throw new Error('Traffic history diagnostics smoke check failed');
if (resolveHistoryWarningCount(0, historyInspection.invalidRows) !== 1 ||
    resolveHistoryWarningCount(0, 0) !== 0)
    throw new Error('Traffic history warning state smoke check failed');
if (!isUsableInterfaceAddress('192.0.2.1') || isUsableInterfaceAddress('127.0.0.1'))
    throw new Error('Assigned interface address filtering smoke check failed');

const offlineSince = updateOfflineSince(null, false, 1000);
if (formatOfflineDuration(offlineSince, 8000) !== '7s offline')
    throw new Error('Offline duration smoke check failed');
if (describeInternetState('partial') !== 'Internet is available on some links' ||
    internetDotState('partial', {bestLatency: 10}) !== 'partial' ||
    internetDotState('online', {bestLatency: 101}) !== 'offline' ||
    internetDotState('online', {checkError: true, bestLatency: 10}) !== 'unknown')
    throw new Error('Partial connectivity display smoke check failed');
const quietRecovery = getAlertPolicy('internet', 'restored', {
    notifications: true, soundAlerts: true, recovery: false,
    notifyInternetUp: true, soundInternetUp: true,
    soundFile: '/default.oga', soundFileUp: '/recovery.oga',
});
if (quietRecovery.notify || quietRecovery.sound)
    throw new Error('Recovery alert master switch smoke check failed');

print('GJS helper smoke checks passed');
