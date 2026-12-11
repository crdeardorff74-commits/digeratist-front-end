/**
 * The blogs (Ryan, 2026-12-11): Digeratist's posts from the umbrella site's
 * blog, read inside the app. Clicking the title toggles between the song
 * list and this panel (digeratist.js owns the toggle; this module only
 * fills #blogs). Posts come from the umbrella API's public blog routes
 * (official-intelligence-api/blog.py): /blog/posts for the list (no
 * content), /blog/posts/<slug> for one post, whose content is HTML written
 * on the site's admin Blog page.
 */
const Blogs = (() => {
    const $ = (id) => document.getElementById(id);
    const LIST_TTL_MS = 5 * 60 * 1000;   // re-fetch the list on opening after this
    let posts = null, listAt = 0, loading = false, failed = false;
    let openSlug = null, listScroll = 0;
    const postCache = new Map();
    let reqId = 0;

    function esc(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    // The API writes naive UTC times (datetime.utcnow().isoformat()).
    function fmtDate(iso) {
        if (!iso) return '';
        const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z');
        if (isNaN(t)) return '';
        try { return new Date(t).toLocaleDateString(I18n.getLanguage(), { year: 'numeric', month: 'long', day: 'numeric' }); }
        catch (e) { return new Date(t).toISOString().slice(0, 10); }
    }
    function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : ''; }

    // Ryan writes the posts, but they arrive as HTML from the network, so
    // scripts, event-handler attributes and javascript: links are dropped
    // before it goes in the page. Links open in a new tab, so the music
    // keeps playing here.
    function cleanHtml(html) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        doc.querySelectorAll('script, object, embed, base, meta, link, form').forEach((n) => n.remove());
        doc.body.querySelectorAll('*').forEach((el) => {
            for (const a of [...el.attributes]) {
                const name = a.name.toLowerCase();
                if (name.startsWith('on') || name === 'style' && /expression|url\s*\(\s*['"]?\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
                else if ((name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action') && /^\s*(javascript|vbscript|data:text)/i.test(a.value)) el.removeAttribute(a.name);
            }
            if (el.tagName === 'A') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener'); }
            if (el.tagName === 'IMG') { el.setAttribute('loading', 'lazy'); el.setAttribute('decoding', 'async'); }
        });
        return doc.body.innerHTML;
    }

    function setBody(html) { $('blogBody').innerHTML = html; }
    function message(key, retry) {
        setBody(`<div class="blog-msg"><p>${esc(I18n.t(key))}</p>` +
            (retry ? `<button class="pill small" data-blog-retry>${esc(I18n.t('blog.retry'))}</button>` : '') + '</div>');
    }

    function renderHead() {
        $('blogBack').hidden = !openSlug;
        $('blogsTitle').textContent = openSlug ? '' : I18n.t('blog.title');
    }

    function renderList() {
        openSlug = null;
        renderHead();
        if (!posts) { message(failed ? 'blog.failed' : 'blog.loading', failed); return; }
        if (!posts.length) { message('blog.empty'); return; }
        setBody('<ul class="blog-list">' + posts.map((p) => {
            const img = safeUrl(p.featured_image);
            return `<li><button class="blog-card" data-slug="${esc(p.slug)}">` +
                (img ? `<img class="blog-card-img" src="${esc(img)}" alt="" loading="lazy" decoding="async">` : '') +
                `<span class="blog-card-text"><span class="blog-card-title">${esc(p.title)}</span>` +
                `<span class="blog-date">${esc(fmtDate(p.published_at))}</span>` +
                (p.excerpt ? `<span class="blog-card-excerpt">${esc(p.excerpt)}</span>` : '') +
                '</span></button></li>';
        }).join('') + '</ul>');
        $('blogBody').scrollTop = listScroll;
    }

    async function loadList(force) {
        if (loading) return;
        if (posts && !force && Date.now() - listAt < LIST_TTL_MS) return;
        loading = true;
        failed = false;
        if (!posts && !openSlug) renderList();
        try {
            const res = await fetch(AppConfig.API + '/blog/posts?per_page=50');
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            posts = Array.isArray(data.posts) ? data.posts : [];
            listAt = Date.now();
        } catch (e) {
            if (!posts) failed = true;
        } finally {
            loading = false;
        }
        if (!openSlug) renderList();
    }

    function renderPost(post) {
        const img = safeUrl(post.featured_image);
        const siteUrl = AppConfig.BLOG_URL + encodeURIComponent(post.slug);
        setBody('<article class="blog-post">' +
            (img ? `<img class="blog-post-img" src="${esc(img)}" alt="">` : '') +
            `<h2 class="blog-post-title">${esc(post.title)}</h2>` +
            `<div class="blog-date">${esc(fmtDate(post.published_at))}</div>` +
            `<div class="blog-content">${cleanHtml(post.content)}</div>` +
            `<p class="blog-site"><a href="${esc(siteUrl)}" target="_blank" rel="noopener">${esc(I18n.t('blog.onSite'))}</a></p>` +
            '</article>');
        $('blogBody').scrollTop = 0;
    }

    async function openPost(slug) {
        if (!openSlug) listScroll = $('blogBody').scrollTop;
        openSlug = slug;
        renderHead();
        const id = ++reqId;
        if (postCache.has(slug)) { renderPost(postCache.get(slug)); return; }
        message('blog.loading');
        try {
            const res = await fetch(AppConfig.API + '/blog/posts/' + encodeURIComponent(slug));
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!data.post) throw new Error('no post');
            postCache.set(slug, data.post);
            if (id === reqId && openSlug === slug) renderPost(data.post);
        } catch (e) {
            if (id === reqId && openSlug === slug) message('blog.failed', true);
        }
    }

    /** Back from a post to the list. Returns false when already on the list. */
    function back() {
        if (!openSlug) return false;
        reqId++;
        renderList();
        const card = document.querySelector('#blogBody .blog-card');
        if (card && document.activeElement === document.body) card.focus({ preventScroll: true });
        return true;
    }

    /** Called each time the panel is shown. */
    function show() {
        if (openSlug) return;
        renderList();
        loadList(false);
    }

    /** Language changed: redraw what's on screen. */
    function refresh() {
        renderHead();
        if (openSlug) { if (postCache.has(openSlug)) renderPost(postCache.get(openSlug)); }
        else renderList();
    }

    function init() {
        $('blogBack').addEventListener('click', back);
        $('blogBody').addEventListener('click', (e) => {
            const card = e.target.closest('.blog-card');
            if (card) { openPost(card.dataset.slug); return; }
            if (e.target.closest('[data-blog-retry]')) {
                if (openSlug) { const s = openSlug; openSlug = null; openPost(s); }
                else loadList(true);
            }
        });
    }

    return { init, show, back, refresh, isReading: () => !!openSlug };
})();
