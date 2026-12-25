// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Nitin Jangra
export function playFirstAvailableSound(paths, tryPlay) {
    for (const path of [...new Set(paths.filter(Boolean))]) {
        if (tryPlay(path))
            return path;
    }
    return null;
}
