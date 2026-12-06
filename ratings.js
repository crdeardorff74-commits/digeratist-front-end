/**
 * Ratings — 0..3 stars per song, DEFAULT_RATING (2) unless changed.
 *
 * The device's copy is authoritative: stored in localStorage (only
 * non-default values), and mirrored to the server for the admin stats.
 * Changes are queued in a "dirty" set and flushed in one POST; a failed
 * flush (offline, cold server) stays queued and retries on the next change
 * and on the next load.
 */
const Ratings = (() => {
    const KEY = PROJECT_SLUG + '_ratings_v1';
    const DIRTY_KEY = PROJECT_SLUG + '_ratingsDirty_v1';

    let ratings = {};
    let dirty = new Set();
    const listeners = [];
    let flushTimer = null;

    function load() {
        try { ratings = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { ratings = {}; }
        try { dirty = new Set(JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]')); } catch (e) { dirty = new Set(); }
    }

    function save() {
        try { localStorage.setItem(KEY, JSON.stringify(ratings)); } catch (e) {}
        try { localStorage.setItem(DIRTY_KEY, JSON.stringify([...dirty])); } catch (e) {}
    }

    function get(key) {
        const v = ratings[key];
        return (v === 0 || v === 1 || v === 3) ? v : DEFAULT_RATING;
    }

    function set(key, stars) {
        stars = Math.max(0, Math.min(3, stars | 0));
        if (get(key) === stars) return;
        if (stars === DEFAULT_RATING) delete ratings[key]; else ratings[key] = stars;
        dirty.add(key);
        save();
        for (const fn of listeners) fn(key, stars);
        scheduleFlush();
    }

    function resetAll() {
        for (const key of Object.keys(ratings)) dirty.add(key);
        ratings = {};
        save();
        for (const fn of listeners) fn(null, DEFAULT_RATING);
        scheduleFlush();
    }

    function scheduleFlush() {
        clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, 1500);   // batch a burst of taps into one request
    }

    async function flush() {
        if (!dirty.size || !Tracking.enabled()) return;
        const batch = {};
        for (const key of dirty) batch[key] = get(key);
        const sent = new Set(dirty);
        const ok = await Tracking.post('/api/digeratist/ratings', { ratings: batch });
        if (ok) {
            for (const key of sent) if (batch[key] === get(key)) dirty.delete(key);
            save();
        }
    }

    function onChange(fn) { listeners.push(fn); }

    // Another window of the app (a browser tab beside the installed app)
    // changed the ratings: reload them here too. Without this, each window
    // kept the ratings it started with, so one could still play a song the
    // other had re-rated out of the listening mode.
    try {
        window.addEventListener('storage', (e) => {
            if (e.key !== KEY && e.key !== null) return;
            load();
            for (const fn of listeners) fn(null, null);
        });
    } catch (e) {}

    load();
    return { get, set, resetAll, flush, onChange };
})();
