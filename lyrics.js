/**
 * Lyrics — one song's timed lyrics, fetched when it plays (Ryan, 2026-12-07:
 * "each line appears as it is being sung").
 *
 * The catalogue only flags songs that have them (song.lyrics: 2 = timed,
 * 1 = words only, 0/absent = none); the lines come from the umbrella API,
 * /api/digeratist/lyrics/<key>, as [{ x: 'line', t: seconds }, { x: '' }, ...]
 * where x '' is a gap between sections and a line with no t isn't timed.
 * A timed line may also carry w: when each of its space-separated words
 * begins (2026-12-08), for the word highlight.
 * Timings are made on the admin Lyrics page and by oi-music/align-lyrics.py.
 *
 * No DOM here: lineAt is checked by digeratist/tests.
 */
const Lyrics = (() => {
    // Light a line up this much before its time: the eye is slower than the ear.
    const LEAD_S = 0.15;
    // Words need less: they're short, and the highlight should land on the beat.
    const WORD_LEAD_S = 0.05;

    const cache = new Map();   // key → Promise<lines | null>

    function get(song) {
        if (!song || !song.lyrics) return Promise.resolve(null);
        if (!cache.has(song.key)) {
            const p = fetch(`${AppConfig.API}/api/digeratist/lyrics/${encodeURIComponent(song.key)}`)
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => (d && Array.isArray(d.lines) ? d.lines : null))
                .catch(() => { cache.delete(song.key); return null; });   // offline: try again next time
            cache.set(song.key, p);
        }
        return cache.get(song.key);
    }

    /** Index of the line being sung at t seconds (the last timed line started), or -1. */
    function lineAt(lines, t) {
        let idx = -1;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l.x || l.t == null) continue;
            if (l.t - LEAD_S <= t) idx = i; else break;
        }
        return idx;
    }

    /** The line's words, when it has a start time for each of them; else null. */
    function words(line) {
        if (!line || !line.x || !Array.isArray(line.w)) return null;
        const ws = line.x.split(/\s+/).filter(Boolean);
        return ws.length === line.w.length ? ws : null;
    }

    /** Index of the word being sung at t seconds in a line with word times, or -1. */
    function wordAt(line, t) {
        let idx = -1;
        if (!line || !Array.isArray(line.w)) return idx;
        for (let i = 0; i < line.w.length; i++) {
            if (line.w[i] - WORD_LEAD_S <= t) idx = i; else break;
        }
        return idx;
    }

    function timed(lines) { return !!lines && lines.some((l) => l.x && l.t != null); }

    /** The catalogue changed: a fix made on the admin page shows on the next fetch. */
    function clear() { cache.clear(); }

    return { get, lineAt, words, wordAt, timed, clear, LEAD_S };
})();
