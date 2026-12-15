/**
 * Catalog — the song list, from the umbrella API's songs DB.
 *
 * The API runs on Render and can take 30–60 s to wake from cold, so the
 * last good catalogue is cached in localStorage: a returning listener gets
 * music instantly, and the fresh copy replaces it in the background.
 *
 * Playlists meant for invited listeners (AUDIENCE_PLAYLISTS) are taken out
 * here, for everyone without the tag or ?track=false, so nothing else in the app has to know.
 * The cache keeps the full catalogue: the tag can change between visits.
 *
 * The API tailors the catalogue by audience too, so query() says who's asking.
 */
const Catalog = (() => {
    const CACHE_KEY = PROJECT_SLUG + '_catalog_v1';

    let songs = [];
    let playlists = [];
    let byKey = new Map();
    let everything = [];   // every song, hidden ones too
    let stamp = null;   // the API's catalogue fingerprint for what's applied

    function apply(data) {
        stamp = data.stamp || null;
        everything = (data.songs || []).filter((s) => s && s.key && s.filename);
        ({ songs, playlists } = forAudience(everything, data.playlists || [], Audience.get(), Tracking.optedOut()));
        byKey = new Map(songs.map((s) => [s.key, s]));
    }

    /** What a listener with this audience tag (or null) gets; own: Digeratist's own browser. */
    function forAudience(allSongs, allPlaylists, tag, own) {
        const hidden = new Set(allPlaylists.filter((p) => {
            const tags = AUDIENCE_PLAYLISTS[String(p.name || '').trim().toLowerCase()];
            return tags && !own && !tags.includes(tag);
        }).map((p) => p.id));
        if (!hidden.size) return { songs: allSongs, playlists: allPlaylists };
        const out = [];
        for (const s of allSongs) {
            const ids = s.playlists || [];
            if (!ids.some((id) => hidden.has(id))) { out.push(s); continue; }
            const left = ids.filter((id) => !hidden.has(id));
            if (left.length) out.push(Object.assign({}, s, { playlists: left }));
        }
        return { songs: out, playlists: allPlaylists.filter((p) => !hidden.has(p.id)) };
    }

    /** Who is asking, for the API: '?track=false', '?aud=<tag>' or ''. */
    function query() {
        if (Tracking.optedOut()) return '?track=false';
        const tag = Audience.get();
        return tag ? '?aud=' + encodeURIComponent(tag) : '';
    }

    function readCache() {
        try {
            const raw = localStorage.getItem(CACHE_KEY);
            if (raw) { apply(JSON.parse(raw)); return songs.length > 0; }
        } catch (e) {}
        return false;
    }

    /** Resolves true when fresh data arrived (and differs from what was cached). */
    async function refresh() {
        const res = await fetch(AppConfig.API + '/api/digeratist/catalog' + query(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const json = JSON.stringify(data);
        let previous = null;
        try { previous = localStorage.getItem(CACHE_KEY); } catch (e) {}
        try { localStorage.setItem(CACHE_KEY, json); } catch (e) {}
        apply(data);
        return json !== previous;
    }

    /**
     * Resolves true when the API's fingerprint differs from the applied
     * catalogue's: something changed, so refresh(). A catalogue from before
     * the API sent a fingerprint counts as changed once, to pick one up.
     */
    async function changed() {
        const res = await fetch(AppConfig.API + '/api/digeratist/catalog/stamp', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        return !!data.stamp && data.stamp !== stamp;
    }

    function audioUrl(song) { return AppConfig.MUSIC_BASE_URL + encodeURIComponent(song.filename); }

    return {
        readCache, refresh, changed, audioUrl, query,
        all: () => songs,
        everything: () => everything,   // for publishing favourites only
        playlists: () => playlists,
        get: (key) => byKey.get(key) || null,
        playlistName: (id) => { const p = playlists.find((x) => x.id === id); return p ? p.name : ''; },
    };
})();
