/**
 * Settings — persisted listener preferences, saved and restored the way the
 * games do it: one localStorage key per setting, `<slug>_setting_<name>`,
 * booleans as 'true' / 'false', numbers as strings. Every access is wrapped
 * in try/catch (private mode and full quotas throw).
 *
 * Also owns the settings popup (volume, explicit filter, language, reset).
 */
const Settings = (() => {
    const PREFIX = PROJECT_SLUG + '_setting_';

    // name → default. The type of the default decides how a stored value parses.
    const DEFAULTS = {
        mode: DEFAULT_MODE,            // listening mode: 1 / 2 / 3 stars, or 4 = Digeratist's Favorites (ARTIST_MODE)
        soundtrack: 'all',             // 'all' or a game slug (GAMES in config.js)
        shuffle: false,                // off for a new listener: newest first, in order (Ryan, 2026-12-06)
        repeat: 'all',                 // 'off' | 'all' | 'one'
        volume: 1,
        muted: false,
        hideExplicit: false,
        shuffleNewer: true,            // shuffle favours newer songs (switchable since 2026-12-08)
        karaoke: false,                // play a song's instrumental version under its lyrics, where it has one
        showLyrics: true,              // lyrics over the cover, for songs that have them (on by default: Ryan, 2026-12-07)
        sort: 'newest',                // 'newest' | 'oldest' | 'title'
        view: 'music',                 // 'music' | 'blogs': the title's toggle, kept between visits (Ryan, 2026-12-11)
        excludedPlaylists: '[]',       // JSON array of UNticked playlist ids
        lastSong: '',
        lastPosition: 0,
        lastCounted: false,            // that play of lastSong already counted as a listen
        lastPlayedAt: 0,               // ms; drives the "new since your last listen" queue
        newQueue: '[]',                // JSON array of song keys still waiting in that queue
    };

    const listeners = [];

    function read(name) {
        const def = DEFAULTS[name];
        let raw = null;
        try { raw = localStorage.getItem(PREFIX + name); } catch (e) {}
        if (raw === null) return def;
        if (typeof def === 'boolean') return raw === 'true';
        if (typeof def === 'number') { const n = parseFloat(raw); return isNaN(n) ? def : n; }
        return raw;
    }

    function write(name, value) {
        try { localStorage.setItem(PREFIX + name, String(value)); } catch (e) {}
        for (const fn of listeners) fn(name, value);
    }

    function readJson(name) {
        try { const v = JSON.parse(read(name)); return Array.isArray(v) ? v : []; }
        catch (e) { return []; }
    }
    function writeJson(name, value) { write(name, JSON.stringify(value)); }

    function onChange(fn) { listeners.push(fn); }

    // A setting changed in another window of the app: settings are read
    // live from storage, so only the screen needs telling (mode buttons,
    // list, shuffle state). Position / queue bookkeeping isn't forwarded.
    try {
        window.addEventListener('storage', (e) => {
            if (!e.key || !e.key.startsWith(PREFIX)) return;
            const name = e.key.slice(PREFIX.length);
            if (!(name in DEFAULTS) || /^last|^newQueue$/.test(name)) return;
            for (const fn of listeners) fn(name, read(name));
        });
    } catch (e) {}

    // ── Popup ──────────────────────────────────────────────────────
    function openPopup() {
        const vol = document.getElementById('settingVolume');
        vol.value = Math.round(read('volume') * 100);
        document.getElementById('settingMuted').checked = read('muted');
        document.getElementById('settingExplicit').checked = read('hideExplicit');
        document.getElementById('settingShuffleNewer').checked = read('shuffleNewer');
        const lang = document.getElementById('settingLanguage');
        lang.value = I18n.getLanguage();
        UI.openOverlay('settingsOverlay');
    }

    function initPopup() {
        const lang = document.getElementById('settingLanguage');
        const langs = I18n.getSupportedLanguages();
        lang.innerHTML = Object.keys(langs).map((c) => `<option value="${c}">${langs[c]}</option>`).join('');
        lang.addEventListener('change', () => { I18n.setLanguage(lang.value); UI.refreshText(); });
        document.getElementById('settingVolume').addEventListener('input', (e) => {
            write('volume', Math.max(0, Math.min(1, e.target.value / 100)));
        });
        document.getElementById('settingMuted').addEventListener('change', (e) => write('muted', e.target.checked));
        document.getElementById('settingExplicit').addEventListener('change', (e) => write('hideExplicit', e.target.checked));
        document.getElementById('settingShuffleNewer').addEventListener('change', (e) => write('shuffleNewer', e.target.checked));
        document.getElementById('resetRatingsBtn').addEventListener('click', () => {
            if (confirm(I18n.t('settings.resetConfirm'))) Ratings.resetAll();
        });
    }

    return { read, write, readJson, writeJson, onChange, openPopup, initPopup };
})();
