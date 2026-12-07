/**
 * Touch controls (rule b: touch / swipe is first-class).
 *   - Swipe left / right on the cover art → next / previous song.
 *   - Swipe up on the now-playing panel (phone layout) → open the song list.
 *   - Swipe down on the song list's grip / header → close it.
 * Taps are left alone: every control is also a normal button.
 */
const TouchControls = (() => {
    const MIN_DIST_REM = 3;     // a swipe must travel this far…
    const MAX_TIME_MS = 600;    // …this fast

    function remPx() { return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; }

    /** Calls onSwipe('left'|'right'|'up'|'down') for a quick, mostly-straight swipe on el. */
    function onSwipe(el, onSwipeFn) {
        let x0 = 0, y0 = 0, t0 = 0, tracking = false;
        el.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) { tracking = false; return; }
            x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now(); tracking = true;
        }, { passive: true });
        el.addEventListener('touchend', (e) => {
            if (!tracking) return;
            tracking = false;
            const t = e.changedTouches[0];
            const dx = t.clientX - x0, dy = t.clientY - y0;
            const min = MIN_DIST_REM * remPx();
            if (Date.now() - t0 > MAX_TIME_MS) return;
            if (Math.abs(dx) > min && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipeFn(dx < 0 ? 'left' : 'right', e);
            else if (Math.abs(dy) > min && Math.abs(dy) > Math.abs(dx) * 1.5) onSwipeFn(dy < 0 ? 'up' : 'down', e);
        }, { passive: true });
    }

    /** handlers: { next, prev, openLibrary, closeLibrary } */
    function bind(handlers) {
        onSwipe(document.getElementById('coverWrap'), (dir) => {
            if (dir === 'left') handlers.next();
            else if (dir === 'right') handlers.prev();
        });
        // Not from the lyrics: a swipe up there scrolls them.
        onSwipe(document.getElementById('nowPlaying'), (dir, e) => {
            if (dir === 'up' && !e.target.closest('#lyrics')) handlers.openLibrary();
        });
        const grip = document.getElementById('sheetGrip');
        const head = document.querySelector('.lib-head');
        for (const el of [grip, head]) onSwipe(el, (dir) => { if (dir === 'down') handlers.closeLibrary(); });
    }

    return { bind };
})();
