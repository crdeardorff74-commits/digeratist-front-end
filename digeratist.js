/**
 * Digeratist: The Soundtracks — main UI.
 *
 * Wires the page to the modules: Catalog (songs), Ratings, Settings, Queue
 * (selection rules), Player (audio), Tracking, Share, ControlsConfig
 * (keyboard) and TouchControls (swipes). Boot sequence at the bottom.
 */
const UI = (() => {
    const $ = (id) => document.getElementById(id);
    const PLACEHOLDER_HUES = 360;
    let seeking = false;
    let renderQueued = false;
    let catalogReady = false;
    let catalogFailed = false;
    // Clicking "· N marked ⊘" under the search narrows the list to those songs;
    // a second click shows everything again (Ryan, 2026-12-07). Not saved.
    let neverOnly = false;
    let deferredInstall = null;

    // ── Helpers ────────────────────────────────────────────────────
    function esc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function fmtTime(sec) {
        if (!isFinite(sec) || sec < 0) return '0:00';
        const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
        return m + ':' + (s < 10 ? '0' : '') + s;
    }
    function fmtDate(iso) {
        const t = Date.parse(iso);
        if (isNaN(t)) return '';
        // A date typed on the admin page is stored as midnight UTC: show that
        // day, not the evening before in American time zones (F Word 1-20 read
        // Jan 23 for Jan 24, Ryan 2026-12-10). Real times stay local.
        const opts = { year: 'numeric', month: 'short', day: 'numeric' };
        if (t % 86400000 === 0) opts.timeZone = 'UTC';
        try { return new Date(t).toLocaleDateString(I18n.getLanguage(), opts); }
        catch (e) { return new Date(t).toISOString().slice(0, 10); }
    }
    function hueFor(key) {
        let h = 0;
        for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % PLACEHOLDER_HUES;
        return h;
    }
    // Any mention of a game links to it (and the click is counted). Takes
    // ALREADY-ESCAPED text; the game patterns contain no HTML specials.
    function gameLink(slug, label) {
        const g = GAMES[slug];
        if (!g) return esc(label || slug);
        return `<a class="game-link" data-game="${esc(slug)}" href="${esc(g.url)}" target="_blank" rel="noopener" title="${esc(I18n.t('game.play', { game: g.name }))}">${esc(label || g.name)}</a>`;
    }
    function linkifyGames(escapedText) {
        let out = escapedText;
        for (const slug of Object.keys(GAMES)) {
            const g = GAMES[slug];
            out = out.replace(new RegExp(g.match, 'gi'), (m) =>
                `<a class="game-link" data-game="${esc(slug)}" href="${esc(g.url)}" target="_blank" rel="noopener" title="${esc(I18n.t('game.play', { game: g.name }))}">${m}</a>`);
        }
        return out;
    }
    function gamesInCatalog() {
        const seen = new Set();
        for (const s of Catalog.all()) for (const g of (s.games || [])) seen.add(g);
        // Known games first, in config order, then anything else.
        return Object.keys(GAMES).filter((g) => seen.has(g)).concat([...seen].filter((g) => !GAMES[g]).sort());
    }

    function toast(text, ms) {
        const el = $('toast');
        el.textContent = text;
        el.hidden = false;
        clearTimeout(toast.timer);
        if (ms !== 0) toast.timer = setTimeout(() => { el.hidden = true; }, ms || 2500);
    }

    // ── Overlays ───────────────────────────────────────────────────
    function openOverlay(id) {
        const el = $(id);
        el.hidden = false;
        const focusable = el.querySelector('button, input, select, a');
        if (focusable) focusable.focus();
    }
    function closeOverlays() {
        let closed = false;
        document.querySelectorAll('.overlay').forEach((o) => { if (!o.hidden) { o.hidden = true; closed = true; } });
        return closed;
    }
    function initOverlays() {
        document.querySelectorAll('.overlay').forEach((o) => {
            o.addEventListener('click', (e) => { if (e.target === o || e.target.closest('[data-close]')) o.hidden = true; });
        });
    }

    // ── Rating widget ──────────────────────────────────────────────
    function ratingHtml(key) {
        const r = Ratings.get(key);
        let html = `<button class="r-btn r-never${r === 0 ? ' on' : ''}" data-rate="0" data-key="${esc(key)}" title="${esc(I18n.t('rate.0'))}" aria-label="${esc(I18n.t('rate.0'))}">⊘</button>`;
        for (let n = 1; n <= 3; n++) {
            const label = I18n.t('rate.' + n);
            html += `<button class="r-btn r-star${r >= n ? ' on' : ''}" data-rate="${n}" data-key="${esc(key)}" title="${esc(label)}" aria-label="${esc(label)}">★</button>`;
        }
        return html;
    }
    // One delegated handler for every rating widget on the page.
    function initGameLinkClicks() {
        // Capture phase: counted even inside a <label> or a clickable row.
        document.addEventListener('click', (e) => {
            const a = e.target.closest && e.target.closest('a.game-link');
            if (a) { e.stopPropagation(); Tracking.game(a.dataset.game); }
        }, true);
    }
    /**
     * A label cut short with "…" shows its full text as a tooltip (Ryan,
     * 2026-12-06). Checked as the pointer arrives, so it follows the real
     * width after any resize, re-render or language change; a label that
     * fits gets no tooltip.
     */
    const ELLIPSIS_SELECTOR = '.cat-label, .song-title, .segmented button';
    function initEllipsisTips() {
        document.addEventListener('pointerover', (e) => {
            const el = e.target.closest && e.target.closest(ELLIPSIS_SELECTOR);
            if (!el) return;
            if (el.scrollWidth > el.clientWidth + 1) {
                const copy = el.cloneNode(true);
                copy.querySelectorAll('.tag').forEach((t) => t.remove());   // the "E" badge isn't part of the name
                el.title = copy.textContent.trim().replace(/\s+/g, ' ');
            } else el.removeAttribute('title');
        });
    }

    function initRatingClicks() {
        document.addEventListener('click', (e) => {
            const btn = e.target.closest('.r-btn');
            if (!btn) return;
            e.stopPropagation();
            Ratings.set(btn.dataset.key, Number(btn.dataset.rate));
        });
    }

    // ── Full-shape and animated covers (Ryan, 2026-12-08) ──────────
    function setCoverRatio(r) { $('coverWrap').style.setProperty('--cr', String(r)); }
    // The big cover shows the uncropped image (most are portrait, 9:16) in
    // its own shape; lists, the backdrop and the media controls keep the
    // square crop. Songs whose Suno cover is a video get it as a silent loop
    // over the still. The still shows until the video is actually playing,
    // and stays with reduced motion on. The loop runs while the song plays.
    // full/index.json gives each cover's shape before it loads; the last
    // copy is kept in localStorage so a reload doesn't start square.
    const FULL_KEY = `${PROJECT_SLUG}_fullCovers_v1`;
    let fullCovers = {};
    try { fullCovers = JSON.parse(localStorage.getItem(FULL_KEY)) || {}; } catch (e) { fullCovers = {}; }
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

    function loadFullCovers() {
        // Always re-checked: the image host caches files for a week.
        return fetch(AppConfig.COVERS_BASE_URL + 'full/index.json', { cache: 'no-cache' })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (!d || !d.covers || typeof d.covers !== 'object') return;
                fullCovers = d.covers;
                try { localStorage.setItem(FULL_KEY, JSON.stringify(fullCovers)); } catch (e) { /* private mode */ }
                renderNowPlaying();
            })
            .catch(() => {});
    }

    /** The cover's own name (a clean version wears its original's), or null. */
    function coverKey(song) {
        const base = AppConfig.COVERS_BASE_URL;
        const url = song && song.cover;
        if (!url || !url.startsWith(base)) return null;
        const name = url.slice(base.length);
        return name.includes('/') ? null : decodeURIComponent(name.replace(/\.[a-z]+$/i, ''));
    }

    function fullCover(song) {
        const k = coverKey(song);
        const e = k && fullCovers[k];
        return e && e.r > 0 ? { key: k, r: e.r, video: !!e.v, u: e.u | 0 } : null;
    }

    /** A full cover file's URL. u counts rebuilds of that cover (index.json),
     *  so a changed one isn't served from the host's week-long cache. */
    function fullUrl(full, ext) {
        return AppConfig.COVERS_BASE_URL + 'full/' + encodeURIComponent(full.key) + ext
            + (full.u ? '?u=' + full.u : '');
    }

    // The cover video plays from memory (Ryan, 2026-12-11). Streamed, the
    // browser kept only part of it and re-requested chunks: back from the
    // background it played half a second, then waited for data, over and over
    // ('waiting' events at readyState 2, a stall logger showed), even on the
    // way round the loop. The files are ~2 MB, so the whole thing is fetched
    // once and played from a blob URL. If the fetch fails it streams as before.
    let coverBlobUrl = null;
    function setCoverSrc(vid, src) {
        if (coverBlobUrl && coverBlobUrl !== src) { URL.revokeObjectURL(coverBlobUrl); coverBlobUrl = null; }
        if (src && src.startsWith('blob:')) coverBlobUrl = src;
        if (src) vid.src = src;
        else { vid.removeAttribute('src'); vid.load(); }
    }

    function renderCoverVideo(song) {
        const vid = $('coverVid');
        const full = fullCover(song);
        const url = full && full.video && !reducedMotion.matches
            ? fullUrl(full, '.mp4') : null;
        if (!url) {
            if (vid.dataset.src) {
                dropOldCoverVideos();
                vid.hidden = true;
                vid.pause();
                delete vid.dataset.src;
                setCoverSrc(vid, null);
            }
            return;
        }
        if (vid.dataset.src !== url) {
            dropOldCoverVideos();
            vid.hidden = true;            // the still until this one plays
            vid.dataset.src = url;
            vid.pause();
            setCoverSrc(vid, null);       // never the last song's video meanwhile
            fetch(url)
                .then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
                .then((b) => URL.createObjectURL(b), () => url)
                .then((src) => {
                    if (vid.dataset.src !== url) {       // the song changed meanwhile
                        if (src.startsWith('blob:')) URL.revokeObjectURL(src);
                        return;
                    }
                    setCoverSrc(vid, src);
                    syncCoverVideo();
                });
            return;
        }
        syncCoverVideo();
    }

    // The video loops whether or not the song is playing: pausing the music
    // doesn't freeze the cover (Ryan, 2026-12-11).
    function syncCoverVideo() {
        const vid = $('coverVid');
        if (!vid.dataset.src || !vid.getAttribute('src')) return;   // still fetching
        if (coverOutOfSight()) { if (!vid.paused) vid.pause(); return; }
        if (vid.paused) vid.play().catch(() => {});
    }
    // The timing editor takes the cover's place (lyric-editor.js). Left
    // playing out of sight, the browser stops decoding the video, and back in
    // view it froze until a later frame (Ryan, 2026-12-14, after going in and
    // out of the editor; the same freeze as coming back from the background,
    // v0.62). So it's paused meanwhile and picked up from the same frame.
    // The same when the blogs take the player's place on a phone.
    function coverOutOfSight() {
        return document.body.classList.contains('ly-editing') || !$('coverWrap').getClientRects().length;
    }
    function coverBackInSight() {
        const vid = $('coverVid');
        if (!vid.dataset.src || !vid.getAttribute('src')) return;
        try { vid.currentTime = vid.currentTime; } catch (e) { /* not ready */ }
        syncCoverVideo();
    }

    function initCoverVideo() {
        // The big cover's width, for the lyrics column beside it (styles.css
        // --ly-w): its size comes from the panel's leftover height and its
        // shape, which CSS can't hand to a sibling calculation.
        const wrap = $('coverWrap');
        if (window.ResizeObserver) {
            new ResizeObserver(() => wrap.style.setProperty('--cw', wrap.offsetWidth + 'px')).observe(wrap);
        }
        wireCoverVideo($('coverVid'));
        // Back from the background, the browser resumes the video only at its
        // next keyframe, and older covers have one per loop: it sat frozen
        // for up to a loop (Ryan, 2026-12-08). Seeking to where it is makes it
        // pick up at once.
        document.addEventListener('visibilitychange', () => {
            // One the browser paused meanwhile is started again too.
            if (!document.hidden) coverBackInSight();
        });
        reducedMotion.addEventListener && reducedMotion.addEventListener('change', () => renderCoverVideo(Player.current()));
        setInterval(checkCoverVideo, COVER_CHECK_MS);
    }

    // Even from memory the video can get stuck: half-second stalls over and
    // over ('waiting' at readyState 2; Ryan's stall log, 2026-12-11), or one
    // freeze that never ends. The whole file is in a blob by then, so nothing
    // is short of data: the browser's video pipeline is stuck. The first
    // watchdog (v0.78) acted only on two 'waiting' events close together, so a
    // single long freeze, or one without any event, was never noticed, and it
    // reloaded the same element (Ryan, 2026-12-17: freezing again). This one
    // watches for frames actually arriving, and swaps in a new <video>.
    const COVER_CHECK_MS = 500;
    const COVER_FROZEN_MS = 1500;         // no new frame for this long: frozen
    const COVER_START_MS = 4000;          // the same, for one yet to start
    const COVER_STALL_PAIR_MS = 5000;     // two stalls this close: stuck too
    const COVER_REBUILD_GAP_MS = 8000;    // doubles while rebuilds don't help
    const COVER_REBUILD_GAP_MAX_MS = 60000;
    let coverFrameAt = 0, coverCheckedAt = 0, coverWasOut = false;
    let coverStallAt = 0, coverStuck = false;
    let coverRebuiltAt = 0, coverRebuildGap = COVER_REBUILD_GAP_MS;

    function wireCoverVideo(vid) {
        const mine = () => vid === $('coverVid');
        const frame = () => { if (mine()) coverFrameAt = performance.now(); };
        vid.addEventListener('playing', () => {
            if (!mine()) return;
            vid.hidden = false;
            dropOldCoverVideos();
        });
        vid.addEventListener('error', () => { if (mine()) vid.hidden = true; });
        vid.addEventListener('loadstart', () => { if (mine()) { frame(); coverStuck = false; } });
        vid.addEventListener('waiting', () => {
            if (!mine() || document.hidden || vid.paused) return;
            const now = performance.now();
            if (coverStallAt && now - coverStallAt < COVER_STALL_PAIR_MS) coverStuck = true;
            coverStallAt = now;
        });
        if (vid.requestVideoFrameCallback) {
            const next = () => { if (!mine()) return; frame(); vid.requestVideoFrameCallback(next); };
            vid.requestVideoFrameCallback(next);
        } else {
            let last = -1;
            vid.addEventListener('timeupdate', () => {
                if (vid.currentTime !== last) { last = vid.currentTime; frame(); }
            });
        }
    }

    function checkCoverVideo() {
        const vid = $('coverVid');
        const now = performance.now();
        // This timer itself ran late (computer asleep, page busy): start afresh.
        if (now - coverCheckedAt > COVER_CHECK_MS * 3) coverFrameAt = now;
        coverCheckedAt = now;
        const src = vid.getAttribute('src') || '';
        if (document.hidden || !src || vid.error) { coverFrameAt = now; coverStuck = false; return; }
        if (coverOutOfSight()) {
            coverWasOut = true;
            coverFrameAt = now;
            coverStuck = false;
            syncCoverVideo();
            return;
        }
        if (coverWasOut) { coverWasOut = false; coverFrameAt = now; coverBackInSight(); return; }
        // Paused, though nothing here paused it: the browser did.
        if (vid.paused) { coverFrameAt = now; syncCoverVideo(); return; }
        // Scrolled out of view, it needn't be drawn.
        const box = $('coverWrap').getBoundingClientRect();
        if (box.bottom <= 0 || box.top >= innerHeight) { coverFrameAt = now; return; }
        const still = now - coverFrameAt;
        if (!coverStuck && still < (vid.hidden ? COVER_START_MS : COVER_FROZEN_MS)) return;
        // Streamed (the fetch failed), it may really be waiting for data.
        if (!src.startsWith('blob:')) { coverStuck = false; return; }
        if (coverRebuiltAt && now - coverRebuiltAt < coverRebuildGap) return;
        // Frozen again within a minute of its last rebuild: wait longer each time.
        coverRebuildGap = coverRebuiltAt && now - coverRebuiltAt < COVER_REBUILD_GAP_MAX_MS
            ? Math.min(coverRebuildGap * 2, COVER_REBUILD_GAP_MAX_MS) : COVER_REBUILD_GAP_MS;
        coverRebuiltAt = now;
        console.info(`cover video: rebuilt (${coverStuck ? 'repeated stalls' : 'no frame for ' + Math.round(still) + ' ms'})`
            + ` at ${vid.currentTime.toFixed(2)}s, readyState ${vid.readyState}, ${vid.dataset.src}`);
        rebuildCoverVideo(vid, src);
    }

    /** A new <video> on the same blob, from the same frame. The stuck one stays
     *  underneath, showing its last frame, until the new one plays. */
    function rebuildCoverVideo(old, src) {
        dropOldCoverVideos();
        const vid = old.cloneNode(false);
        const t = old.currentTime;
        old.removeAttribute('id');
        old.pause();
        vid.hidden = true;
        vid.muted = true;                 // a clone isn't reliably muted, and only muted may autoplay
        old.after(vid);
        coverStuck = false;
        coverStallAt = 0;
        coverFrameAt = performance.now();
        wireCoverVideo(vid);
        vid.addEventListener('loadedmetadata', () => {
            if (vid.getAttribute('src') !== src) return;   // the song changed meanwhile
            try { vid.currentTime = t; } catch (e) { /* starts from 0 instead */ }
            syncCoverVideo();
        }, { once: true });
        vid.load();
    }

    /** Stuck videos that were replaced: emptied first, so they let go of their decoder. */
    function dropOldCoverVideos() {
        document.querySelectorAll('#coverWrap .cover-vid:not(#coverVid)').forEach((v) => {
            v.removeAttribute('src');
            v.load();
            v.remove();
        });
    }

    // ── Now playing ────────────────────────────────────────────────
    function renderNowPlaying() {
        const song = Player.current();
        const cover = $('cover');
        const ph = $('coverPh');
        if (!song) {
            renderCoverVideo(null);
            $('npTitle').textContent = catalogReady ? I18n.t('status.pressPlay') : I18n.t('status.loading');
            $('npSub').textContent = '';
            $('npRating').innerHTML = '';
            $('npShareBtn').hidden = true;
            $('npRatingHint').textContent = '';
            cover.hidden = true;
            ph.style.setProperty('--hue', 280);
            $('backdrop').style.backgroundImage = '';
            $('newBadge').hidden = true;
            updateMediaLinks(null);
            return;
        }
        $('npTitle').textContent = song.label;
        const bits = [];
        if (song.created) bits.push(esc(fmtDate(song.created)));
        const plIds = (song.playlists || []).filter((id) => Catalog.playlistName(id));
        const pls = plIds.map((id) => Catalog.playlistName(id));
        // A game already named in a playlist ("TANTЯO Gameplay") isn't listed
        // again on its own (Ryan, 2026-12-06); the playlist name links to it.
        const named = (slug) => GAMES[slug] && pls.some((n) => new RegExp(GAMES[slug].match, 'i').test(n));
        const games = (song.games || []).filter((g) => !named(g)).map((g) => gameLink(g));
        if (games.length) bits.push(games.join(' · '));
        // Each playlist name is a link on hover: a click narrows the Playlists
        // filter to just that one (Ryan, 2026-12-11). A game named inside it
        // keeps its own link to the game.
        if (pls.length) bits.push(plIds.map((id, i) =>
            `<span class="cat-link" data-cat="${esc(id)}" role="link" tabindex="0" title="${esc(I18n.t('filter.only'))}">${linkifyGames(esc(pls[i]))}</span>`
        ).join(' · '));
        let badges = '';
        if (song.explicit) badges += `<span class="tag">${esc(I18n.t('song.explicit'))}</span>`;
        // Skip the tag when an "Instrumental" playlist is already named on this
        // line: two of them read as redundant (Ryan, 2026-12-06).
        const saysInstrumental = pls.some((name) => /instrumental/i.test(name));
        if (song.instrumental && !saysInstrumental) badges += `<span class="tag">${esc(I18n.t('song.instrumental'))}</span>`;
        $('npSub').innerHTML = bits.join(' — ') + (badges ? ' ' + badges : '');
        updateMediaLinks(song);

        ph.style.setProperty('--hue', hueFor(song.key));
        if (song.cover) {
            // The full image in its own shape when there is one, else the square.
            const full = fullCover(song);
            const src = full ? fullUrl(full, '.jpg') : song.cover;
            setCoverRatio(full ? full.r : 1);
            cover.hidden = false;
            cover.onerror = () => {
                if (cover.getAttribute('src') !== song.cover) {      // full one missing: the square
                    setCoverRatio(1);
                    cover.src = song.cover;
                    return;
                }
                cover.hidden = true; $('backdrop').style.backgroundImage = '';
            };
            if (cover.getAttribute('src') !== src) cover.src = src;
            $('backdrop').style.backgroundImage = `url("${song.cover.replace(/"/g, '%22')}")`;
        } else {
            setCoverRatio(1);
            cover.hidden = true;
            cover.removeAttribute('src');
            $('backdrop').style.backgroundImage = '';
        }
        renderCoverVideo(song);
        const since = Player.sessionSince();
        $('newBadge').hidden = !(since && Queue.arrivedAt(song) > since);
        renderNowRating();
    }

    function renderNowRating() {
        const song = Player.current();
        if (!song) return;
        $('npRating').innerHTML = ratingHtml(song.key);
        $('npShareBtn').hidden = false;
        const r = Ratings.get(song.key);
        let hint = I18n.t('rate.' + r);
        if (r > 0 && !Player.isEligible(song)) hint += ' · ' + I18n.t('rate.outOfRotation');
        $('npRatingHint').textContent = hint;
    }

    /** The line under the song's details: "Open on Suno". Sharing is the
     *  icon beside the stars (Ryan, 2026-12-07). */
    function updateMediaLinks(song) {
        const existing = document.getElementById('songLinks');
        if (existing) existing.remove();
        if (!song) return;
        const line = document.createElement('span');
        line.id = 'songLinks';
        line.className = 'song-links';
        if (song.suno) {
            const a = document.createElement('a');
            a.className = 'suno-song';
            a.href = AppConfig.SUNO_SONG_URL + encodeURIComponent(song.suno);
            a.target = '_blank';
            a.rel = 'noopener';
            a.textContent = I18n.t('btn.sunoSong');
            a.addEventListener('click', () => Tracking.suno('song'));
            line.appendChild(a);
        }
        if (!line.childNodes.length) return;
        $('npSub').appendChild(document.createElement('br'));
        $('npSub').appendChild(line);
    }

    function renderTransport() {
        const playing = Player.isPlaying();
        $('playBtn').classList.toggle('playing', playing);
        const label = I18n.t(playing ? 'btn.pause' : 'btn.play');
        $('playBtn').setAttribute('aria-label', label);
        $('playBtn').title = label;
        $('shuffleBtn').classList.toggle('on', Settings.read('shuffle'));
        $('shuffleBtn').setAttribute('aria-pressed', Settings.read('shuffle'));
        const rep = Settings.read('repeat');
        $('repeatBtn').classList.toggle('on', rep !== 'off');
        $('repeatOne').hidden = rep !== 'one';
        $('repeatBtn').title = I18n.t('repeat.' + rep);
        $('repeatBtn').setAttribute('aria-label', I18n.t('repeat.' + rep));
        renderStatus();
    }

    // An always-visible mute toggle, so silence is never a mystery hidden in
    // Settings (Ryan, 2026-12-07), at the left of a volume bar below the
    // transport controls (Ryan, 2026-12-08). Volume 0 shows as muted too.
    let volDragging = false;
    function renderMuted() {
        const silent = Settings.read('muted') || Settings.read('volume') <= 0;
        const vol = $('volume'), pct = Math.round(Settings.read('volume') * 100);
        if (document.activeElement !== vol || !volDragging) vol.value = pct;
        vol.style.setProperty('--v', pct + '%');
        vol.classList.toggle('off', silent);
        const btn = $('muteBtn'), label = I18n.t(silent ? 'muted.unmute' : 'settings.mute');
        btn.classList.toggle('muted', silent);
        btn.setAttribute('aria-pressed', String(silent));
        btn.setAttribute('aria-label', label);
        btn.title = label;
    }

    function renderStatus(extra) {
        let msg = '';
        if (extra === 'error') msg = I18n.t('status.songError');
        else if (!catalogReady) msg = catalogFailed ? I18n.t('status.offline') : I18n.t('status.loading');
        else if (!Player.pool().length && !Player.newQueueLength()) msg = I18n.t('status.empty');
        else if (Player.isStopped()) msg = I18n.t('status.ended');
        else if (Player.newQueueLength()) msg = I18n.t('status.newQueued', { n: Player.newQueueLength() });
        $('status').textContent = msg;
    }

    function onTime(t, d) {
        $('tCur').textContent = fmtTime(t);
        $('tDur').textContent = fmtTime(d);
        if (!seeking && isFinite(d) && d > 0) $('seek').value = Math.round((t / d) * 1000);
    }

    // ── Library ────────────────────────────────────────────────────
    function queueRender() {
        if (renderQueued) return;
        renderQueued = true;
        requestAnimationFrame(() => { renderQueued = false; renderLibrary(); });
    }

    function renderSoundtracks() {
        const games = gamesInCatalog();
        let current = Settings.read('soundtrack');
        if (current !== 'all' && !games.includes(current)) current = 'all';
        const btn = (value, label) =>
            `<button data-soundtrack="${esc(value)}" role="radio" class="${value === current ? 'on' : ''}" aria-checked="${value === current}">${esc(label)}</button>`;
        $('soundtrackButtons').innerHTML = btn('all', I18n.t('soundtrack.all')) +
            games.map((g) => btn(g, GAMES[g] ? GAMES[g].name : g)).join('');
        $('soundtrackButtons').classList.add('auto');
        const linked = games.filter((g) => GAMES[g]).map((g) => gameLink(g));
        $('soundtrackHint').innerHTML = linked.length ? I18n.t('soundtrack.hint', { games: linked.join(' · ') }) : '';
    }

    function renderModes() {
        renderSoundtracks();
        const mode = Settings.read('mode');
        document.querySelectorAll('#modeButtons button').forEach((b) => {
            const on = Number(b.dataset.mode) === mode;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', on);
        });
    }

    function renderCategories() {
        const excluded = new Set(Settings.readJson('excludedPlaylists'));
        // Counted the way the list shows them: one song per explicit/clean pair.
        const hideExplicit = Settings.read('hideExplicit');
        // Karaoke tracks are never listed (Queue.karaokeKeys), so not counted.
        const karaoke = Queue.karaokeKeys(Catalog.all());
        const songs = Catalog.all().filter((s) => Queue.explicitOk(s, hideExplicit) && !karaoke.has(s.key));
        const cats = Catalog.playlists().map((p) => ({ id: p.id, name: p.name,
            count: songs.filter((s) => (s.playlists || []).includes(p.id)).length }));
        const loose = songs.filter((s) => !(s.playlists || []).length).length;
        if (loose) cats.push({ id: Queue.UNCATEGORIZED, name: I18n.t('filter.uncategorized'), count: loose });
        $('catList').innerHTML = cats.map((c) => `
            <label class="cat">
                <input type="checkbox" data-cat="${esc(c.id)}" ${excluded.has(c.id) ? '' : 'checked'}>
                <span class="cat-name"><span class="cat-label">${esc(c.name)}</span><span class="cat-count">(${c.count})</span></span>
            </label>`).join('');
        const tickedCats = cats.filter((c) => !excluded.has(c.id));
        // One playlist alone names it: "(1/13 - Easter Egg)" (Ryan, 2026-12-11).
        $('catSummary').textContent = tickedCats.length === 1
            ? `(1/${cats.length} - ${tickedCats[0].name})`
            : `(${tickedCats.length}/${cats.length})`;
    }

    function catIdFromAttr(v) { return v === Queue.UNCATEGORIZED ? v : Number(v); }

    function renderLibrary() {
        renderModes();
        renderCategories();
        $('sortSelect').value = Settings.read('sort');
        const all = Player.ordered();
        const term = ($('search').value || '').trim().toLowerCase();
        const current = Player.current();
        let inRotation = 0, neverCount = 0;
        const rows = [];
        const excluded = new Set(Settings.readJson('excludedPlaylists'));
        const hideExplicit = Settings.read('hideExplicit');
        const soundtrack = Settings.read('soundtrack');
        // Instrumental versions only with Instrumental alone ticked (queue.js).
        const versions = Queue.instrumentalVersions(Catalog.playlists(), Catalog.all(), excluded);
        for (const s of all) {
            const eligible = Player.isEligible(s);
            if (eligible) inRotation++;
            // The list shows what the playlist / explicit filters let through
            // (the explicit setting shows one song of each explicit/clean pair).
            if (!Queue.inTickedPlaylist(s, excluded, versions) || !Queue.explicitOk(s, hideExplicit) || !Queue.inSoundtrack(s, soundtrack)) continue;
            if (Ratings.get(s.key) <= 0) neverCount++;
            if (term && !s.label.toLowerCase().includes(term)) continue;
            const isCur = current && current.key === s.key;
            // Songs the listening mode leaves out are hidden (Ryan, 2026-12-06:
            // Favorites should list only favorites). Shown dimmed anyway:
            //  - the current song, so it's always in the list;
            //  - every match while searching, so any song can be found and re-rated;
            //  - ⊘ songs in Everything mode, the one place they can be un-marked.
            const never = Ratings.get(s.key) <= 0;
            if (neverOnly) { if (!never) continue; }
            else if (!eligible && !isCur && !term && !(never && Settings.read('mode') === 1)) continue;
            const thumb = s.cover
                ? `<img class="thumb" src="${esc(s.cover)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'thumb ph',style:'--hue:${hueFor(s.key)}'}))">`
                : `<span class="thumb ph" style="--hue:${hueFor(s.key)}"></span>`;
            rows.push(`
                <li class="song${isCur ? ' current' : ''}${eligible ? '' : ' out'}" data-key="${esc(s.key)}" tabindex="0">
                    ${thumb}
                    <div class="song-text">
                        <div class="song-title">${esc(s.label)}${s.explicit ? ' <span class="tag">E</span>' : ''}</div>
                        <div class="song-meta">${esc(fmtDate(s.created))}</div>
                    </div>
                    <div class="rating rating-sm">${ratingHtml(s.key)}</div>
                </li>`);
        }
        // Un-marked the last ⊘ song while the list showed only those: the
        // filter (and its label) would be gone with nothing to switch it off,
        // so drop it and draw the full list (Ryan, 2026-12-07).
        if (neverOnly && !neverCount) { neverOnly = false; renderLibrary(); return; }
        $('songList').innerHTML = rows.join('') || `<li class="empty">${esc(I18n.t('list.noMatch'))}</li>`;
        if (current && current.key !== scrolledTo) revealCurrent();
        // The total leaves out the other half of each explicit/clean pair: only
        // one of the two can ever play, so with everything in play it reads
        // "270 of 270", not "of 271" (Ryan, 2026-12-06).
        // Hidden instrumental versions and karaoke tracks aren't in it either.
        const total = all.filter((s) => Queue.explicitOk(s, hideExplicit) && !versions.karaoke.has(s.key) &&
            !(Queue.isInstrumentalVersion(s, versions) && !versions.shown)).length;
        // Say how many the ⊘ rating keeps out: in Everything mode with every
        // playlist ticked it's the only reason a song is missing, and the bare
        // "269 of 270" read as a bug (Ryan, 2026-12-07).
        $('libCount').innerHTML = esc(I18n.t('list.count', { n: inRotation, total }))
            + (neverCount ? ` · <button type="button" class="never-filter${neverOnly ? ' on' : ''}" aria-pressed="${neverOnly}"`
                + ` title="${esc(I18n.t(neverOnly ? 'list.neverAll' : 'list.neverOnly'))}">${esc(I18n.t('list.never', { n: neverCount }))}</button>` : '');
        $('openLibraryCount').textContent = `(${inRotation})`;
        renderStatus();
    }

    function initLibrary() {
        $('soundtrackButtons').addEventListener('click', (e) => {
            const b = e.target.closest('button[data-soundtrack]');
            if (!b) return;
            Settings.write('soundtrack', b.dataset.soundtrack);
            toast(I18n.t('soundtrack.toast', { soundtrack: b.textContent }));
        });
        $('modeButtons').addEventListener('click', (e) => {
            const b = e.target.closest('button[data-mode]');
            if (b) setMode(Number(b.dataset.mode));
        });
        $('catList').addEventListener('change', (e) => {
            const cb = e.target.closest('input[data-cat]');
            if (!cb) return;
            const id = catIdFromAttr(cb.dataset.cat);
            const excluded = new Set(Settings.readJson('excludedPlaylists'));
            if (cb.checked) excluded.delete(id); else excluded.add(id);
            Settings.writeJson('excludedPlaylists', [...excluded]);
        });
        $('catAll').addEventListener('click', () => Settings.writeJson('excludedPlaylists', []));
        $('catNone').addEventListener('click', () => {
            const ids = Catalog.playlists().map((p) => p.id).concat([Queue.UNCATEGORIZED]);
            Settings.writeJson('excludedPlaylists', ids);
        });
        // A playlist name under the song title: tick that playlist alone.
        const onlyCat = (el) => {
            const id = catIdFromAttr(el.dataset.cat);
            const ids = Catalog.playlists().map((p) => p.id).concat([Queue.UNCATEGORIZED]);
            Settings.writeJson('excludedPlaylists', ids.filter((x) => x !== id));
            toast(I18n.t('filter.onlyToast', { name: Catalog.playlistName(id) || '' }));
        };
        $('npSub').addEventListener('click', (e) => {
            const el = e.target.closest('.cat-link');
            if (el && !e.target.closest('a.game-link')) onlyCat(el);
        });
        $('npSub').addEventListener('keydown', (e) => {
            const el = e.target.closest('.cat-link');
            if (el && e.target === el && e.key === 'Enter') { e.preventDefault(); onlyCat(el); }
        });
        $('search').addEventListener('input', queueRender);
        $('libCount').addEventListener('click', (e) => {
            if (!e.target.closest('.never-filter')) return;
            neverOnly = !neverOnly;
            renderLibrary();
        });
        $('sortSelect').addEventListener('change', (e) => Settings.write('sort', e.target.value));
        const playRow = (li) => { const s = Catalog.get(li.dataset.key); if (s) Player.play(s); };
        $('songList').addEventListener('click', (e) => {
            const li = e.target.closest('li.song');
            if (li && !e.target.closest('.r-btn')) playRow(li);
        });
        $('songList').addEventListener('keydown', (e) => {
            const li = e.target.closest('li.song');
            if (li && e.key === 'Enter') { e.preventDefault(); playRow(li); }
        });
        $('openLibrary').addEventListener('click', openLibrary);
        $('closeLibrary').addEventListener('click', closeLibrary);
    }

    function openLibrary() { if (view === 'blogs') setView('music'); $('library').classList.add('open'); document.body.classList.add('sheet-open'); revealCurrent(); }

    // Keep the playing song in view (Ryan, 2026-12-07): scroll the list to it
    // when a new song starts and when the phone sheet opens. Only on those
    // moments, so it never fights someone scrolling around mid-song. Scrolls
    // the list alone, never the page. A list that can't be seen (closed
    // sheet) is skipped and caught up on opening.
    let scrolledTo = null;
    function revealCurrent() {
        const list = $('songList');
        const cur = Player.current();
        if (!cur || !list.clientHeight) return;
        const li = list.querySelector('li.current');
        if (!li) return;
        scrolledTo = cur.key;
        const top = li.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        const want = top - (list.clientHeight - li.offsetHeight) / 2;   // centred
        if (top < list.scrollTop || top + li.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTo({ top: Math.max(0, want), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        }
    }
    function closeLibrary() { $('library').classList.remove('open'); document.body.classList.remove('sheet-open'); }

    function setMode(m) { Settings.write('mode', m); toast(I18n.t('mode.toast', { mode: I18n.t('mode.' + m) })); }

    // ── Digeratist's Favorites sync ─────────────────────────────────
    // Ctrl+Shift+F, only in a browser opted out of tracking (?track=false,
    // sticky): that's Digeratist's own copy. Publishes his 3-star songs as
    // the set listening mode 4 plays. (Ryan asked for Ctrl+F4, but Chrome and
    // Edge close the tab on it before a page ever sees the key.)
    // Unauthenticated on purpose for now (Ryan, 2026-12-08); see the API's
    // artist_favorites().
    async function syncArtistFavorites() {
        // Hidden playlists' songs too, so publishing never drops them.
        const keys = Catalog.everything().filter((s) => Ratings.get(s.key) === 3).map((s) => s.key);
        if (!keys.length) { toast(I18n.t('artistFav.none')); return; }
        if (!confirm(I18n.t('artistFav.confirm', { n: keys.length }))) return;
        try {
            const res = await fetch(AppConfig.API + '/api/digeratist/artist-favorites', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ keys }),
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            toast(I18n.t('artistFav.synced', { n: data.count }));
            if (await Catalog.refresh()) onCatalog();
        } catch (e) {
            toast(I18n.t('artistFav.failed'));
        }
    }

    function initArtistSync() {
        document.addEventListener('keydown', (e) => {
            if (!(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyF')) return;
            if (Tracking.enabled()) return;   // anyone else: the key does nothing
            e.preventDefault();
            syncArtistFavorites();
        });
    }

    // ── Title: "THE SOUNDTRACKS" exactly as wide as "DIGERATIST" ────────
    // Different fonts, and both sizes follow the viewport, so no fixed CSS can
    // match them. Measure the ink (text minus the trailing letter-spacing)
    // and stretch the subtitle horizontally only, keeping its height (Ryan,
    // 2026-12-06). The negative/positive margin makes its layout box match.
    function inkWidth(el) {
        const r = document.createRange();
        r.selectNodeContents(el);
        const box = r.getBoundingClientRect().width;
        return { box, ink: box - (parseFloat(getComputedStyle(el).letterSpacing) || 0) };
    }
    function fitBrandSub() {
        const main = $('brandMain'), sub = $('brandSub');
        sub.style.transform = '';
        sub.style.marginInlineEnd = '';
        const m = inkWidth(main), s = inkWidth(sub);
        if (!m.ink || !s.ink) return;
        const scale = m.ink / s.ink;
        sub.style.transformOrigin = getComputedStyle(sub).direction === 'rtl' ? 'right center' : 'left center';
        sub.style.transform = `scaleX(${scale})`;
        sub.style.marginInlineEnd = `${(scale - 1) * s.box}px`;
    }
    let fitQueued = false;
    function queueFitBrandSub() {
        if (fitQueued) return;
        fitQueued = true;
        requestAnimationFrame(() => { fitQueued = false; fitBrandSub(); });
    }

    // ── The blogs (Ryan, 2026-12-11) ───────────────────────────────
    // Hovering the title (or tabbing to it) shows the OTHER view's subtitle,
    // "THE BLOGS" over the music and "THE SOUNDTRACKS" over the blogs; a
    // click switches to it. Wide screens keep the player, narrowed to a
    // portrait column, with the blogs where the song list was; on phones the
    // blogs take the main area and the music plays on. Hover means a mouse: a
    // tap opens a button naming the other view instead (2026-12-12). Right after a click the subtitle stays on the view
    // just chosen until the pointer leaves, so it doesn't flip straight back.
    let view = 'music';
    let brandHover = false, brandHoverHeld = false;
    function brandSubText() {
        const blogs = (view === 'blogs') !== (brandHover && !brandHoverHeld);
        return blogs ? AppConfig.BLOGS_SUBTITLE : PROJECT_NAME.split(': ').slice(1).join(': ');
    }
    function renderBrand() {
        const sub = $('brandSub'), text = brandSubText();
        if (sub.textContent !== text) { sub.textContent = text; fitBrandSub(); }
        const btn = $('brandBtn');
        btn.setAttribute('aria-pressed', String(view === 'blogs'));
        btn.title = I18n.t(view === 'blogs' ? 'blog.hide' : 'blog.show');
        $('brandSwitch').textContent = btn.title;
        renderTitle();
    }
    // The tab (or app window) is named after the song while one plays, in
    // either view, and goes back to the app's name on pause (Ryan,
    // 2026-12-17). In a tab the song comes first, as a narrow tab cuts off
    // the end. The installed app has to start with the app's own name: Chrome
    // shows nothing but that name for any title that doesn't.
    function renderTitle() {
        const brand = PROJECT_NAME.split(': ')[0];
        const song = Player.isPlaying() && Player.current();
        const title = song ? (matchMedia('(display-mode: standalone)').matches ? `${PROJECT_NAME} — ${song.label}` : `${song.label} — ${brand}`)
            : view === 'blogs' ? `${brand}: ${AppConfig.BLOGS_SUBTITLE}` : PROJECT_NAME;
        if (document.title !== title) document.title = title;
    }
    function setView(v) {
        if (v === view) return;
        view = v;
        Settings.write('view', v);
        const blogs = v === 'blogs';
        document.body.classList.toggle('view-blogs', blogs);
        $('blogs').hidden = !blogs;
        renderBrand();
        if (blogs) { closeLibrary(); Blogs.show(); }
        else requestAnimationFrame(revealCurrent);
    }
    /**
     * The icon's tooltip and the title's switch button. A finger can't hover,
     * so a tap toggles them, and a tap anywhere else closes them (Ryan,
     * 2026-12-12). wasTap() in a click handler: was this click a tap? The
     * pointerdown says so: older Safaris' click events don't, and a click
     * from the keyboard has none.
     */
    let pointer = '';
    function wasTap() { const p = pointer; pointer = ''; return !!p && p !== 'mouse'; }
    function initBrandTips() {
        const icon = $('brandIcon'), pop = $('brandPop');
        const tip = (on) => icon.classList.toggle('open', on);
        document.addEventListener('pointerdown', (e) => {
            pointer = e.pointerType;
            if (!icon.contains(e.target)) tip(false);
            if (!pop.parentNode.contains(e.target)) pop.hidden = true;
        }, true);
        icon.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') tip(true); });
        icon.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') tip(false); });
        icon.addEventListener('focus', () => { if (icon.matches(':focus-visible')) tip(true); });
        icon.addEventListener('blur', () => tip(false));
        icon.addEventListener('click', () => { if (wasTap()) tip(!icon.classList.contains('open')); });
        $('brandSwitch').addEventListener('click', () => {
            pop.hidden = true;
            setView(view === 'blogs' ? 'music' : 'blogs');
        });
    }
    function initBlogs() {
        Blogs.init();
        initBrandTips();
        const btn = $('brandBtn');
        const hover = (on) => { brandHover = on; if (!on) brandHoverHeld = false; renderBrand(); };
        btn.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') hover(true); });
        btn.addEventListener('pointerleave', () => hover(false));
        btn.addEventListener('focus', () => { if (btn.matches(':focus-visible')) hover(true); });
        btn.addEventListener('blur', () => hover(false));
        btn.addEventListener('click', () => {
            if (wasTap()) { $('brandPop').hidden = !$('brandPop').hidden; return; }
            brandHoverHeld = brandHover;
            setView(view === 'blogs' ? 'music' : 'blogs');
        });
        // Opens in whichever view was left last time, except that a shared
        // song's link always opens on the player (on phones the blogs would
        // hide it).
        if (Settings.read('view') === 'blogs' && !Tracking.sharedSong()) setView('blogs');
    }

    // ── Static text ────────────────────────────────────────────────
    function refreshText() {
        renderTitle();
        const parts = PROJECT_NAME.split(': ');
        $('brandMain').textContent = parts[0];
        $('brandSub').textContent = brandSubText();
        queueFitBrandSub();
        if (typeof renderMuted === 'function') renderMuted();
        // The icon's tooltip: the film's title in the app title's font.
        const [before, after = ''] = I18n.t('brand.iconTip').split('{movie}');
        $('iconTip').innerHTML = `${esc(before)}<span class="tip-movie">Die Hard 2: Die Harder</span>${esc(after)}`;
        I18n.applyTranslations();
        renderBrand();
        if (view === 'blogs') Blogs.refresh();
        // "Stats off" shows when this browser has opted out (?track=false, or
        // a dev host), so the installed app can confirm it isn't counting you.
        $('versionLine').textContent = `${PROJECT_NAME} v${PAGE_VERSION}` +
            (Tracking.enabled() ? '' : ` · ${I18n.t('settings.trackingOff')}`);
        renderNowPlaying();
        renderTransport();
        if (catalogReady) renderLibrary();
    }

    // ── Controls ───────────────────────────────────────────────────
    // ── Lyrics over the cover (Ryan, 2026-12-07) ─────────────────────
    // The button shows for songs that have lyrics; on (the default), they
    // cover the art while the song plays, and the line being sung lights up
    // and is kept in view. Paused, the art comes back (Ryan, 2026-12-07). Scrolling them by
    // hand pauses the following for a few seconds; tapping a line jumps the
    // song there. Words-only songs (no timings yet) just scroll.
    const LYRICS_HOLD_MS = 4000;
    // Over the cover, they go this long after the last line is over, so the
    // art is back for the outro (Ryan, 2026-12-12; .done in styles.css).
    const LYRICS_OUTRO_S = 1.5;
    let lyricsFor = null, lyricsLines = null, lyricsIdx = -1, lyricsHold = 0;

    // Karaoke (Ryan, 2026-12-08): shown for songs that have an instrumental
    // version; on, that version plays under the lyrics (player.js).
    function renderKaraoke() {
        const has = !!Player.karaokeSong();
        const on = has && Settings.read('karaoke');
        const btn = $('karaokeBtn');
        btn.hidden = !has;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', String(on));
    }

    function renderLyrics(refetch) {
        renderKaraoke();
        const cur = Player.current();
        // The catalogue's copy: its lyrics flag is current after a refresh.
        const song = cur && (Catalog.get(cur.key) || cur);
        const has = !!(song && song.lyrics);
        const on = has && Settings.read('showLyrics');
        const btn = $('lyricsBtn'), box = $('lyrics');
        btn.hidden = !has;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', String(on));
        $('editBtn').hidden = !LyricEditor.allowed(song);
        // Wide screens set the lyrics beside the cover (styles.css).
        $('coverWrap').classList.toggle('has-lyrics', on);
        if (!on) { box.hidden = true; lyricsFor = null; lyricsLines = null; lyricsRoom(); return; }
        const wasHidden = box.hidden;
        box.hidden = !Player.isPlaying();
        lyricsRoom();
        // Back from a pause: straight to the line being sung.
        if (wasHidden && !box.hidden && lyricsFor === song.key) followLyrics(Player.time().t, true);
        if (!box.hidden) wordLoop();
        if (!refetch && lyricsFor === song.key) return;
        lyricsFor = song.key; lyricsLines = null; lyricsIdx = -1; wordLine = -1; wordIdx = -1;
        box.innerHTML = '';
        box.classList.remove('untimed', 'done');
        box.classList.add('waiting');   // until the first line is sung
        lyricsRoom();
        box.scrollTop = 0;
        Lyrics.get(song).then((lines) => {
            if (lyricsFor !== song.key) return;   // moved on meanwhile
            if (!lines) {
                box.innerHTML = `<p class="ly-msg">${esc(I18n.t('lyrics.failed'))}</p>`;
                box.classList.remove('waiting'); lyricsRoom();
                return;
            }
            lyricsLines = lines;
            box.classList.toggle('untimed', !Lyrics.timed(lines));
            // Words only: no first line to wait for.
            if (!Lyrics.timed(lines)) { box.classList.remove('waiting'); lyricsRoom(); }
            box.innerHTML = '<div class="ly-pad"></div>'
                + lines.map((l, i) => {
                    if (!l.x) return '<p class="ly-gap"></p>';
                    // Lines with word times get a span per word, for the highlight.
                    const ws = Lyrics.words(l);
                    // A redacted word keeps its two faces on the span (Lyrics.face).
                    const span = (w) => {
                        const c = Lyrics.face(w, false);
                        const r = c === w ? '' : ` data-c="${esc(c)}" data-r="${esc(Lyrics.face(w, true))}"`;
                        return `<span class="lw"${r}>${esc(c)}</span>`;
                    };
                    const body = ws ? ws.map(span).join(' ') : esc(Lyrics.face(l.x, false));
                    return `<p class="ly" data-i="${i}">${body}</p>`;
                }).join('')
                + '<div class="ly-pad"></div>';
            followLyrics(Player.time().t, true);
            wordLoop();
        });
    }

    // The current word (Ryan, 2026-12-08). The audio's timeupdate comes only
    // about four times a second, too coarse for words, so while lyrics show
    // and the song plays, a 50 ms timer reads the time itself. Words
    // already sung in the line stay lit; the one being sung is highlighted,
    // and starts fading Lyrics.WORD_HOLD_S after it began even if the next word
    // hasn't come yet (Ryan, 2026-12-08: a long-held word stayed lit).
    let wordFrame = 0, wordLine = -1, wordIdx = -1, wordHeld = false;
    function markWords() {
        const box = $('lyrics');
        const line = lyricsLines && lyricsLines[lyricsIdx];
        const t = Player.time().t;
        const idx = lyricsIdx >= 0 && Lyrics.words(line) ? Lyrics.wordAt(line, t) : -1;
        const held = idx >= 0 && t - Lyrics.wordTimes(line)[idx] > Lyrics.WORD_HOLD_S;
        if (lyricsIdx === wordLine && idx === wordIdx && held === wordHeld) return;
        if (wordLine !== lyricsIdx) {
            box.querySelectorAll('.lw.sung, .lw.lw-now').forEach((s) => s.classList.remove('sung', 'lw-now'));
            // The next line came: redacted words go back under cover.
            box.querySelectorAll('.lw[data-r]').forEach((s) => { s.textContent = s.dataset.c; });
        }
        wordLine = lyricsIdx; wordIdx = idx; wordHeld = held;
        const p = lyricsIdx >= 0 ? box.querySelector(`.ly[data-i="${lyricsIdx}"]`) : null;
        if (!p) return;
        p.querySelectorAll('.lw').forEach((s, i) => {
            s.classList.toggle('sung', i < idx || (i === idx && held));
            s.classList.toggle('lw-now', i === idx && !held);
            if (s.dataset.r) s.textContent = i <= idx ? s.dataset.r : s.dataset.c;
        });
    }
    // 20 checks a second is plenty for words, and unlike an every-frame
    // loop it leaves the main thread idle between them (the animated cover
    // stuttered with lyrics on, 2026-12-08).
    const WORD_TICK_MS = 50;
    function wordLoop() {
        if (wordFrame) return;
        const step = () => {
            wordFrame = 0;
            const box = $('lyrics');
            if (!lyricsLines || box.hidden || !Player.isPlaying()) return;
            followLyrics(Player.time().t);
            markWords();
            wordFrame = setTimeout(step, WORD_TICK_MS);
        };
        wordFrame = setTimeout(step, WORD_TICK_MS);
    }

    // Wide screens make room beside the cover only while lines are on show
    // (Ryan, 2026-12-07): paused or before the first line, the cover sits
    // centred, and slides over when the lyrics appear.
    function lyricsRoom() {
        const box = $('lyrics');
        $('coverWrap').classList.toggle('lyrics-shown', !box.hidden && !box.classList.contains('waiting'));
    }

    function followLyrics(t, jump) {
        const box = $('lyrics');
        if (!lyricsLines || box.hidden || !Lyrics.timed(lyricsLines)) return;
        // Not while the listener is scrolling them; a seek back shows them again.
        box.classList.toggle('done', t > Lyrics.endAt(lyricsLines) + LYRICS_OUTRO_S && Date.now() >= lyricsHold);
        const idx = Lyrics.lineAt(lyricsLines, t);
        if (idx === lyricsIdx && !jump) return;
        // The art stays until the first line is sung (Ryan, 2026-12-07), and
        // comes back if the listener seeks to before it.
        box.classList.toggle('waiting', idx < 0);
        lyricsRoom();
        const old = box.querySelector('.ly.ly-now');
        if (old) old.classList.remove('ly-now');
        lyricsIdx = idx;
        const p = idx >= 0 ? box.querySelector(`.ly[data-i="${idx}"]`) : null;
        if (p) p.classList.add('ly-now');
        if (!jump && Date.now() < lyricsHold) return;   // the listener is reading ahead
        const top = p ? p.offsetTop - (box.clientHeight - p.offsetHeight) * 0.4 : 0;
        const calm = jump || matchMedia('(prefers-reduced-motion: reduce)').matches;
        box.scrollTo({ top: Math.max(0, top), behavior: calm ? 'auto' : 'smooth' });
    }

    function initLyrics() {
        const box = $('lyrics');
        $('lyricsBtn').addEventListener('click', () => Settings.write('showLyrics', !Settings.read('showLyrics')));
        // The word-timing editor (Digeratist's own browser only): its edits show
        // over the cover at once.
        LyricEditor.init();
        let editing = false;
        LyricEditor.onChange(() => {
            renderLyrics(true);
            if (editing !== LyricEditor.isOpen()) {
                editing = LyricEditor.isOpen();
                if (editing) syncCoverVideo(); else coverBackInSight();
            }
        });
        Player.onSong(() => LyricEditor.songChanged());
        $('editBtn').addEventListener('click', () => LyricEditor.start());
        $('karaokeBtn').addEventListener('click', () => {
            const on = !Settings.read('karaoke');
            Settings.write('karaoke', on);
            if (on && !Settings.read('showLyrics')) Settings.write('showLyrics', true);   // karaoke is singing along
        });
        const hold = () => { lyricsHold = Date.now() + LYRICS_HOLD_MS; };
        box.addEventListener('wheel', hold, { passive: true });
        box.addEventListener('touchmove', hold, { passive: true });
        box.addEventListener('click', (e) => {
            const p = e.target.closest('.ly');
            const l = p && lyricsLines && lyricsLines[Number(p.dataset.i)];
            if (!l || l.t == null) return;
            lyricsHold = 0;
            Player.seek(l.t);
            followLyrics(l.t, true);
        });
    }

    function initControls() {
        $('playBtn').addEventListener('click', () => Player.toggle());
        $('nextBtn').addEventListener('click', () => Player.next());
        $('prevBtn').addEventListener('click', () => Player.prev());
        $('shuffleBtn').addEventListener('click', () => {
            Settings.write('shuffle', !Settings.read('shuffle'));
            toast(I18n.t(!Settings.read('shuffle') ? 'shuffle.off' : Settings.read('shuffleNewer') ? 'shuffle.on' : 'shuffle.onPlain'));
        });
        $('repeatBtn').addEventListener('click', cycleRepeat);
        $('muteBtn').addEventListener('click', () => {
            if (Settings.read('muted') || Settings.read('volume') <= 0) {
                Settings.write('muted', false);
                if (Settings.read('volume') <= 0) Settings.write('volume', 0.5);
            } else Settings.write('muted', true);
        });
        // Moving the volume bar unmutes, as Windows does.
        const vol = $('volume');
        vol.addEventListener('input', () => {
            volDragging = true;
            Settings.write('volume', Math.max(0, Math.min(1, vol.value / 100)));
            if (Settings.read('muted') && vol.value > 0) Settings.write('muted', false);
        });
        vol.addEventListener('change', () => { volDragging = false; });
        const seek = $('seek');
        seek.addEventListener('input', () => {
            seeking = true;
            const d = Player.time().d;
            if (isFinite(d)) $('tCur').textContent = fmtTime((seek.value / 1000) * d);
        });
        seek.addEventListener('change', () => {
            const d = Player.time().d;
            if (isFinite(d)) Player.seek((seek.value / 1000) * d);
            seeking = false;
        });
        $('settingsBtn').addEventListener('click', () => Settings.openPopup());
        $('shareBtn').addEventListener('click', () => Share.open());
        // Shares the playing song: the link opens the app on it (Share.openSong).
        $('npShareBtn').addEventListener('click', () => { const s = Player.current(); if (s) Share.openSong(s); });
        const suno = $('sunoLink');
        suno.href = AppConfig.SUNO_PROFILE_URL;
        suno.addEventListener('click', () => Tracking.suno('profile'));

        const rateCurrent = (n) => { const s = Player.current(); if (s) Ratings.set(s.key, n); };
        const nudgeVolume = (d) => {
            const v = Math.max(0, Math.min(1, Math.round((Settings.read('volume') + d) * 10) / 10));
            Settings.write('volume', v);
            toast(I18n.t('settings.volume') + ' ' + Math.round(v * 100) + '%');
        };
        ControlsConfig.bind({
            toggle: () => Player.toggle(),
            next: () => Player.next(),
            prev: () => Player.prev(),
            seekFwd: () => Player.seek(Player.time().t + 10),
            seekBack: () => Player.seek(Player.time().t - 10),
            volUp: () => nudgeVolume(0.1),
            volDown: () => nudgeVolume(-0.1),
            mute: () => Settings.write('muted', !Settings.read('muted')),
            shuffle: () => $('shuffleBtn').click(),
            lyrics: () => { if (!$('lyricsBtn').hidden) $('lyricsBtn').click(); },
            karaoke: () => { if (!$('karaokeBtn').hidden) $('karaokeBtn').click(); },
            repeat: cycleRepeat,
            rate0: () => rateCurrent(0), rate1: () => rateCurrent(1),
            rate2: () => rateCurrent(2), rate3: () => rateCurrent(3),
            mode1: () => setMode(1), mode2: () => setMode(2), mode3: () => setMode(3),
            mode4: () => setMode(ARTIST_MODE),
            search: () => { openLibrary(); $('search').focus(); },
            // In a blog post, Escape goes back to the list of posts.
            escape: () => { if (!closeOverlays() && !(view === 'blogs' && Blogs.back())) closeLibrary(); },
        });
        TouchControls.bind({
            next: () => Player.next(), prev: () => Player.prev(),
            openLibrary, closeLibrary,
        });
    }

    function cycleRepeat() {
        const order = ['all', 'one', 'off'];
        const next = order[(order.indexOf(Settings.read('repeat')) + 1) % order.length];
        Settings.write('repeat', next);
        toast(I18n.t('repeat.' + next));
    }

    // ── Install (PWA) ──────────────────────────────────────────────
    // iPhone / iPad: no browser there offers to install, so the button opens a
    // how-to for Share > Add to Home Screen instead (Ryan, 2026-12-16).
    function isIos() {
        return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
            (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);   // iPads say they're Macs
    }
    function initIosInstall() {
        let standalone = navigator.standalone === true;
        try { standalone = standalone || window.matchMedia('(display-mode: standalone)').matches; } catch (e) {}
        if (standalone) return;
        const btn = $('installBtn'), box = $('installOverlay');
        btn.hidden = false;
        // The Home Screen app has its own storage, so the audience tag must be
        // in the address it opens. audience.js puts it in the manifest; it's in
        // the page's address too while the how-to is up, in case iOS uses that.
        const tagUrl = (on) => {
            const tag = Audience.get();
            if (!tag) return;
            try {
                const p = new URLSearchParams(location.search);
                if (on) p.set('aud', tag); else p.delete('aud');
                const q = p.toString();
                history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + location.hash);
            } catch (e) {}
        };
        btn.addEventListener('click', () => openOverlay('installOverlay'));
        new MutationObserver(() => tagUrl(!box.hidden)).observe(box, { attributes: true, attributeFilter: ['hidden'] });
    }
    function initInstall() {
        if (isIos()) { initIosInstall(); return; }
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredInstall = e;
            $('installBtn').hidden = false;
        });
        $('installBtn').addEventListener('click', async () => {
            if (!deferredInstall) return;
            deferredInstall.prompt();
            try { await deferredInstall.userChoice; } catch (e) {}
            deferredInstall = null;
            $('installBtn').hidden = true;
        });
        window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; });
    }

    // ── Service worker + updates ───────────────────────────────────
    // A new version reloads by itself only while nothing is playing; mid-song
    // it waits for a tap on the toast, so an update never cuts a song off.
    function initServiceWorker() {
        if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
        let handled = false, registration = null;
        // The toast can wait for hours, and another version can come out
        // meanwhile: reloading then only got the one the toast was for (Ryan,
        // 2026-12-17). So a tap first fetches whatever is newest, if it comes
        // within NEWEST_WAIT_MS.
        const NEWEST_WAIT_MS = 4000;
        const newest = async () => {
            if (!registration) return;
            await registration.update();
            const sw = registration.installing || registration.waiting;
            if (!sw) return;
            await new Promise((done) => {
                const look = () => { if (sw.state === 'activated' || sw.state === 'redundant') done(); };
                sw.addEventListener('statechange', look);
                look();
            });
        };
        const onUpdate = (version) => {
            if (handled || version === PAGE_VERSION) return;
            handled = true;
            const reloadKey = PROJECT_SLUG + '_sw_reloaded';
            if (!Player.isPlaying() && !sessionStorage.getItem(reloadKey)) {
                sessionStorage.setItem(reloadKey, '1');
                setTimeout(() => location.reload(), 500);
                return;
            }
            toast(I18n.tDevice('update.ready'), 0);
            // Carry the song across the reload: same song, same second.
            $('toast').onclick = async () => {
                $('toast').onclick = null;
                await Promise.race([newest().catch(() => {}), new Promise((done) => setTimeout(done, NEWEST_WAIT_MS))]);
                try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(Player.snapshot())); } catch (e) {}
                location.reload();
            };
        };
        navigator.serviceWorker.addEventListener('message', (e) => {
            if (e.data && (e.data.type === 'SW_UPDATED' || e.data.type === 'SW_VERSION')) onUpdate(e.data.version);
        });
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').then((reg) => {
                registration = reg;
                if (reg.active) reg.active.postMessage({ type: 'GET_VERSION' });
                // Ask for a new sw.js every 30 s while the window is visible,
                // and at once on coming back to it. A changed one installs and
                // sends SW_UPDATED, and onUpdate above takes it from there.
                let last = Date.now();
                const check = () => {
                    if (document.hidden || handled) return;
                    last = Date.now();
                    reg.update().catch(() => {});   // offline: next round
                };
                setInterval(check, AppConfig.UPDATE_POLL_MS);
                document.addEventListener('visibilitychange', () => {
                    if (!document.hidden && Date.now() - last > AppConfig.UPDATE_POLL_MS) check();
                });
            }).catch(() => {});
        });
    }

    // ── Catalogue arrival ──────────────────────────────────────────
    // The song that was playing when the update toast was tapped (above).
    const RESUME_KEY = PROJECT_SLUG + '_resumeAfterUpdate';
    function resumeAfterUpdate() {
        let snap = null;
        try {
            snap = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
            sessionStorage.removeItem(RESUME_KEY);   // once only
        } catch (e) {}
        if (snap) Player.resume(snap);
    }

    function onCatalog() {
        catalogReady = true;
        catalogFailed = false;
        loadFullCovers();   // a new song may have brought its cover
        const before = Player.newQueueLength();
        Player.refreshNewQueue();
        resumeAfterUpdate();
        Player.cueStartup();
        renderLibrary();
        renderNowPlaying();
        renderTransport();
        // Lyrics may have been added or fixed: fetch the playing song's again.
        Lyrics.clear();
        renderLyrics(true);
        const waiting = Player.newQueueLength();
        if (waiting && waiting !== before) toast(I18n.t('status.newQueued', { n: waiting }), 4000);
    }

    function boot() {
        I18n.init();
        Tracking.init();
        Player.init();
        Settings.initPopup();
        Share.init();
        initOverlays();
        initRatingClicks();
        initEllipsisTips();
        initGameLinkClicks();
        initLibrary();
        initControls();
        initArtistSync();
        initLyrics();
        initCoverVideo();
        initBlogs();
        initInstall();
        initServiceWorker();

        Player.onSong(() => { renderNowPlaying(); renderTitle(); renderTransport(); queueRender(); renderLyrics(); });
        Player.onState((why) => { renderTitle(); renderTransport(); renderLyrics(); syncCoverVideo(); if (why === 'error') renderStatus('error'); });
        Player.onTime(onTime);
        Player.onTime((t) => followLyrics(t));
        Ratings.onChange(() => { Player.reconsider(); renderNowRating(); queueRender(); });
        Settings.onChange((name) => {
            if (['mode', 'soundtrack', 'excludedPlaylists', 'hideExplicit', 'sort'].includes(name)) { queueRender(); renderNowRating(); }
            if (name === 'shuffle' || name === 'repeat') renderTransport();
            if (name === 'showLyrics' || name === 'karaoke') renderLyrics();
            if (name === 'muted' || name === 'volume') renderMuted();
        });
        renderMuted();

        refreshText();
        // Re-fit the subtitle when the title font arrives and as the viewport
        // (and so both font sizes) changes.
        if (document.fonts) {
            document.fonts.ready.then(queueFitBrandSub);
            document.fonts.addEventListener && document.fonts.addEventListener('loadingdone', queueFitBrandSub);
        }
        window.addEventListener('resize', queueFitBrandSub);
        const hadCache = Catalog.readCache();
        if (hadCache) onCatalog();
        Catalog.refresh()
            .then((changed) => { if (changed || !hadCache) onCatalog(); })
            .catch(() => { if (!hadCache) { catalogFailed = true; renderNowPlaying(); renderStatus(); } });
        Ratings.flush();
        initCatalogPoll();
    }

    // ── Catalogue polling ──────────────────────────────────────────
    // A song added while the app is open reaches it within 30 s: the new-song
    // queue picks it up and it plays next (Ryan, 2026-12-07). Only while the
    // window is visible, plus at once on coming back to it; offline or a
    // cold API just skips a round.
    function initCatalogPoll() {
        let busy = false, last = Date.now();
        async function check() {
            if (busy || document.hidden || !catalogReady) return;
            busy = true;
            last = Date.now();
            try {
                if (await Catalog.changed() && await Catalog.refresh()) onCatalog();
            } catch (e) {
            } finally {
                busy = false;
            }
        }
        setInterval(check, AppConfig.CATALOG_POLL_MS);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && Date.now() - last > AppConfig.CATALOG_POLL_MS) check();
        });
    }

    return { boot, openOverlay, refreshText, toast };
})();

document.addEventListener('DOMContentLoaded', UI.boot);
