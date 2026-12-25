// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
// Bluetooth (PAN) devices report the remote MAC from get_iface(); the kernel
// interface carrying traffic (e.g. bnep0) is get_ip_iface().
export function deviceIfaceName(device) {
    const ipIface = typeof device.get_ip_iface === 'function' ? device.get_ip_iface() : null;
    return ipIface || device.get_iface();
}

export function isActiveInterfaceDevice(device, activatedState, selection = 'all') {
    if (!device || typeof device.get_state !== 'function' || typeof device.get_iface !== 'function')
        return false;

    const iface = deviceIfaceName(device);
    return Boolean(iface) && iface !== 'lo' &&
        device.get_state() === activatedState &&
        (selection === 'all' || selection === iface || selection === device.get_iface());
}

export function isUsableInterfaceAddress(address) {
    return typeof address === 'string' && address.length > 0 &&
        !address.startsWith('127.') && address !== '::1';
}

export function classifyInternetState(results) {
    if (results.length === 1 && results[0].id === 'no-active-interface')
        return 'unknown';
    if (results.length && results.every(result => result.unavailable))
        return 'offline';

    const states = results.map(item => item.internet?.online);
    if (!states.length || states.every(state => state === null || state === undefined))
        return 'unknown';
    if (states.every(state => state === true))
        return 'online';
    if (states.some(state => state === true))
        return 'partial';
    if (states.every(state => state === false))
        return 'offline';
    return 'unknown';
}

export function internetAlertTransition(previousResults, currentResults, outageAlerted = false) {
    let current = classifyInternetState(currentResults);
    const hadPreviousLinks = previousResults.some(result => result.id !== 'no-active-interface');
    const hasCurrentLinks = currentResults.some(result => result.id !== 'no-active-interface');
    if (!hasCurrentLinks && hadPreviousLinks)
        current = 'offline';

    if (current === 'offline' && !outageAlerted)
        return 'failed';
    if (outageAlerted && (current === 'online' || current === 'partial'))
        return 'restored';
    return null;
}

export function formatInternetAlert(transition) {
    return transition === 'restored'
        ? 'Internet access is available again'
        : 'Internet access is unavailable';
}

export function bestInternetLatency(results) {
    const latencies = results
        .filter(result => result.internet?.online === true && Number.isFinite(result.internet.latency))
        .map(result => result.internet.latency);
    return latencies.length ? Math.min(...latencies) : null;
}

export function selectSpeedTestSource(results, preferIpv6 = null) {
    const candidates = results
        .filter(result => result.internet?.online === true && result.iface && Array.isArray(result.addresses))
        .sort((a, b) => (a.internet.latency ?? Infinity) - (b.internet.latency ?? Infinity));
    for (const result of candidates) {
        const addresses = result.addresses.filter(item => item?.address &&
            (preferIpv6 === null || item.ipv6 === preferIpv6));
        const address = addresses.find(item => item.ipv6 === false) ?? addresses[0];
        if (address)
            return {iface: result.iface, address: address.address};
    }
    return null;
}

export function describeInternetState(state) {
    switch (state) {
    case 'online': return 'Internet is reachable';
    case 'partial': return 'Internet is available on some links';
    case 'offline': return 'No internet connection';
    default: return 'Checking connection';
    }
}

export function internetDotState(state, {checkError = false, noActiveInterfaces = false, bestLatency = null} = {}) {
    if (checkError || noActiveInterfaces || state === 'unknown')
        return 'unknown';
    if (state === 'partial')
        return 'partial';
    if (state === 'offline')
        return 'offline';
    if (state === 'online' && Number.isFinite(bestLatency))
        return bestLatency > 100 ? 'offline' : bestLatency >= 40 ? 'partial' : 'online';
    return 'unknown';
}

export function updateEndpointState(previous, result, target, failureThreshold, alertRecovery, now = Date.now()) {
    const state = previous
        ? {...previous}
        : {failures: 0, online: null, reportedDown: false, failureSince: null};

    if (state.target !== undefined && state.target !== target) {
        state.failures = 0;
        state.online = null;
        state.reportedDown = false;
        state.failureSince = null;
    }

    let transition = null;
    const wasReportedDown = state.reportedDown;
    if (result.ok) {
        state.failures = 0;
        state.online = true;
        state.reportedDown = false;
        state.failureSince = null;
        if (wasReportedDown && alertRecovery)
            transition = 'restored';
    } else {
        if (state.failures === 0)
            state.failureSince = now;
        state.failures++;
        if (state.failures >= failureThreshold) {
            state.online = false;
            state.reportedDown = true;
            if (!wasReportedDown)
                transition = 'failed';
        }
    }

    return {state, transition};
}

export function updateOfflineSince(previousOfflineSince, online, now) {
    if (online === true)
        return null;
    if (online !== false)
        return previousOfflineSince ?? null;
    return previousOfflineSince ?? now;
}

export function offlineDurationState(internetState, noActiveInterfaces = false, hadActiveInterfaces = false) {
    if (internetState === 'online' || internetState === 'partial')
        return true;
    if (internetState === 'offline' || (noActiveInterfaces && hadActiveInterfaces))
        return false;
    return null;
}

export function formatOfflineDuration(startedAt, now) {
    if (!startedAt)
        return null;
    const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours)
        return `${hours}h ${minutes}m offline`;
    if (minutes)
        return `${minutes}m ${seconds}s offline`;
    return `${seconds}s offline`;
}

export function getAlertPolicy(endpoint, transition, preferences) {
    const isInternet = endpoint === 'internet';
    const isDown = transition === 'failed';
    const notifyKey = isDown ? 'notifyInternetDown' : 'notifyInternetUp';
    const soundKey = isDown ? 'soundInternetDown' : 'soundInternetUp';
    const customSound = isDown ? preferences.soundFileDown : preferences.soundFileUp;
    const recoveryAllowed = transition !== 'restored' || preferences.recovery !== false;
    return {
        notify: Boolean(preferences.notifications) && recoveryAllowed && (!isInternet || preferences[notifyKey] !== false),
        sound: Boolean(preferences.soundAlerts) && recoveryAllowed && (!isInternet || preferences[soundKey] !== false),
        soundFile: isInternet ? (customSound || preferences.soundFile || '') : (preferences.soundFile || ''),
    };
}

export function getAlertControlSensitivity(preferences) {
    const notifications = Boolean(preferences.notifications);
    const sounds = Boolean(preferences.soundAlerts);
    const recovery = Boolean(preferences.recovery);
    return {
        recoveryMaster: notifications || sounds,
        startupNotice: notifications,
        internetDownNotice: notifications,
        internetUpNotice: notifications && recovery,
        internetDownSound: sounds,
        internetUpSound: sounds && recovery,
        defaultSound: sounds,
        internetDownSoundFile: sounds && Boolean(preferences.soundInternetDown),
        internetUpSoundFile: sounds && recovery && Boolean(preferences.soundInternetUp),
    };
}

export function formatConnectivityAlert(endpoint, transition, interfaceLabel) {
    const recovered = transition === 'restored';
    const subject = endpoint === 'internet'
        ? recovered ? 'Internet access restored' : 'Internet access lost'
        : recovered ? 'Router is responding again' : 'Router stopped responding';
    return `${subject} on ${interfaceLabel}`;
}
