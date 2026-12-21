/**
 * LyricEditor — Digeratist's own word-timing editor (Ryan, 2026-12-13).
 *
 * Only in his ?track=false browser (the pencil on the cover shows nowhere
 * else), and only saved with his admin login: the API checks it on every
 * save. The login is the site's (official-intelligence.art); this app is
 * another origin, so it borrows it through a hidden iframe of the site's
 * admin/token-bridge.html, which posts it to this origin only.
 *
 * The editor takes the cover's place: every lyric line with a chip per word
 * showing when it starts. Tap a word, then nudge it (buttons, or the arrow
 * keys), or set it to the playing time (Now), and Replay from just before it.
 * With Shift held, a nudge carries the rest of the line with it, same
 * spacing (Ryan, 2026-12-17: a whole line was way early). Shift+arrow is also
 * the big step; Shift+click on a nudge button carries at that button's step.
 * Without Shift one word moves, pushing a neighbour along only once it meets
 * it (Ryan, 2026-12-21: "Thank" had "you" 0.12 s after it and couldn't move).
 * An edited line is marked h (by hand), so Lyrics shows its times as they are:
 * its repair of aligner mistakes used to snap a word more than 4 s after the
 * one before back to it.
 * Playing again after a pause starts at the selected word (Ryan, 2026-12-13:
 * fix one, pick one a few back, press play to watch them go by). Clicking a
 * word selects it (2026-12-14). Playing, the click also pauses. Paused, it
 * plays only when the word is EARLIER than the selected one (or, with none,
 * the one last sung): pick a word a few back and it plays from there; a
 * later one is just selected, to fix next.
 * The playing word lights up here, live, and the edits reach the lyrics over
 * the cover at once; Save stores them (as hand-saved, so an import never
 * overwrites them). Lines with no word times (or not timed at all) get a
 * chip per word too (Ryan, 2026-12-14: Dead Weight opens with untimed lines):
 * timing one word gives the rest of its line estimated times (dashed chips,
 * a short step apart) that follow it until each is timed itself.
 * The N key sets the selected word to now AND moves on to the next word
 * (Ryan, 2026-12-14), so pressing it in time with the song times a run of
 * words; the Now button stays put, for fixing one word. N is pressed on every
 * SYLLABLE (Ryan: easiest to keep time that way): the first press times the
 * word, and it moves on after as many presses as the word has syllables
 * (syllables(), an English rule of thumb; dots in the bar count them down,
 * and ↓ moves on early when it guessed too many).
 *
 * Edits go into the STORED lines (raw), not the tidied ones the app shows
 * (Lyrics.tidy drops [directions] and joins split quotes): each shown word
 * knows its stored line and word (src, from tidy). A line's shown times are
 * written back whole on its first edit, so what you see is what gets saved.
 */
const LyricEditor = (() => {
    const SITE = 'https://official-intelligence.art';
    const STEP_S = 0.05, BIG_STEP_S = 0.25;
    const REPLAY_LEAD_S = 2, BACK_S = 3;
    // Play after a pause starts this long before the selected word, so it's
    // seen lighting up.
    const RESUME_LEAD_S = 0.5;
    const TICK_MS = 50;
    // A word kept at least this far from its neighbours: closer, the app
    // spreads tied words out (Lyrics.wordTimes), which would move the next one.
    const MIN_GAP_S = 0.12;   // a little over its 0.1, which floating point can miss
    const HOLD_MS = 4000;          // a hand scroll pauses the following this long
    // Between estimated words: a usual sung word's length.
    const EST_STEP_S = 0.3;

    let open = false;
    let key = null, label = '';
    let raw = null, original = null, lines = null;
    let dirty = false, busy = false;
    let sel = null;                // { l: shown line index, k: word index, or -1 for the whole line }
    let token = null;
    let nowL = -1, nowK = -1, hold = 0, tick = 0;
    let wasPlaying = false, endedPause = false, ownSeek = false;
    // Stored words ("line:word") whose times are only estimates, this visit.
    let est = new Set();
    // N presses still to come on the selected word's later syllables.
    let sylLeft = 0, sylOf = '', sylAll = 0;
    const changeListeners = [];

    const $ = (id) => document.getElementById(id);
    const t = (k, v) => I18n.t(k, v);
    const clone = (x) => JSON.parse(JSON.stringify(x));
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const round = (v) => Math.round(v * 100) / 100;
    function fmt(sec) {
        if (sec == null || !isFinite(sec)) return '—';
        const m = Math.floor(sec / 60), s = sec - m * 60;
        return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
    }
    function changed() { for (const fn of changeListeners) fn(); }
    // A shown line's words, timed or not (Lyrics.words only gives timed ones).
    const split = (line) => (line && line.x ? line.x.split(/\s+/).filter(Boolean) : []);

    // ── The admin login ─────────────────────────────────────────────
    function borrowToken() {
        return new Promise((resolve) => {
            const frame = document.createElement('iframe');
            frame.hidden = true;
            frame.src = SITE + '/admin/token-bridge.html';
            const done = (v) => { clearTimeout(timer); window.removeEventListener('message', onMsg); frame.remove(); resolve(v); };
            const onMsg = (e) => {
                if (e.origin !== SITE || e.source !== frame.contentWindow || !e.data || !('oiAdminToken' in e.data)) return;
                done(typeof e.data.oiAdminToken === 'string' ? e.data.oiAdminToken : null);
            };
            const timer = setTimeout(() => done(null), 10000);
            window.addEventListener('message', onMsg);
            document.body.appendChild(frame);
        });
    }
    async function api(method, body) {
        const res = await fetch(AppConfig.API + '/api/admin/digeratist/lyrics/' + encodeURIComponent(key), {
            method,
            headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
            body: body ? JSON.stringify(body) : undefined,
        });
        if (res.status === 401 || res.status === 403) { token = null; throw new Error('login'); }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }

    // ── Open / close ────────────────────────────────────────────────
    /** The pencil shows only here: Digeratist's own browser, a song with lyrics. */
    function allowed(song) { return !!(song && song.lyrics) && typeof Tracking !== 'undefined' && !Tracking.enabled(); }

    async function start() {
        const song = Player.current();
        if (!allowed(song) || busy) return;
        busy = true;
        try {
            if (!token) token = await borrowToken();
            if (!token) { UI.toast(t('edit.login'), 6000); return; }
            await load(song);
        } finally {
            busy = false;
        }
    }

    async function load(song) {
        key = song.key; label = song.label;
        let data;
        try {
            data = await api('GET');
        } catch (e) {
            UI.toast(t(e.message === 'login' ? 'edit.login' : 'edit.loadFailed'), 6000);
            if (open) close(true);
            return false;
        }
        raw = (data.lyrics && data.lyrics.lines) || [];
        original = clone(raw);
        lines = Lyrics.tidy(clone(raw));
        dirty = false; sel = null; nowL = nowK = -1;
        est = new Set();
        open = true;
        document.body.classList.add('ly-editing');
        $('lyEdit').hidden = false;
        render();
        follow(true);
        loop();
        changed();   // the app pauses the hidden cover video
        return true;
    }

    function close(force) {
        if (!open) return;
        if (dirty && !force && !confirm(t('edit.discard'))) return;
        if (dirty) Lyrics.put(key, Lyrics.tidy(clone(original)));   // back to what's stored
        open = false; dirty = false; sel = null;
        clearTimeout(tick); tick = 0;
        document.body.classList.remove('ly-editing');
        $('lyEdit').hidden = true;
        $('lyEdit').innerHTML = '';
        changed();
    }

    async function save() {
        if (!dirty || busy) return false;
        busy = true;
        renderHead();
        try {
            const data = await api('PUT', { lines: raw });
            raw = data.lyrics.lines;
            original = clone(raw);
            lines = Lyrics.tidy(clone(raw));
            Lyrics.put(key, Lyrics.tidy(clone(raw)));
            dirty = false;
            UI.toast(t('edit.saved'));
            renderList();
            changed();
            return true;
        } catch (e) {
            UI.toast(t(e.message === 'login' ? 'edit.login' : 'edit.failed'), 6000);
            return false;
        } finally {
            busy = false;
            renderHead();
        }
    }

    /** The player moved to another song while editing. */
    async function songChanged() {
        if (!open) return;
        const song = Player.current();
        if (song && song.key === key) return;
        if (dirty) {
            if (confirm(t('edit.saveFirst', { title: label }))) await save();
            if (dirty) { Lyrics.put(key, Lyrics.tidy(clone(original))); dirty = false; }
        }
        if (allowed(song)) { if (!(await load(song))) return; }
        else close(true);
        changed();
    }

    // ── Rendering ───────────────────────────────────────────────────
    function render() {
        $('lyEdit').innerHTML = `
            <div class="le-head">
                <div class="le-title"><span>${esc(t('edit.title'))}</span> <b>${esc(label)}</b></div>
                <div class="le-acts">
                    <button class="pill" data-act="back">${esc(t('edit.back'))}</button>
                    <button class="pill le-save" data-act="save"></button>
                    <button class="pill" data-act="done">${esc(t('edit.done'))}</button>
                </div>
            </div>
            <div class="le-list" id="leList"></div>
            <div class="le-bar" id="leBar"></div>`;
        renderHead();
        renderList();
    }
    function renderHead() {
        const b = $('lyEdit').querySelector('.le-save');
        if (!b) return;
        b.textContent = dirty ? t('edit.save') + ' •' : t('edit.save');
        b.disabled = !dirty || busy;
        b.title = dirty ? t('edit.unsaved') : '';
    }
    /** Can its words be edited one by one (each knows its stored word)? */
    function byWord(line) {
        const ws = split(line);
        return !!(ws.length && line.src && line.src.length === ws.length);
    }
    /**
     * Shown times of a line's words, or null when it can't be edited word by
     * word. A line without word times has nulls (its first word: the line's
     * time, when it has one).
     */
    function wordTimes(line) {
        if (!byWord(line)) return null;
        if (Array.isArray(line.w)) return Lyrics.wordTimes(line);
        return split(line).map((_, j) => (j === 0 && line.t != null ? line.t : null));
    }
    const isEst = (line, k) => est.has(line.src[k].join(':'));
    function renderList() {
        const list = $('leList');
        if (!list) return;
        const top = list.scrollTop;
        list.innerHTML = lines.map((line, l) => {
            if (!line.x) return '<div class="le-gap"></div>';
            const w = wordTimes(line);
            const chip = (k, text, time, guess) =>
                `<button class="le-w${time == null || guess ? ' le-untimed' : ''}" data-l="${l}" data-k="${k}"><span class="le-x">${esc(text)}</span><span class="le-t">${guess ? '~' : ''}${fmt(time)}</span></button>`;
            const body = w
                ? split(line).map((x, k) => chip(k, Lyrics.face(x, true), w[k], w[k] != null && isEst(line, k))).join('')
                : chip(-1, Lyrics.face(line.x, true), line.t);
            return `<div class="le-line" data-l="${l}">${body}</div>`;
        }).join('');
        list.scrollTop = top;
        nowL = nowK = -1;
        mark(Player.time().t);
        renderSel();
    }
    function chipOf(s) { return s && $('leList').querySelector(`.le-w[data-l="${s.l}"][data-k="${s.k}"]`); }
    function selTime() {
        if (!sel) return null;
        const line = lines[sel.l];
        return sel.k >= 0 ? wordTimes(line)[sel.k] : line.t;
    }
    // The syllables N has had (●) and still expects (○) on this word.
    function dots() {
        if (!(sylLeft > 0 && sylOf === selId())) return '';
        const had = sylAll - sylLeft;
        return ` <span class="le-syl" aria-hidden="true">${'●'.repeat(had)}${'○'.repeat(sylLeft)}</span>`;
    }
    function renderSel() {
        const bar = $('leBar');
        if (!bar) return;
        $('leList').querySelectorAll('.le-w.le-sel').forEach((c) => c.classList.remove('le-sel'));
        const c = chipOf(sel);
        if (!c) { sel = null; bar.innerHTML = `<p class="le-hint">${esc(t('edit.pick'))}</p>`; return; }
        c.classList.add('le-sel');
        const btn = (act, text, title) => `<button class="pill" data-act="${act}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</button>`;
        bar.innerHTML = `
            <div class="le-cur"><span class="le-x">${esc(c.querySelector('.le-x').textContent)}</span> <span class="le-t">${fmt(selTime())}</span>${dots()}</div>
            <div class="le-acts">
                ${btn('n-big', '−' + BIG_STEP_S)}${btn('n-small', '−' + STEP_S)}${btn('p-small', '+' + STEP_S)}${btn('p-big', '+' + BIG_STEP_S)}
                ${btn('now', t('edit.now'), t('edit.nowTip'))}${btn('replay', t('edit.replay'))}
            </div>`;
    }

    // The word being sung lights up, as over the cover.
    function mark(time) {
        if (!open) return;
        const l = Lyrics.lineAt(lines, time);
        const w = l >= 0 && Array.isArray(lines[l].w) ? wordTimes(lines[l]) : null;
        const k = w ? Lyrics.wordAt(lines[l], time) : -1;
        if (l === nowL && k === nowK) return;
        const list = $('leList');
        list.querySelectorAll('.le-now').forEach((e) => e.classList.remove('le-now'));
        const lineChanged = l !== nowL;
        nowL = l; nowK = k;
        const row = l >= 0 && list.querySelector(`.le-line[data-l="${l}"]`);
        if (!row) return;
        row.classList.add('le-now');
        const c = row.querySelector(`.le-w[data-k="${w ? k : -1}"]`);
        if (c) c.classList.add('le-now');
        if (lineChanged) follow();
    }
    function follow(jump) {
        const list = $('leList');
        const row = list && nowL >= 0 && list.querySelector(`.le-line[data-l="${nowL}"]`);
        if (!row || (!jump && (Date.now() < hold || !Player.isPlaying()))) return;
        list.scrollTo({ top: Math.max(0, row.offsetTop - list.clientHeight * 0.35), behavior: jump ? 'auto' : 'smooth' });
    }
    function loop() {
        if (tick || !open) return;
        const step = () => {
            tick = 0;
            if (!open) return;
            mark(Player.time().t);
            if (Player.isPlaying()) tick = setTimeout(step, TICK_MS);
        };
        tick = setTimeout(step, TICK_MS);
    }

    // ── Editing ─────────────────────────────────────────────────────
    /**
     * Roughly how many syllables a sung word has: vowel groups, less a
     * silent final e / es / ed. An English rule of thumb ("graveyard" 2,
     * "machine" 2, "choices" 2, "lonely" 2, "wanted" 2, "the" 1); at least 1. Exported
     * for the tests.
     */
    function syllables(word) {
        let w = String(word).toLowerCase().replace(/[^a-zà-ÿ]/g, '');
        if (!w) return 1;
        if (w.length <= 3) return 1;
        const extra = (w.match(/[aeiouy]ing/g) || []).length;          // be-ing, go-ing
        w = w.replace(/([^aeiouy])e(ly|ful|ment|ness|less)$/, '$1$2')     // lone-ly
             .replace(/([^aeiouy])es$/, (m, c, i, all) =>                 // planets; but choi-ces, wish-es
                 /(?:[sxzcg]|ch|sh)es$/.test(all) ? m : c)
             .replace(/([^aeiouytd])ed$/, '$1')                           // played; but want-ed
             .replace(/([^aeiouyl])e$/, '$1')                              // machine; but lit-tle
             .replace(/^y/, '');                                           // yeah, you
        const n = (w.match(/[aeiouyà-ÿ]+/g) || []).length + extra;
        return Math.max(1, n);
    }
    const selId = () => (sel ? sel.l + ':' + sel.k : '');
    /** The N key: a syllable of the selected word, sung now. */
    function tap() {
        if (sylLeft > 0 && sylOf === selId()) {
            sylLeft--;
            if (sylLeft === 0) step(1); else renderSel();
            return;
        }
        setTime(Player.time().t, true);
        const c = chipOf(sel);
        sylAll = sel.k >= 0 && c ? syllables(c.querySelector('.le-x').textContent) : 1;
        sylLeft = sylAll - 1;
        sylOf = selId();
        if (sylLeft === 0) step(1); else renderSel();
    }
    /**
     * Puts time v (seconds) on shown line `line`'s word k (or the whole line,
     * k -1) in the stored lines `raw`. Pure apart from raw and est (a Set of
     * "storedLine:word" whose times are estimates); tested in digeratist/tests.
     * The word always lands on v (or as near the song's start as the words
     * before it allow). A timed word it meets is pushed along, MIN_GAP_S clear;
     * estimated words between it and the next timed one either side are
     * spread out again around it.
     * now: v is where the word was just heard (N, the Now button), so it wins
     * (Ryan, 2026-12-16: Fallin' Apart's words were parked too early and held
     * every tap back). Words on the line it meets become estimates around it.
     * carry: the line's later words move by as much as this one (a nudge).
     */
    function writeBack(raw, line, k, v, est, now, carry) {
        est = est || new Set();
        const ws = split(line);
        if (!(k >= 0 && ws.length && line.src && line.src.length === ws.length)) {
            const r = raw[line.srcLine];
            r.t = round(Math.max(0, v));
            r.h = 1;
            delete r.w;   // no word times to keep in step
            return;
        }
        const id = (j) => line.src[j].join(':');
        let w;
        if (Array.isArray(line.w)) w = Lyrics.wordTimes(line).slice();
        else {
            // No word times yet: all but a line time on the first are estimates.
            w = ws.map((_, j) => (j === 0 && line.t != null ? line.t : null));
            ws.forEach((_, j) => { if (w[j] == null) est.add(id(j)); });
        }
        // Room before it for the timed words it would push below zero.
        const pushes = !now && w.some((x, j) => j < k && x != null && !est.has(id(j)));
        v = round(Math.max(v, pushes ? k * MIN_GAP_S : 0));
        if (carry && w[k] != null) {
            const d = v - w[k];
            for (let j = k + 1; j < w.length; j++) if (w[j] != null) w[j] = round(w[j] + d);
        }
        ws.forEach((_, j) => {
            if (w[j] == null || j === k) return;
            const edge = v + (j - k) * MIN_GAP_S;      // as near as word j may be
            if (j > k ? w[j] >= edge : w[j] <= edge) return;
            if (now) est.add(id(j)); else w[j] = round(edge);
        });
        const fixed = (j) => w[j] != null && !est.has(id(j));
        let a = k - 1; while (a >= 0 && !fixed(a)) a--;
        let b = k + 1; while (b < w.length && !fixed(b)) b++;
        w[k] = v;
        est.delete(id(k));
        // Estimated words before it: evenly from the timed word before, or
        // a step apart (closer, near the song's start).
        if (k - a > 1) {
            const n = k - a;
            const step = a >= 0 ? (w[k] - w[a]) / n : Math.min(EST_STEP_S, w[k] / k);
            for (let j = a + 1; j < k; j++) w[j] = round(w[k] - (k - j) * step);
        }
        if (b - k > 1) {
            const n = b - k;
            const step = b < w.length ? (w[b] - w[k]) / n : EST_STEP_S;
            for (let j = k + 1; j < b; j++) w[j] = round(w[k] + (j - k) * step);
        }
        // The whole line as shown goes back into the stored lines.
        const kept = new Map();
        line.src.forEach(([rl, rw], j) => {
            const r = raw[rl];
            const count = r.x.split(/\s+/).filter(Boolean).length;
            if (!Array.isArray(r.w) || r.w.length !== count) r.w = new Array(count).fill(null);
            r.w[rw] = w[j];
            if (!kept.has(rl)) kept.set(rl, new Set());
            kept.get(rl).add(rw);
        });
        for (const [rl, set] of kept) {
            const r = raw[rl];
            // Words tidy hides ([directions], a split quote) follow the
            // word before them, or the first shown one.
            const first = r.w.find((_, i) => set.has(i));
            for (let j = 0; j < r.w.length; j++) {
                if (!set.has(j)) r.w[j] = j > 0 ? r.w[j - 1] : first;
            }
            r.t = r.w[0];
            r.h = 1;
        }
    }

    function setTime(v, now, carry) {
        if (!sel || !isFinite(v)) return;
        writeBack(raw, lines[sel.l], sel.k, v, est, now, carry);
        lines = Lyrics.tidy(clone(raw));
        dirty = true;
        Lyrics.put(key, Lyrics.tidy(clone(raw)));
        renderHead();
        renderList();
        changed();
    }
    function nudge(d, carry) { const v = selTime(); setTime((v == null ? Player.time().t : v) + d, false, !!carry && v != null); }
    function replay() {
        const v = selTime();
        Player.seek(Math.max(0, (v == null ? Player.time().t : v) - REPLAY_LEAD_S));
        if (!Player.isPlaying()) { ownSeek = true; Player.play(); }
    }
    function select(s) { sel = s; sylLeft = 0; renderSel(); const c = chipOf(sel); if (c) c.focus({ preventScroll: false }); }
    function step(dir) {
        const all = [...$('leList').querySelectorAll('.le-w')];
        const i = all.indexOf(chipOf(sel));
        const c = all[Math.min(all.length - 1, Math.max(0, i + dir))];
        if (c) select({ l: Number(c.dataset.l), k: Number(c.dataset.k) });
    }

    function init() {
        const panel = $('lyEdit');
        panel.addEventListener('click', (e) => {
            const c = e.target.closest('.le-w');
            if (c) {
                const all = [...$('leList').querySelectorAll('.le-w')];
                const ref = chipOf(sel) || $('leList').querySelector('.le-w.le-now');
                const earlier = !!ref && all.indexOf(c) < all.indexOf(ref);
                const playing = Player.isPlaying();
                select({ l: Number(c.dataset.l), k: Number(c.dataset.k) });
                if (playing) Player.pause();
                else if (earlier) Player.play();
                return;
            }
            const b = e.target.closest('button[data-act]');
            if (!b) return;
            const act = b.dataset.act;
            if (act === 'done') close();
            else if (act === 'save') save();
            else if (act === 'back') Player.seek(Math.max(0, Player.time().t - BACK_S));
            else if (act === 'now') setTime(Player.time().t, true);
            else if (act === 'replay') replay();
            else if (act === 'n-big') nudge(-BIG_STEP_S, e.shiftKey);
            else if (act === 'n-small') nudge(-STEP_S, e.shiftKey);
            else if (act === 'p-small') nudge(STEP_S, e.shiftKey);
            else if (act === 'p-big') nudge(BIG_STEP_S, e.shiftKey);
        });
        const holdOn = () => { hold = Date.now() + HOLD_MS; };
        panel.addEventListener('wheel', holdOn, { passive: true });
        panel.addEventListener('touchmove', holdOn, { passive: true });
        // Ahead of the app's own keys: Space still plays and pauses (not
        // "click the focused chip"), arrows nudge and move between words.
        document.addEventListener('keydown', (e) => {
            if (!open || e.ctrlKey || e.metaKey || e.altKey) return;
            const tg = e.target;
            if (tg && (tg.tagName === 'INPUT' && tg.type !== 'range' || tg.tagName === 'TEXTAREA' || tg.isContentEditable)) return;
            let fn = null;
            if (e.key === ' ' && tg && tg.closest && tg.closest('#lyEdit')) fn = () => Player.toggle();
            else if (sel && e.key === 'ArrowLeft') fn = () => nudge(e.shiftKey ? -BIG_STEP_S : -STEP_S, e.shiftKey);
            else if (sel && e.key === 'ArrowRight') fn = () => nudge(e.shiftKey ? BIG_STEP_S : STEP_S, e.shiftKey);
            else if (sel && e.key === 'ArrowUp') fn = () => step(-1);
            else if (sel && e.key === 'ArrowDown') fn = () => step(1);
            else if (sel && (e.key === 'n' || e.key === 'N')) fn = tap;
            else if (sel && e.key === 'Enter' && !(tg && tg.closest && tg.closest('.le-bar, .le-head'))) fn = replay;
            else if (sel && e.key === 'Escape') fn = () => select(null);
            if (!fn) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            fn();
        }, true);
        Player.onState(() => {
            const playing = Player.isPlaying();
            if (open && !playing && wasPlaying) {
                // The song ending pauses it too: that restart isn't a resume.
                const { t: at, d } = Player.time();
                endedPause = isFinite(d) && at >= d - 0.5;
            }
            if (open && playing && !wasPlaying && !ownSeek && !endedPause && sel) {
                const v = selTime();
                if (v != null) Player.seek(Math.max(0, v - RESUME_LEAD_S));
            }
            if (playing) { ownSeek = false; endedPause = false; }
            wasPlaying = playing;
            if (open) { mark(Player.time().t); loop(); }
        });
        Player.onTime((time) => mark(time));
        window.addEventListener('beforeunload', (e) => { if (open && dirty) { e.preventDefault(); e.returnValue = ''; } });
    }

    return {
        init, start, close, songChanged, allowed, writeBack, syllables,
        isOpen: () => open,
        onChange: (fn) => changeListeners.push(fn),
    };
})();
