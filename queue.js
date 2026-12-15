/**
 * Queue — pure selection logic, no DOM and no audio.
 *
 * Decides which songs are "in rotation" (rating ≥ listening mode, in a
 * ticked playlist, not hidden by the explicit filter) and which one plays
 * next, in order or by weighted shuffle. Kept free of side effects so
 * digeratist/tests/ can load it in a Node vm and check the rules directly.
 *
 * Song shape (from catalog.js): { key, label, created (ISO), explicit,
 * cleanOf (the explicit original's key, on a clean version; else null),
 * playlists: [id, ...], ... }.
 */
const Queue = (() => {
    const DAY_MS = 86400000;

    // Pseudo playlist id for songs that belong to no playlist, so they can
    // be ticked / unticked in the category filter like any other.
    const UNCATEGORIZED = 'none';

    /**
     * opts: { mode, ratingOf(key) → 0..3, excludedPlaylists: Set, hideExplicit,
     *         versions (from instrumentalVersions; optional) }
     * excludedPlaylists holds the UNticked ids — stored that way so a
     * playlist added later starts out ticked for everyone.
     */
    function inRotation(song, opts) {
        const rating = opts.ratingOf(song.key);
        if (rating <= 0) return false;
        // Mode 4 (ARTIST_MODE) plays Digeratist's own favourites instead of
        // the listener's star threshold.
        if (opts.mode === ARTIST_MODE ? !song.artistFav : rating < opts.mode) return false;
        if (!explicitOk(song, opts.hideExplicit)) return false;
        if (!inSoundtrack(song, opts.soundtrack)) return false;
        return inTickedPlaylist(song, opts.excludedPlaylists, opts.versions);
    }

    /**
     * Instrumental versions (Ryan, 2026-12-07): songs whose ONLY playlist is
     * "Instrumental" — the "Yes, And... - INSTRUMENTAL" kind, a version of a
     * song with vocals — are listed, counted and played only when Instrumental
     * is the one category ticked. The game soundtracks' instrumentals are in
     * a gameplay playlist too, so they're ordinary songs.
     * Returns { id, shown, karaoke } for opts.versions; id is null when
     * there's no playlist named Instrumental. karaoke: the keys of songs that
     * are another song's karaoke track (karaokeOf). Those are never listed,
     * counted or played on their own, whatever is ticked: Karaoke plays them
     * under their song's lyrics instead (Ryan, 2026-12-08).
     */
    function instrumentalVersions(playlists, songs, excluded) {
        const karaoke = karaokeKeys(songs);
        const p = (playlists || []).find((x) => /^\s*instrumental\s*$/i.test(x.name));
        if (!p) return { id: null, shown: true, karaoke };
        // "Uncategorized" only counts as a category when it's on offer
        // (the filter lists it only when some song has no playlist).
        const looseTicked = !excluded.has(UNCATEGORIZED) && songs.some((s) => !(s.playlists || []).length);
        const shown = !excluded.has(p.id) && !looseTicked &&
            playlists.every((x) => x.id === p.id || excluded.has(x.id));
        return { id: p.id, shown, karaoke };
    }

    function isInstrumentalVersion(song, versions) {
        return !!(versions && versions.id != null && song.playlists &&
            song.playlists.length === 1 && song.playlists[0] === versions.id);
    }

    /**
     * The explicit setting picks one song of each explicit/clean pair: with
     * explicit songs shown, the clean versions (cleanOf set) are left out;
     * with them hidden, the explicit ones are, and the clean ones take over.
     */
    function explicitOk(song, hideExplicit) {
        return hideExplicit ? !song.explicit : !song.cleanOf;
    }

    /** soundtrack: 'all' (or unset) or a game slug; a song plays if it is in that game. */
    function inSoundtrack(song, soundtrack) {
        if (!soundtrack || soundtrack === 'all') return true;
        return (song.games || []).includes(soundtrack);
    }

    function inTickedPlaylist(song, excluded, versions) {
        if (versions && versions.karaoke && versions.karaoke.has(song.key)) return false;
        if (versions && !versions.shown && isInstrumentalVersion(song, versions)) return false;
        const ids = song.playlists && song.playlists.length ? song.playlists : [UNCATEGORIZED];
        for (const id of ids) if (!excluded.has(id)) return true;
        return false;
    }

    function ageDays(song, now) {
        const t = song.created ? Date.parse(song.created) : NaN;
        if (isNaN(t)) return SHUFFLE_HALF_LIFE_DAYS * 4;   // undated: treat as old, but still playable
        return Math.max(0, (now - t) / DAY_MS);
    }

    /** Newness factor: 1 for a brand-new song, decaying toward the floor. */
    function newness(song, now) {
        const decay = Math.pow(0.5, ageDays(song, now) / SHUFFLE_HALF_LIFE_DAYS);
        return SHUFFLE_WEIGHT_FLOOR + (1 - SHUFFLE_WEIGHT_FLOOR) * decay;
    }

    /** Popularity factor from the API's 0..1 percentile; missing → neutral (0.5). */
    function popularity(song) {
        const p = typeof song.pop === 'number' && isFinite(song.pop) ? Math.max(0, Math.min(1, song.pop)) : 0.5;
        return SHUFFLE_POP_MIN + (SHUFFLE_POP_MAX - SHUFFLE_POP_MIN) * p;
    }

    /**
     * Shuffle weight = newness × popularity. favorNew false (the Settings
     * switch, Ryan 2026-12-08) leaves newness out: popularity alone.
     */
    function weight(song, now, favorNew) {
        return (favorNew === false ? 1 : newness(song, now)) * popularity(song);
    }

    /**
     * Weighted random pick from `pool` among songs NOT yet played this
     * session (`played`: Set of keys) and not the current one. When every
     * song in the pool has played, returns a pick from the whole pool
     * (still never the current song) with `newCycle: true`, and the caller
     * starts a fresh bag. Returns { song, newCycle } or null for an empty
     * pool. `rand` is injectable for tests; favorNew as for weight().
     */
    function pickShuffle(pool, currentKey, played, now, rand, favorNew) {
        rand = rand || Math.random;
        if (!pool.length) return null;
        if (pool.length === 1) return { song: pool[0], newCycle: played.has(pool[0].key) };
        let candidates = pool.filter((s) => s.key !== currentKey && !played.has(s.key));
        let newCycle = false;
        if (!candidates.length) { candidates = pool.filter((s) => s.key !== currentKey); newCycle = true; }
        const weights = candidates.map((s) => weight(s, now, favorNew));
        let total = 0;
        for (const w of weights) total += w;
        let r = rand() * total;
        for (let i = 0; i < candidates.length; i++) {
            r -= weights[i];
            if (r < 0) return { song: candidates[i], newCycle };
        }
        return { song: candidates[candidates.length - 1], newCycle };
    }

    /**
     * In-order next: the first song in rotation after the current one in
     * `ordered` (the library's display order). Wraps when `wrap` is set;
     * otherwise null at the end. If the current song is not in `ordered`
     * (filtered out), starts from the top.
     */
    function pickNextInOrder(ordered, isEligible, currentKey, wrap) {
        const n = ordered.length;
        if (!n) return null;
        const start = ordered.findIndex((s) => s.key === currentKey);
        for (let step = 1; step <= n; step++) {
            const i = start + step;
            if (i >= n && !wrap) return null;
            const s = ordered[((i % n) + n) % n];
            if (isEligible(s) && (s.key !== currentKey || n === 1)) return s;
        }
        return null;
    }

    /** Titles in natural order: numbers count as numbers, so "F Word 2"
     *  comes before "F Word 10" (Ryan, 2026-12-10). */
    function byTitle(a, b) {
        // Closing brackets don't count: a space sorts before one, which put
        // "(Funk Redux)" ahead of "(Funk)" (Ryan, 2026-12-15).
        const bare = (x) => x.label.replace(/\)/g, '');
        return bare(a).localeCompare(bare(b), undefined, { numeric: true, sensitivity: 'base' });
    }

    /** Library order. sort: 'newest' | 'oldest' | 'title'. Returns a new array. */
    function sortSongs(songs, sort) {
        const by = songs.slice();
        const t = (s) => { const v = Date.parse(s.created); return isNaN(v) ? 0 : v; };
        if (sort === 'title') by.sort(byTitle);
        else if (sort === 'oldest') by.sort((a, b) => t(a) - t(b) || byTitle(a, b));
        else by.sort((a, b) => t(b) - t(a) || byTitle(a, b));
        return originalsFirst(by);
    }

    /** "Song (Tom) (Instrumental)" -> "song": the title without its bracketed tags. */
    function baseTitle(label) {
        let s = String(label || '').trim(), prev;
        do { prev = s; s = s.replace(/\s*\([^()]*\)\s*$/, ''); } while (s !== prev && s);
        return (s || prev).toLowerCase();
    }

    /**
     * Parenthesized versions follow their original (Ryan, 2026-12-07): when
     * a song titled "X" exists, "X" and every "X (...)" are gathered where the
     * first of them falls in the sorted order, the original leading and the
     * versions after it in their sorted order.
     */
    function originalsFirst(sorted) {
        const originals = new Map();
        for (const s of sorted) {
            const label = String(s.label || '').trim().toLowerCase();
            if (label === baseTitle(s.label) && !originals.has(label)) originals.set(label, s);
        }
        const groups = new Map();
        for (const s of sorted) {
            const b = baseTitle(s.label);
            if (!originals.has(b)) continue;
            if (!groups.has(b)) groups.set(b, []);
            if (s !== originals.get(b)) groups.get(b).push(s);
        }
        const out = [], done = new Set();
        for (const s of sorted) {
            const b = baseTitle(s.label);
            if (!groups.has(b)) { out.push(s); continue; }
            if (done.has(b)) continue;
            done.add(b);
            out.push(originals.get(b), ...groups.get(b));
        }
        return out;
    }

    /**
     * Karaoke (Ryan, 2026-12-08): a song's instrumental version is the
     * instrumental titled "<its title> - INSTRUMENTAL". A clean version has
     * its original's title, so it gets the same one. Only songs with lyrics
     * have one (karaoke is singing along to them). → song or null.
     */
    function karaokeOf(song, songs) {
        if (!song || song.instrumental || !song.lyrics) return null;
        const want = String(song.label || '').trim().toLowerCase();
        for (const s of songs || []) {
            if (!s.instrumental || s === song) continue;
            const m = /^(.*?)\s*-\s*instrumental\s*$/i.exec(String(s.label || '').trim());
            if (m && m[1].toLowerCase() === want) return s;
        }
        return null;
    }

    /** The keys of every song that is some song's karaoke track (karaokeOf), in one pass. */
    function karaokeKeys(songs) {
        const titles = new Set();
        for (const s of songs || []) if (!s.instrumental && s.lyrics) titles.add(String(s.label || '').trim().toLowerCase());
        const keys = new Set();
        for (const s of songs || []) {
            if (!s.instrumental) continue;
            const m = /^(.*?)\s*-\s*instrumental\s*$/i.exec(String(s.label || '').trim());
            if (m && titles.has(m[1].toLowerCase())) keys.add(s.key);
        }
        return keys;
    }

    /** When a song became available: the later of when it was made and when it was added. */
    function arrivedAt(song) {
        const c = Date.parse(song.created), a = Date.parse(song.added);
        const v = Math.max(isNaN(c) ? 0 : c, isNaN(a) ? 0 : a);
        return v || 0;
    }

    /**
     * Songs that arrived after `since` (ms), oldest first — the "new since
     * your last listen" queue. No `since` (first visit) → none: everything
     * is new to a first-time listener, so nothing jumps the line.
     */
    function newSince(songs, since) {
        if (!since) return [];
        return songs.filter((s) => arrivedAt(s) > since)
                    .sort((a, b) => arrivedAt(a) - arrivedAt(b));
    }

    /**
     * Filters for the new-song queue: the listening mode is skipped (a new
     * song sits at the default rating, so a Favorites-only listener would
     * otherwise never hear it), but 0 stars, unticked playlists and the
     * explicit filter still apply.
     */
    function newQueueEligible(song, opts) {
        if (opts.ratingOf(song.key) <= 0) return false;
        if (!explicitOk(song, opts.hideExplicit)) return false;
        if (!inSoundtrack(song, opts.soundtrack)) return false;
        return inTickedPlaylist(song, opts.excludedPlaylists, opts.versions);
    }

    return { instrumentalVersions, isInstrumentalVersion, karaokeOf, karaokeKeys, UNCATEGORIZED, arrivedAt, newSince, newQueueEligible, inRotation, explicitOk, inSoundtrack, inTickedPlaylist, newness, popularity, weight,
             pickShuffle, pickNextInOrder, sortSongs };
})();
