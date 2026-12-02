export function playFirstAvailableSound(paths, tryPlay) {
    for (const path of [...new Set(paths.filter(Boolean))]) {
        if (tryPlay(path))
            return path;
    }
    return null;
}
