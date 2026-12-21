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
    // A word the aligner couldn't hear gets stuck to something far later: 242
    // words across the catalogue started 4 s to over a minute after the word
    // before them in their line ("dead" in Fuck Spiders lit 14 s late, Ryan
    // 2026-12-08). Past this gap a word is taken to follow the one before it
    // at the line's usual spacing.
    const WORD_GAP_MAX_S = 4;
    const WORD_STEP_S = 0.4;   // that spacing when the line has none to go by
    // Words starting closer together than this are spread out (see wordTimes).
    const MIN_WORD_S = 0.1;
    // How long a word is taken to last when no later one says: only starts are
    // stored. The highlight on a word fades after this, too.
    const WORD_HOLD_S = 1;
    // Lines the song doesn't sing as written (a repeat Suno skipped) are still
    // placed by the aligner, crammed against their neighbours: 59 songs have
    // runs of lines a fraction of a second apart, which flashed past (Ryan,
    // 2026-12-08, What The Flock). A line that starts less than this before
    // the next timed line can't have been sung there, so it never lights.
    const CRAM_S = 0.5;

    const cache = new Map();   // key → Promise<lines | null>

    // Suno's lyric text breaks lines where commas were, and keeps its stage
    // directions in brackets beside the sung words (Ryan, 2026-12-11). So a
    // quote loses its tag ('"Say it again' / '" he growls'), a direction can
    // run over two lines ('[spoken' / 'Half-laughing]'), and 78 lines read
    // like '[low vocal register] Careful what you call him'. Shown tidied,
    // stored data untouched: bracketed words are dropped with their word
    // times (a bracket left open carries on into the next line), a line left
    // with nothing is dropped, and a line that starts with a closing quote
    // is joined to the line before it.
    const CLOSE_QUOTE = /^["”’]+(?=\s|$)/;
    function tidy(lines) {
        const out = [];
        let inBracket = false;
        for (let li = 0; li < lines.length; li++) {
            const l = lines[li];
            if (!l || !l.x) {
                inBracket = false;
                if (out.length && out[out.length - 1].x) out.push({ x: '' });
                continue;
            }
            const ws = l.x.split(/\s+/).filter(Boolean);
            const hasW = l.t != null && Array.isArray(l.w) && l.w.length === ws.length;
            // src: each kept word's [stored line, word] (for the timing editor).
            const xs = [], w = [], src = [];
            ws.forEach((word, i) => {
                let kept = '';
                for (const ch of word) {
                    if (ch === '[') inBracket = true;
                    else if (ch === ']') inBracket = false;
                    else if (!inBracket) kept += ch;
                }
                if (kept) { xs.push(kept); src.push([li, i]); if (hasW) w.push(l.w[i]); }
            });
            if (!xs.length) continue;
            // A first word the aligner heard far too early: the line lit
            // seconds before it was sung ("George" 7.6 s before "Harrison sat
            // and wrote...", Ryan 2026-12-11; 19 lines). With two or more words
            // after it to go by, it moves up to just before the second word,
            // and the line's time with it. (A late word is handled in wordTimes.)
            // Not on a line timed by hand (h, from the timing editor): there a
            // long gap is meant (Ryan, 2026-12-21: words snapped back).
            if (hasW && !l.h && w.length >= 3 && w[1] - w[0] > WORD_GAP_MAX_S) {
                w[0] = w[1] - Math.min(Math.max(w[2] - w[1], MIN_WORD_S), WORD_STEP_S);
            }
            const n = { x: xs.join(' ') };
            // Hidden from JSON and comparisons: only lyric-editor.js reads them.
            Object.defineProperty(n, 'src', { value: src, writable: true });
            Object.defineProperty(n, 'srcLine', { value: li });
            if (l.t != null) {
                n.t = hasW ? w[0] : l.t;
                if (hasW) n.w = w;
                if (l.h) n.h = 1;
            }
            const prev = out[out.length - 1];
            const q = n.x.match(CLOSE_QUOTE);
            if (q && prev && prev.x) {
                const rest = n.x.slice(q[0].length).trim();
                prev.x += q[0] + (rest ? ' ' + rest : '');
                if (rest) {
                    prev.src = prev.src.concat(n.src.slice(1));
                    if (prev.w && n.w) prev.w = prev.w.concat(n.w.slice(1));
                    else delete prev.w;
                    if (!n.h) delete prev.h;
                }
                if (prev.t == null && n.t != null) prev.t = n.t;
                continue;
            }
            out.push(n);
        }
        while (out.length && !out[out.length - 1].x) out.pop();
        return out;
    }

    // A redacted word (Ryan, 2026-12-11): N3UR0LƎSE's text is binary, but
    // "Kalamazoo" is plainly sung, so the bots' plot shows through only while
    // they say it. Written in the line as {cover|reveal} inside one word
    // ("{0011111001011001|Kalamazoo},"; no spaces in either half, so word
    // times still count one word): the cover shows, and the reveal from the
    // moment that word is sung until the next line comes. Without word times
    // it stays covered. The games' lyrics-line.js does the same.
    const REDACTED = /\{([^{}|]*)\|([^{}]*)\}/g;
    function face(word, reveal) { return word.replace(REDACTED, reveal ? '$2' : '$1'); }

    function get(song) {
        if (!song || !song.lyrics) return Promise.resolve(null);
        if (!cache.has(song.key)) {
            // Never the browser's own copy: the API lets it keep one for 5
            // minutes, so timings just saved were replaced by the old ones at
            // the next catalogue refresh or reload (Ryan, 2026-12-16).
            const p = fetch(`${AppConfig.API}/api/digeratist/lyrics/${encodeURIComponent(song.key)}${Catalog.query()}`, { cache: 'no-cache' })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => (d && Array.isArray(d.lines) ? tidy(d.lines) : null))
                .catch(() => { cache.delete(song.key); return null; });   // offline: try again next time
            cache.set(song.key, p);
        }
        return cache.get(song.key);
    }

    /** Indexes of crammed lines (see CRAM_S), worked out once per song. */
    function crammed(lines) {
        if (lines._cram) return lines._cram;
        const out = new Set();
        let prev = -1;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l.x || l.t == null) continue;
            if (prev >= 0 && !lines[prev].h && l.t - lines[prev].t < CRAM_S) out.add(prev);
            prev = i;
        }
        Object.defineProperty(lines, '_cram', { value: out });
        return out;
    }

    /** Index of the line being sung at t seconds (the last timed line started), or -1. */
    function lineAt(lines, t) {
        let idx = -1;
        const cram = crammed(lines);
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l.x || l.t == null || cram.has(i)) continue;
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

    /**
     * The line's word start times with stranded words pulled back (see
     * WORD_GAP_MAX_S; not on a line timed by hand, h), or null. Kept on the
     * line so it's worked out once.
     */
    function wordTimes(line) {
        if (!line || !Array.isArray(line.w)) return null;
        if (line._w && line._wFrom === line.w) return line._w;
        const w = line.w.slice();
        const gaps = [];
        for (let i = 1; i < w.length; i++) {
            const g = w[i] - w[i - 1];
            if (g > 0 && g <= WORD_GAP_MAX_S) gaps.push(g);
        }
        gaps.sort((a, b) => a - b);
        const step = gaps.length ? gaps[gaps.length >> 1] : WORD_STEP_S;
        for (let i = 1; i < w.length; i++) {
            if (!line.h && w[i] - w[i - 1] > WORD_GAP_MAX_S) w[i] = w[i - 1] + step;
        }
        // Words the aligner started at (almost) the same moment never lit: the
        // highlight went straight past them ("Her" in "(In Her hands)", Ryan
        // 2026-12-11; 1829 words, 3 % of the catalogue). A run of words each
        // starting less than MIN_WORD_S after the one before shares out the
        // time up to the next word evenly; a run that ends the line takes the
        // line's usual spacing (kept between 0.2 and WORD_STEP_S).
        for (let i = 1; i < w.length; i++) {
            if (w[i] - w[i - 1] >= MIN_WORD_S) continue;
            const a = i - 1;
            let b = i;
            while (b + 1 < w.length && w[b + 1] - w[b] < MIN_WORD_S) b++;
            const n = b - a + 1;
            const end = b + 1 < w.length ? w[b + 1] : w[a] + n * Math.min(Math.max(step, 0.2), WORD_STEP_S);
            for (let k = 1; k < n; k++) w[a + k] = w[a] + k * (end - w[a]) / n;
            i = b;
        }
        line._w = w; line._wFrom = line.w;
        return w;
    }

    /** Index of the word being sung at t seconds in a line with word times, or -1. */
    function wordAt(line, t) {
        let idx = -1;
        const w = wordTimes(line);
        if (!w) return idx;
        for (let i = 0; i < w.length; i++) {
            if (w[i] - WORD_LEAD_S <= t) idx = i; else break;
        }
        return idx;
    }

    function timed(lines) { return !!lines && lines.some((l) => l.x && l.t != null); }

    /**
     * When the last timed line is over, in seconds, or null with no timed
     * line. An estimate, as no end times are stored: WORD_HOLD_S after its
     * last word starts, or after the words' usual spacing without word times.
     */
    function endAt(lines) {
        for (let i = lines ? lines.length - 1 : -1; i >= 0; i--) {
            const l = lines[i];
            if (!l.x || l.t == null) continue;
            const w = words(l) && wordTimes(l);
            const last = w ? w[w.length - 1] : l.t + (l.x.split(/\s+/).filter(Boolean).length - 1) * WORD_STEP_S;
            return last + WORD_HOLD_S;
        }
        return null;
    }

    /** The timing editor's lines for a song: shown at once, before (or without) a save. */
    function put(key, lines) { cache.set(key, Promise.resolve(lines)); }

    /** The catalogue changed: a fix made on the admin page shows on the next fetch. */
    function clear() { cache.clear(); }

    return { get, tidy, face, lineAt, words, wordAt, wordTimes, crammed, timed, endAt, put, clear, LEAD_S, WORD_GAP_MAX_S, CRAM_S, WORD_HOLD_S };
})();
