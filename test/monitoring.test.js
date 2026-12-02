import test from 'node:test';
import assert from 'node:assert/strict';
import {
    classifyInternetState,
    bestInternetLatency,
    formatConnectivityAlert,
    formatInternetAlert,
    internetAlertTransition,
    formatOfflineDuration,
    describeInternetState,
    getAlertPolicy,
    getAlertControlSensitivity,
    internetDotState,
    isActiveInterfaceDevice,
    isUsableInterfaceAddress,
    offlineDurationState,
    selectSpeedTestSource,
    updateEndpointState,
    updateOfflineSince,
} from '../lib/monitoring.js';

const ACTIVATED = 100;
const DISCONNECTED = 30;

function device(iface, state) {
    return {
        get_iface: () => iface,
        get_state: () => state,
    };
}

test('only activated, named, non-loopback devices are monitorable', () => {
    const devices = [
        device('enp8s0', ACTIVATED),
        device('wlp9s0', DISCONNECTED),
        device('lo', ACTIVATED),
        device('', ACTIVATED),
        device('usb0', ACTIVATED),
    ];

    assert.deepEqual(
        devices.filter(item => isActiveInterfaceDevice(item, ACTIVATED)).map(item => item.get_iface()),
        ['enp8s0', 'usb0']);
});

test('interface monitoring requires a non-loopback assigned IP address', () => {
    for (const address of ['127.0.0.1', '127.12.34.56', '::1', '', null, undefined])
        assert.equal(isUsableInterfaceAddress(address), false, `${address} is not a usable interface address`);
    for (const address of ['192.168.1.2', '169.254.1.4', '2001:db8::10', 'fe80::1'])
        assert.equal(isUsableInterfaceAddress(address), true, `${address} is a usable assigned address`);
});

test('a selected disconnected interface is not monitored', () => {
    assert.equal(isActiveInterfaceDevice(device('wlp9s0', DISCONNECTED), ACTIVATED, 'wlp9s0'), false);
    assert.equal(isActiveInterfaceDevice(device('usb0', ACTIVATED), ACTIVATED, 'wlp9s0'), false);
    assert.equal(isActiveInterfaceDevice(device('wlp9s0', ACTIVATED), ACTIVATED, 'wlp9s0'), true);
});

test('one connected interface among many offline interfaces produces a partial state', () => {
    const results = [
        {id: 'enp8s0', internet: {online: true}},
        {id: 'usb0', internet: {online: false}},
    ];
    assert.equal(classifyInternetState(results), 'partial');
});

test('multi-interface outage waits until every active link is confirmed offline', () => {
    assert.equal(classifyInternetState([
        {id: 'enp8s0', internet: {online: false}},
        {id: 'usb0', internet: {online: null}},
    ]), 'unknown');
    assert.equal(classifyInternetState([
        {id: 'enp8s0', internet: {online: false}},
        {id: 'usb0', internet: {online: false}},
    ]), 'offline');
    assert.equal(classifyInternetState([
        {id: 'enp8s0', internet: {online: false}},
        {id: 'usb0', internet: {}},
    ]), 'unknown');
});

test('internet alerts follow aggregate connectivity across monitored links', () => {
    const online = [
        {id: 'wifi', internet: {online: true}},
        {id: 'usb', internet: {online: true}},
    ];
    const partial = [
        {id: 'wifi', internet: {online: true}},
        {id: 'usb', internet: {online: false}},
    ];
    const offline = [
        {id: 'wifi', internet: {online: false}},
        {id: 'usb', internet: {online: false}},
    ];
    const noLinks = [{id: 'no-active-interface', internet: {online: null}}];

    assert.equal(internetAlertTransition(online, partial), null);
    assert.equal(internetAlertTransition(partial, offline), 'failed');
    assert.equal(internetAlertTransition(offline, partial, true), 'restored');
    assert.equal(internetAlertTransition(online, noLinks), 'failed');
    assert.equal(internetAlertTransition([], noLinks), null);
    assert.equal(internetAlertTransition(noLinks, online, true), 'restored');
    assert.equal(formatInternetAlert('failed'), 'Internet access is unavailable');
    assert.equal(formatInternetAlert('restored'), 'Internet access is available again');
});

test('a persisted outage suppresses duplicate loss alerts after restart and can announce recovery', () => {
    const offline = [{id: 'wifi', internet: {online: false}}];
    const online = [{id: 'wifi', internet: {online: true}}];
    assert.equal(internetAlertTransition([], offline, true), null);
    assert.equal(internetAlertTransition([], online, true), 'restored');
    assert.equal(internetAlertTransition([], offline, false), 'failed');
});

test('partial multi-interface state stays visible in the summary and status dot', () => {
    assert.equal(describeInternetState('partial'), 'Internet is available on some links');
    assert.equal(internetDotState('partial', {bestLatency: 12}), 'partial');
    assert.equal(internetDotState('online', {bestLatency: 12}), 'online');
    assert.equal(internetDotState('offline'), 'offline');
    assert.equal(internetDotState('unknown'), 'unknown');
    assert.equal(internetDotState('online', {bestLatency: 40}), 'partial');
    assert.equal(internetDotState('online', {bestLatency: 100}), 'partial');
    assert.equal(internetDotState('online', {bestLatency: 101}), 'offline');
    assert.equal(internetDotState('partial', {checkError: true}), 'unknown');
    assert.equal(internetDotState('offline', {noActiveInterfaces: true}), 'unknown');
});

test('panel and menu latency use the fastest successful internet link', () => {
    assert.equal(bestInternetLatency([
        {internet: {online: true, latency: 48}},
        {internet: {online: false, latency: 2}},
        {internet: {online: true, latency: 13}},
        {internet: {online: true, latency: null}},
    ]), 13);
    assert.equal(bestInternetLatency([{internet: {online: false, latency: 4}}]), null);
    assert.equal(bestInternetLatency([]), null);
});

test('speed test source follows the fastest online link with a compatible address', () => {
    const results = [
        {iface: 'slow0', internet: {online: true, latency: 45}, addresses: [{address: '192.0.2.5', ipv6: false}]},
        {iface: 'fast6', internet: {online: true, latency: 8}, addresses: [{address: '2001:db8::5', ipv6: true}]},
        {iface: 'offline0', internet: {online: false, latency: 1}, addresses: [{address: '192.0.2.8', ipv6: false}]},
    ];
    assert.deepEqual(selectSpeedTestSource(results, false), {iface: 'slow0', address: '192.0.2.5'});
    assert.deepEqual(selectSpeedTestSource(results, true), {iface: 'fast6', address: '2001:db8::5'});
    assert.deepEqual(selectSpeedTestSource(results), {iface: 'fast6', address: '2001:db8::5'});
    assert.equal(selectSpeedTestSource([{id: 'default', iface: '', internet: {online: true}, addresses: [null]}]), null);
});

test('a router TCP failure does not mark a successful internet check offline', () => {
    const results = [{
        id: 'usb0',
        router: {online: false},
        internet: {online: true},
    }];
    assert.equal(classifyInternetState(results), 'online');
});

test('no connected interface is unknown rather than an outage', () => {
    assert.equal(classifyInternetState([]), 'unknown');
    assert.equal(classifyInternetState([{id: 'no-active-interface', unavailable: true}]), 'unknown');
});

test('outage state changes only after the configured consecutive failure threshold', () => {
    let previous;
    for (let failures = 1; failures < 3; failures++) {
        const result = updateEndpointState(previous, {ok: false, latency: null}, '1.1.1.1', 3, true, failures * 1000);
        previous = result.state;
        assert.equal(result.state.online, null);
        assert.equal(result.transition, null);
    }

    const outage = updateEndpointState(previous, {ok: false, latency: null}, '1.1.1.1', 3, true, 3000);
    assert.equal(outage.state.online, false);
    assert.equal(outage.state.reportedDown, true);
    assert.equal(outage.state.failureSince, 1000);
    assert.equal(outage.transition, 'failed');

    const continuing = updateEndpointState(outage.state, {ok: false, latency: null}, '1.1.1.1', 3, true);
    assert.equal(continuing.transition, null);
});

test('recovery alerts respect the recovery setting', () => {
    const down = {failures: 3, online: false, reportedDown: true, target: '1.1.1.1'};
    const quietRecovery = updateEndpointState(down, {ok: true, latency: 12}, '1.1.1.1', 3, false);
    assert.equal(quietRecovery.state.online, true);
    assert.equal(quietRecovery.transition, null);

    const announcedRecovery = updateEndpointState(down, {ok: true, latency: 12}, '1.1.1.1', 3, true);
    assert.equal(announcedRecovery.transition, 'restored');
});

test('changing a probe target starts a fresh failure streak', () => {
    const previous = {failures: 2, online: null, reportedDown: false, target: 'old-host'};
    const next = updateEndpointState(previous, {ok: false, latency: null}, 'new-host', 3, true, 9000);
    assert.equal(next.state.failures, 1);
    assert.equal(next.state.online, null);
    assert.equal(next.state.failureSince, 9000);
    assert.equal(next.transition, null);
});

test('a successful probe clears failures before the outage threshold', () => {
    const previous = {failures: 2, online: null, reportedDown: false, target: '1.1.1.1'};
    const result = updateEndpointState(previous, {ok: true, latency: 8}, '1.1.1.1', 3, true);
    assert.equal(result.state.failures, 0);
    assert.equal(result.state.online, true);
    assert.equal(result.state.failureSince, null);
    assert.equal(result.transition, null);
});

test('offline duration starts at confirmed outage, persists through checks, and clears on recovery', () => {
    assert.equal(updateOfflineSince(null, null, 1000), null);
    assert.equal(updateOfflineSince(null, false, 5000), 5000);
    assert.equal(updateOfflineSince(5000, false, 9000), 5000);
    assert.equal(updateOfflineSince(5000, true, 9000), null);
});

test('offline duration starts when the last monitored link disappears and clears on recovery', () => {
    assert.equal(offlineDurationState('unknown', true, true), false);
    assert.equal(offlineDurationState('unknown', true, false), null);
    assert.equal(offlineDurationState('unknown', false, true), null);
    assert.equal(offlineDurationState('offline', false, true), false);
    assert.equal(offlineDurationState('partial'), true);
    assert.equal(offlineDurationState('online'), true);

    let offlineSince = updateOfflineSince(null, offlineDurationState('unknown', true, true), 12_000);
    assert.equal(offlineSince, 12_000);
    offlineSince = updateOfflineSince(offlineSince, offlineDurationState('unknown', true, true), 20_000);
    assert.equal(offlineSince, 12_000);
    offlineSince = updateOfflineSince(offlineSince, offlineDurationState('online'), 25_000);
    assert.equal(offlineSince, null);
});

test('offline duration formats seconds, minutes, and hours', () => {
    assert.equal(formatOfflineDuration(1000, 8000), '7s offline');
    assert.equal(formatOfflineDuration(1000, 121000), '2m 0s offline');
    assert.equal(formatOfflineDuration(1000, 7_321_000), '2h 2m offline');
    assert.equal(formatOfflineDuration(null, 8000), null);
});

test('internet notification and sound preferences are independent by transition', () => {
    const preferences = {
        notifications: true,
        soundAlerts: true,
        recovery: true,
        notifyInternetDown: false,
        notifyInternetUp: true,
        soundInternetDown: true,
        soundInternetUp: false,
        soundFile: '/default.oga',
        soundFileDown: '/down.oga',
        soundFileUp: '/up.oga',
    };
    assert.deepEqual(getAlertPolicy('internet', 'failed', preferences), {
        notify: false, sound: true, soundFile: '/down.oga',
    });
    assert.deepEqual(getAlertPolicy('internet', 'restored', preferences), {
        notify: true, sound: false, soundFile: '/up.oga',
    });
    assert.deepEqual(getAlertPolicy('router', 'failed', preferences), {
        notify: true, sound: true, soundFile: '/default.oga',
    });
    assert.deepEqual(getAlertPolicy('internet', 'failed', {
        ...preferences, notifications: false, soundAlerts: false,
    }), {notify: false, sound: false, soundFile: '/down.oga'});
    assert.deepEqual(getAlertPolicy('internet', 'failed', {
        ...preferences, notifyInternetDown: true, soundInternetDown: false,
    }), {notify: true, sound: false, soundFile: '/down.oga'});
    assert.deepEqual(getAlertPolicy('internet', 'restored', {
        ...preferences, notifyInternetUp: false, soundInternetUp: true,
    }), {notify: false, sound: true, soundFile: '/up.oga'});
    assert.deepEqual(getAlertPolicy('internet', 'restored', {
        ...preferences, recovery: false,
    }), {notify: false, sound: false, soundFile: '/up.oga'});
    assert.deepEqual(getAlertPolicy('router', 'restored', {
        ...preferences, recovery: false,
    }), {notify: false, sound: false, soundFile: '/default.oga'});
    assert.deepEqual(getAlertPolicy('internet', 'failed', {
        ...preferences, soundFileDown: '',
    }), {notify: false, sound: true, soundFile: '/default.oga'});
});

test('alert control dependencies follow notification, sound, recovery, and per-event switches', () => {
    const enabled = {
        notifications: true,
        soundAlerts: true,
        recovery: true,
        soundInternetDown: true,
        soundInternetUp: true,
    };
    assert.deepEqual(getAlertControlSensitivity(enabled), {
        recoveryMaster: true,
        startupNotice: true,
        internetDownNotice: true,
        internetUpNotice: true,
        internetDownSound: true,
        internetUpSound: true,
        defaultSound: true,
        internetDownSoundFile: true,
        internetUpSoundFile: true,
    });
    assert.deepEqual(getAlertControlSensitivity({...enabled, notifications: false}), {
        recoveryMaster: true,
        startupNotice: false,
        internetDownNotice: false,
        internetUpNotice: false,
        internetDownSound: true,
        internetUpSound: true,
        defaultSound: true,
        internetDownSoundFile: true,
        internetUpSoundFile: true,
    });
    assert.deepEqual(getAlertControlSensitivity({...enabled, soundAlerts: false}), {
        recoveryMaster: true,
        startupNotice: true,
        internetDownNotice: true,
        internetUpNotice: true,
        internetDownSound: false,
        internetUpSound: false,
        defaultSound: false,
        internetDownSoundFile: false,
        internetUpSoundFile: false,
    });
    assert.deepEqual(getAlertControlSensitivity({...enabled, recovery: false}), {
        recoveryMaster: true,
        startupNotice: true,
        internetDownNotice: true,
        internetUpNotice: false,
        internetDownSound: true,
        internetUpSound: false,
        defaultSound: true,
        internetDownSoundFile: true,
        internetUpSoundFile: false,
    });
    assert.equal(getAlertControlSensitivity({...enabled, soundInternetDown: false}).internetDownSoundFile, false);
    assert.equal(getAlertControlSensitivity({...enabled, soundInternetUp: false}).internetUpSoundFile, false);
});

test('connectivity alert copy describes the user-visible loss and recovery', () => {
    assert.equal(formatConnectivityAlert('internet', 'failed', 'Wi-Fi · wlp0s20f3'),
        'Internet access lost on Wi-Fi · wlp0s20f3');
    assert.equal(formatConnectivityAlert('internet', 'restored', 'Wired · enp8s0'),
        'Internet access restored on Wired · enp8s0');
    assert.equal(formatConnectivityAlert('router', 'failed', 'USB tether · usb0'),
        'Router stopped responding on USB tether · usb0');
    assert.equal(formatConnectivityAlert('router', 'restored', 'USB tether · usb0'),
        'Router is responding again on USB tether · usb0');
});
