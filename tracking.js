/**
 * Tracking — anonymous listening stats for the admin page
 * (official-intelligence.art/admin/digeratist/).
 *
 * The listener id is a random UUID kept in localStorage. Nothing personal
 * is sent. Fire-and-forget: a failure never blocks playback.
 *
 * SUPPRESSION (universal rule 0 — dev loads must not reach production stats):
 *   - localhost / 127.0.0.1 / file://
 *   - ?track=false — sticky per browser (persists; ?track=true clears)
 * Bots are dropped server-side.
 */
const Tracking = (() => {
    const ID_KEY = PROJECT_SLUG + '_listenerId_v1';
    const OPT_OUT_KEY = PROJECT_SLUG + '_trackOptOut_v1';

    let on = false;
    let optedOut = false;    // ?track=false, now or on an earlier visit
    let listenerId = null;
    let sharedSong = null;   // ?song=<key>: arrived on a shared song link

    function uuid() {
        if (crypto && crypto.randomUUID) return crypto.randomUUID();
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = Math.random() * 16 | 0;
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    }

    function readOptOut() {
        const flag = new URLSearchParams(location.search).get('track');
        try {
            if (flag === 'false') localStorage.setItem(OPT_OUT_KEY, '1');
            if (flag === 'true') localStorage.removeItem(OPT_OUT_KEY);
            return localStorage.getItem(OPT_OUT_KEY) === '1';
        } catch (e) {
            return flag === 'false';
        }
    }

    function decideEnabled() {
        const host = location.hostname;
        if (location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;
        // Automated browsers (Netlify's deploy screenshots, Puppeteer/Playwright/
        // Selenium) set this even when their user-agent passes for plain Chrome,
        // which the API's bot filter can't catch. Each one arrives with empty
        // storage, so it would count as a new visitor every time.
        if (navigator.webdriver) return false;
        // Netlify's per-deploy addresses (<id>--digeratist.netlify.app) are
        // each a separate origin with separate storage: a fresh id per deploy.
        if (host.includes('--')) return false;
        return !optedOut;
    }

    function getListenerId() {
        try {
            let id = localStorage.getItem(ID_KEY);
            if (!id) { id = uuid(); localStorage.setItem(ID_KEY, id); }
            return id;
        } catch (e) {
            return uuid();   // private mode: a per-load id is still better than none
        }
    }

    function device() {
        const ua = navigator.userAgent || '';
        if (/iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'tablet';
        if (/Mobi|Android|iPhone/i.test(ua)) return 'mobile';
        return 'desktop';
    }

    function installed() {
        try {
            return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
        } catch (e) { return false; }
    }

    /** POST JSON; resolves true on a 2xx. keepalive lets it outlive a closing page. */
    async function post(path, body) {
        if (!on) return false;
        try {
            const res = await fetch(AppConfig.API + path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(Object.assign({ listener_id: listenerId }, body)),
                keepalive: true,
            });
            return res.ok;
        } catch (e) { return false; }
    }

    function init() {
        optedOut = readOptOut();
        on = decideEnabled();
        listenerId = getListenerId();

        // ?via=<platform> marks an arrival through a shared link. Read it,
        // then strip it (and ?track) from the address bar so a bookmark or
        // a re-share doesn't re-attribute later visits.
        // ?song=<key> (a shared song link) is read and stripped the same way;
        // the player opens on that song (sharedSong()).
        const params = new URLSearchParams(location.search);
        const via = params.get('via');
        sharedSong = params.get('song') || null;
        if (params.has('via') || params.has('track') || params.has('song')) {
            params.delete('via'); params.delete('track'); params.delete('song');
            const q = params.toString();
            try { history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); } catch (e) {}
        }
        post('/api/digeratist/visit', {
            via: via || null, song: sharedSong, device: device(), installed: installed(),
            language: (typeof I18n !== 'undefined') ? I18n.getLanguage() : null,
            // ?aud=<tag> (audience.js): family / friends links. Sticky per browser.
            audience: (typeof Audience !== 'undefined' && Audience.get()) || null,
        });
    }

    return {
        init, post,
        enabled: () => on,
        optedOut: () => optedOut,   // also shows every playlist (catalog.js)
        listen: (songKey) => post('/api/digeratist/listen', { song: songKey }),
        share: (platform, songKey) => post('/api/digeratist/event', { kind: 'share', detail: platform, song: songKey || null }),
        sharedSong: () => sharedSong,
        suno: (which) => post('/api/digeratist/event', { kind: 'suno', detail: which }),
        game: (slug) => post('/api/digeratist/event', { kind: 'game', detail: slug }),
    };
})();
