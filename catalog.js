/**
 * Catalog — the song list, from the umbrella API's songs DB.
 *
 * The API runs on Render and can take 30–60 s to wake from cold, so the
 * last good catalogue is cached in localStorage: a returning listener gets
 * music instantly, and the fresh copy replaces it in the background.
 */
const Catalog = (() => {
    const CACHE_KEY = PROJECT_SLUG + '_catalog_v1';

    let songs = [];
    let playlists = [];
    let byKey = new Map();

    function apply(data) {
        songs = (data.songs || []).filter((s) => s && s.key && s.filename);
        playlists = data.playlists || [];
        byKey = new Map(songs.map((s) => [s.key, s]));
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
        const res = await fetch(AppConfig.API + '/api/digeratist/catalog', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const json = JSON.stringify(data);
        let previous = null;
        try { previous = localStorage.getItem(CACHE_KEY); } catch (e) {}
        try { localStorage.setItem(CACHE_KEY, json); } catch (e) {}
        apply(data);
        return json !== previous;
    }

    function audioUrl(song) { return AppConfig.MUSIC_BASE_URL + encodeURIComponent(song.filename); }

    return {
        readCache, refresh, audioUrl,
        all: () => songs,
        playlists: () => playlists,
        get: (key) => byKey.get(key) || null,
        playlistName: (id) => { const p = playlists.find((x) => x.id === id); return p ? p.name : ''; },
    };
})();
