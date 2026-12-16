/**
 * Player — one <audio> element, the play queue, listen counting, and the
 * Media Session (lock-screen / headset / car controls with cover art).
 *
 * What plays next (Player.next):
 *   1. repeat-one replays the current song when it ends;
 *   2. the NEW-SONG QUEUE: songs that arrived after the listener last played
 *      anything, oldest first, ahead of everything else (Queue.newSince);
 *   3. after detours (new songs, a shared link) or on a fresh start: the
 *      saved spot — the song left part-way resumes, else the order goes on
 *      from the song after it;
 *   4. shuffle on  → weighted random, newer songs more likely unless the
 *      listener turned that off in Settings (Queue.pickShuffle);
 *      shuffle off (the default) → the next song in rotation in library
 *      order, newest first.
 * Selection rules live in queue.js; this file only applies them.
 */
const Player = (() => {
    const HISTORY_MAX = 200;
    const MAX_CONSECUTIVE_ERRORS = 5;

    const audio = new Audio();
    audio.preload = 'auto';

    let current = null;           // song object
    let history = [];             // keys played this session, oldest first (for Previous)
    // The session's shuffle "bag": every song started this session. Shuffle
    // draws only songs outside it until the whole rotation has played, then
    // starts a new bag. Not persisted — a new session is a fresh bag.
    const playedThisSession = new Set();
    let playedSeconds = 0;        // actual playback time of the current song
    let lastTick = null;
    let listenSent = false;
    let consecutiveErrors = 0;
    let lastSavedPos = 0;
    let stopped = false;          // reached the end with nothing left to play
    let currentIsDetour = false;  // current is a new-queue / shared-link song (see load)
    // "Last played" as it stood when this session began. The new-song queue
    // compares against this, not the live value: lastPlayedAt moves on with
    // every play, and a catalogue refresh that lands after the first tap
    // must still find songs that arrived between the previous session and now.
    let sessionSince = 0;
    const playedNew = new Set();  // queued new songs already played this session
    let currentSrc = '';          // the file playing: current's own, or its instrumental (karaoke)
    let swapping = false;         // switching file mid-song (karaoke on/off)
    let preview = false;          // current is only shown, on a first visit: nothing ever played (cueStartup)

    const songListeners = [], stateListeners = [], timeListeners = [];
    const emit = (list, ...args) => { for (const fn of list) fn(...args); };

    // ── Rotation helpers ───────────────────────────────────────────
    function opts() {
        const excluded = new Set(Settings.readJson('excludedPlaylists'));
        return {
            mode: Settings.read('mode'),
            ratingOf: Ratings.get,
            excludedPlaylists: excluded,
            versions: Queue.instrumentalVersions(Catalog.playlists(), Catalog.all(), excluded),
            hideExplicit: Settings.read('hideExplicit'),
            soundtrack: Settings.read('soundtrack'),
        };
    }
    function isEligible(song) { return Queue.inRotation(song, opts()); }
    function pool() { const o = opts(); return Catalog.all().filter((s) => Queue.inRotation(s, o)); }
    function ordered() { return Queue.sortSongs(Catalog.all(), Settings.read('sort')); }

    // ── New-song queue ─────────────────────────────────────────────
    /** Add every song that arrived since the last play. Call after each catalogue load. */
    function refreshNewQueue() {
        const queued = Settings.readJson('newQueue');
        const fresh = Queue.newSince(Catalog.all(), sessionSince).map((s) => s.key).filter((k) => !playedNew.has(k));
        const merged = queued.concat(fresh.filter((k) => !queued.includes(k)));
        if (merged.length !== queued.length) Settings.writeJson('newQueue', merged);
        return merged;
    }

    function nextFromNewQueue() {
        const o = opts();
        let queue = Settings.readJson('newQueue');
        const keep = [];
        let pick = null;
        for (const key of queue) {
            const song = Catalog.get(key);
            if (!song) { if (Catalog.all().length) continue; keep.push(key); continue; }  // gone from the catalogue
            if (!pick && song.key !== (current && current.key) && Queue.newQueueEligible(song, o)) pick = song;
            keep.push(key);
        }
        if (keep.length !== queue.length) Settings.writeJson('newQueue', keep);
        return pick;
    }

    function removeFromNewQueue(key) {
        playedNew.add(key);
        const queue = Settings.readJson('newQueue');
        if (queue.includes(key)) Settings.writeJson('newQueue', queue.filter((k) => k !== key));
    }

    function newQueueLength() {
        const o = opts();
        return Settings.readJson('newQueue').filter((k) => { const s = Catalog.get(k); return s && Queue.newQueueEligible(s, o); }).length;
    }

    // ── Loading / playing ──────────────────────────────────────────
    /**
     * detour = a song played outside the listener's place in the order: a
     * waiting new song, or a shared link's song. A detour never moves the
     * saved spot (lastSong / lastPosition), so once the detours are done
     * playback resumes where the listener left off (Ryan, 2026-12-06).
     */
    function load(song, startAt, detour) {
        current = song;
        currentIsDetour = !!detour;
        playedThisSession.add(song.key);
        stopped = false;
        playedSeconds = 0; lastTick = null; listenSent = false;
        swapping = false;
        audio.src = currentSrc = sourceFor(song);
        if (startAt > 0) {
            const seekOnce = () => { audio.removeEventListener('loadedmetadata', seekOnce); try { audio.currentTime = startAt; } catch (e) {} };
            audio.addEventListener('loadedmetadata', seekOnce);
        }
        if (!detour) {
            // Picked up part-way: the same play goes on, so it isn't a second
            // listen if it already counted (Ryan, 2026-12-16).
            if (startAt > 0 && Settings.read('lastSong') === song.key) listenSent = Settings.read('lastCounted');
            else Settings.write('lastCounted', false);
            Settings.write('lastSong', song.key);
            Settings.write('lastPosition', startAt || 0);
        }
        updateMediaSession();
        emit(songListeners, song);
    }

    // ── Karaoke (Ryan, 2026-12-08) ─────────────────────────────────
    // With Karaoke on, a song that has an instrumental version (Queue.karaokeOf)
    // plays that file instead; everything else about it (title, lyrics,
    // ratings, listens) stays the song's own.
    function karaokeSong(song) { return song ? Queue.karaokeOf(song, Catalog.all()) : null; }
    function sourceFor(song) {
        const inst = Settings.read('karaoke') ? karaokeSong(song) : null;
        return Catalog.audioUrl(inst || song);
    }

    /** Karaoke switched (or the catalogue changed): swap files at the same second. */
    function refreshSource() {
        if (!current) return;
        const url = sourceFor(current);
        if (url === currentSrc) return;
        const t = audio.currentTime || 0, wasPlaying = !audio.paused && !stopped;
        swapping = true;
        lastTick = null;
        audio.src = currentSrc = url;
        const resumeAt = () => {
            audio.removeEventListener('loadedmetadata', resumeAt);
            // The two files can differ in length: past the end, start the last moments.
            try { audio.currentTime = isFinite(audio.duration) ? Math.min(t, Math.max(0, audio.duration - 1)) : t; } catch (e) {}
            swapping = false;
            if (wasPlaying) {
                const p = audio.play();
                if (p && p.catch) p.catch(() => emit(stateListeners));
            }
        };
        audio.addEventListener('loadedmetadata', resumeAt);
    }
    Settings.onChange((name) => {
        if (name === 'karaoke') refreshSource();
        if (['mode', 'soundtrack', 'excludedPlaylists', 'hideExplicit', 'sort', 'shuffle'].includes(name)) refreshPreview();
    });

    /** Cue without playing (startup: browsers block audio before a tap). */
    function cue(song, startAt, detour) { if (song) load(song, startAt || 0, detour); }

    /**
     * Startup: cue the first waiting new song if there is one (it plays
     * before anything else), otherwise resume the last song where it was.
     * On a first visit: the song Play would start with, the first one in the
     * list that's in rotation, so the player isn't blank (Ryan, 2026-12-15).
     */
    function cueStartup() {
        if (current) return;
        // Opened from a shared song link: that song, whatever its rating or
        // filters (the listener asked for it by name). Browsers block autoplay,
        // so it waits on Play like any first song.
        const shared = Catalog.get(Tracking.sharedSong());
        if (shared) { cue(shared, 0, true); return; }
        const fresh = nextFromNewQueue();
        if (fresh) { cue(fresh, 0, true); return; }
        const last = savedSpot();
        if (last && Ratings.get(last.key) > 0) { cue(last, Settings.read('lastPosition')); return; }
        cueFirst(pickNext());
    }
    function cueFirst(first) {
        if (!first) return;
        preview = !Settings.read('lastPlayedAt');
        // Many visitors only look: don't fetch the whole file until it plays.
        audio.preload = 'metadata';
        cue(first.song, first.startAt, first.detour);
    }
    /** The listener changed what plays before playing anything: show what
     *  Play would now start with. */
    function refreshPreview() {
        if (!preview) return;
        const shown = current;
        current = null;
        playedThisSession.clear();
        const first = pickNext();
        current = shown;
        if (first && first.song.key !== shown.key) cueFirst(first);
        else playedThisSession.add(shown.key);
    }

    /** The song the listener left off on, or null. One that was only shown on
     *  a first visit, never played, doesn't count: next time the list may
     *  start with a newer one. */
    function savedSpot() {
        return Settings.read('lastPlayedAt') ? Catalog.get(Settings.read('lastSong')) : null;
    }

    /**
     * Reloading for an update mid-song (Ryan, 2026-12-07): snapshot() is
     * taken just before the reload and resume() picks the same song up at
     * the same second afterwards, playing again if it was playing. Browsers
     * may refuse to start audio by themselves after a reload (no tap on the
     * new page yet); then the song simply waits, cued, on Play.
     */
    function snapshot() {
        return current ? { key: current.key, t: audio.currentTime || 0, detour: currentIsDetour, playing: !audio.paused,
                           counted: listenSent, played: playedSeconds } : null;
    }
    function resume(snap) {
        const song = snap && Catalog.get(snap.key);
        if (!song || current) return false;
        load(song, snap.t, snap.detour);
        listenSent = !!snap.counted;
        playedSeconds = snap.played || 0;
        if (snap.playing) {
            const p = audio.play();
            if (p && p.catch) p.catch(() => emit(stateListeners));
        }
        return true;
    }

    function play(song) {
        if (song && (!current || song.key !== current.key || stopped)) {
            if (current) pushHistory(current.key);
            load(song, 0);
        }
        if (!current) { next(); return; }
        const p = audio.play();
        if (p && p.catch) p.catch(() => emit(stateListeners));
    }

    function pause() { audio.pause(); }
    function toggle() { if (audio.paused) play(); else pause(); }

    function pushHistory(key) {
        if (history[history.length - 1] === key) return;
        history.push(key);
        if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
    }

    /** auto = called because the song ended (vs. the listener pressing Next). */
    function next(auto) {
        if (auto && current && Settings.read('repeat') === 'one') {
            // Each time round is a listen of its own.
            playedSeconds = 0; lastTick = null; listenSent = false;
            if (!currentIsDetour) Settings.write('lastCounted', false);
            audio.currentTime = 0; play(); return;
        }
        const pick = pickNext(auto);
        if (!pick) {
            stopped = true;
            audio.pause();
            emit(stateListeners);
            return;
        }
        if (current) pushHistory(current.key);
        load(pick.song, pick.startAt || 0, pick.detour);
        play();
    }

    /** → { song, startAt?, detour? } or null. */
    function pickNext(auto) {
        const fromNew = nextFromNewQueue();
        if (fromNew) return { song: fromNew, detour: true };
        let key = current ? current.key : null;
        // Coming back from detours (or from nothing): continue from the saved
        // spot. A song left part-way resumes where it stopped; otherwise the
        // order carries on from the song after it.
        if (!current || currentIsDetour) {
            const spot = savedSpot();
            if (spot) {
                const at = Settings.read('lastPosition');
                if (at > 0 && isEligible(spot) && (!current || spot.key !== current.key)) return { song: spot, startAt: at };
                if (!Settings.read('shuffle')) key = spot.key;
            }
        }
        if (Settings.read('shuffle')) {
            const pick = Queue.pickShuffle(pool(), key, playedThisSession, Date.now(), null, Settings.read('shuffleNewer'));
            if (!pick) return null;
            if (pick.newCycle) { playedThisSession.clear(); if (key) playedThisSession.add(key); }
            return { song: pick.song };
        }
        // In order (the list's order: newest first unless the listener
        // re-sorted it): wrap at the end unless repeat is off and the song
        // simply ended.
        const song = Queue.pickNextInOrder(ordered(), isEligible, key, !(auto && Settings.read('repeat') === 'off'));
        return song ? { song } : null;
    }

    function prev() {
        if (audio.currentTime > PREV_RESTART_SECONDS || !history.length) {
            audio.currentTime = 0;
            if (audio.paused) play();
            return;
        }
        // Step back through what actually played (skipping songs no longer in the catalogue).
        while (history.length) {
            const song = Catalog.get(history.pop());
            if (song && (!current || song.key !== current.key)) {
                load(song, 0);
                play();
                return;
            }
        }
        audio.currentTime = 0;
    }

    function seek(seconds) {
        if (!isFinite(audio.duration)) return;
        audio.currentTime = Math.max(0, Math.min(audio.duration - 0.25, seconds));
    }

    /** Ratings / filters changed. A song just rated 0 stops at once; anything else plays out. */
    function reconsider() {
        if (current && Ratings.get(current.key) === 0 && !audio.paused) next();
        refreshPreview();
        emit(stateListeners);
    }

    // ── Audio events ───────────────────────────────────────────────
    audio.addEventListener('play', () => {
        stopped = false;
        preview = false;
        audio.preload = 'auto';      // cueFirst may have held it back
        if (current) {
            Settings.write('lastPlayedAt', Date.now());
            removeFromNewQueue(current.key);
        }
        emit(stateListeners);
    });
    audio.addEventListener('pause', () => { lastTick = null; if (!swapping) savePosition(true); emit(stateListeners); });
    audio.addEventListener('ended', () => {
        countListen(true);
        // Finished: the spot is this song done, so a reopen carries on after it.
        if (current && !currentIsDetour) Settings.write('lastPosition', 0);
        next(true);
    });
    audio.addEventListener('playing', () => { consecutiveErrors = 0; });
    audio.addEventListener('error', () => {
        if (!current || !audio.src) return;
        consecutiveErrors++;
        emit(stateListeners, 'error');
        if (consecutiveErrors < MAX_CONSECUTIVE_ERRORS) setTimeout(() => next(), 800);
    });
    audio.addEventListener('timeupdate', () => {
        const t = audio.currentTime;
        if (!audio.paused && lastTick !== null) {
            const d = t - lastTick;
            if (d > 0 && d < 2) playedSeconds += d;   // ignore seeks
        }
        lastTick = audio.paused ? null : t;
        countListen(false);
        savePosition(false);
        emit(timeListeners, t, audio.duration);
        updatePositionState();
    });
    audio.addEventListener('loadedmetadata', () => emit(timeListeners, audio.currentTime, audio.duration));

    function countListen(ended) {
        if (listenSent || !current) return;
        const need = Math.min(LISTEN_THRESHOLD_SECONDS, isFinite(audio.duration) ? audio.duration - 1 : LISTEN_THRESHOLD_SECONDS);
        if (playedSeconds >= need || (ended && playedSeconds >= need * 0.9)) {
            listenSent = true;
            if (!currentIsDetour) Settings.write('lastCounted', true);
            Tracking.listen(current.key);
        }
    }

    function savePosition(force) {
        if (!current || currentIsDetour || swapping) return;   // a detour never moves the saved spot
        const t = audio.currentTime || 0;
        if (force || Math.abs(t - lastSavedPos) >= 5) {
            lastSavedPos = t;
            Settings.write('lastPosition', Math.floor(t));
        }
    }
    window.addEventListener('pagehide', () => savePosition(true));

    function applyVolume() {
        audio.volume = Settings.read('volume');
        audio.muted = Settings.read('muted');
    }
    Settings.onChange((name) => { if (name === 'volume' || name === 'muted') applyVolume(); });

    // ── Media Session ──────────────────────────────────────────────
    function updateMediaSession() {
        if (!('mediaSession' in navigator) || !current) return;
        const art = current.cover ? [{ src: current.cover, sizes: '600x600', type: 'image/jpeg' }]
                                  : [{ src: 'icons/icon-512x512.png', sizes: '512x512', type: 'image/png' }];
        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: current.label,
                artist: 'Digeratist',
                album: Catalog.playlistName((current.playlists || [])[0]) || PROJECT_NAME,
                artwork: art,
            });
        } catch (e) {}
    }
    function updatePositionState() {
        if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState || !isFinite(audio.duration)) return;
        try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch (e) {}
    }
    function initMediaSession() {
        if (!('mediaSession' in navigator)) return;
        const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch (e) {} };
        set('play', () => play());
        set('pause', () => pause());
        set('nexttrack', () => next());
        set('previoustrack', () => prev());
        set('seekto', (d) => seek(d.seekTime));
        set('seekbackward', (d) => seek(audio.currentTime - (d.seekOffset || 10)));
        set('seekforward', (d) => seek(audio.currentTime + (d.seekOffset || 10)));
    }

    function init() {
        // A first-time listener has no last play: then "new" means added
        // after they opened the app (the catalogue is polled while it's
        // open), never the whole back catalogue.
        sessionSince = Settings.read('lastPlayedAt') || Date.now();
        applyVolume();
        initMediaSession();
    }

    return {
        init, cue, cueStartup, snapshot, resume, play, pause, toggle, next, prev, seek, reconsider,
        refreshNewQueue, newQueueLength, isEligible, pool, ordered, refreshSource,
        karaokeSong: () => karaokeSong(current),
        current: () => current,
        playedThisSession: () => playedThisSession.size,
        sessionSince: () => sessionSince,
        isPlaying: () => !audio.paused,
        isStopped: () => stopped,
        time: () => ({ t: audio.currentTime || 0, d: audio.duration }),
        onSong: (fn) => songListeners.push(fn),
        onState: (fn) => stateListeners.push(fn),
        onTime: (fn) => timeListeners.push(fn),
    };
})();
