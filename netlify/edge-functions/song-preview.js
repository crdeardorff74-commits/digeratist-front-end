/**
 * Link previews for shared songs (Ryan, 2026-12-17).
 *
 * Sites that preview a link read the page's HTML without running the app, so
 * every ?song=<key> link showed the app's icon. This Netlify edge function
 * puts that song's cover and title in the page's head instead. Listeners'
 * own browsers get the page untouched and undelayed.
 *
 * Asks the API as an anonymous visitor, so private songs aren't in the
 * answer, and leaves out invited listeners' playlists like catalog.js does.
 * Anything unknown, hidden or failing: the page as it is.
 */
const API = 'https://official-intelligence-api.onrender.com/api/digeratist/catalog';   // config.js API
const SITE = 'https://digeratist.official-intelligence.art/';                          // config.js SHARE_URL
const INVITED_PLAYLISTS = ['family'];        // config.js AUDIENCE_PLAYLISTS
const API_WAIT_MS = 9000;                    // it may be waking up; previewers give up around 10 s
const COVER_SIZE = '600';                    // covers/<key>.jpg are 600 x 600

const PREVIEWER = /bot\b|facebookexternalhit|facebookcatalog|whatsapp|telegram|slack|discord|linkedin|pinterest|skype|embedly|iframely|preview|crawler|spider|vkshare|snapchat|google-inspectiontool/i;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Browsers say what they're loading (Sec-Fetch-Dest); link previewers don't,
 *  or name themselves. */
export function isPreviewer(headers) {
    return PREVIEWER.test(headers.get('user-agent') || '') || !headers.get('sec-fetch-dest');
}

/** The song, if anyone may see it. */
export function publicSong(catalog, key) {
    const song = (catalog.songs || []).find((s) => s.key === key);
    if (!song || !song.label) return null;
    const hidden = new Set((catalog.playlists || [])
        .filter((p) => INVITED_PLAYLISTS.includes(String(p.name || '').trim().toLowerCase())).map((p) => p.id));
    const ids = song.playlists || [];
    return ids.length && ids.every((id) => hidden.has(id)) ? null : song;
}

/** The page with this song's title, description and cover in its head. */
export function withSong(html, song, via) {
    const url = SITE + '?song=' + encodeURIComponent(song.key) + (via ? '&via=' + encodeURIComponent(via) : '');
    const title = `${song.label} — Digeratist`;
    const text = `Listen to "${song.label}" by Digeratist`;
    const meta = [
        ['property', 'og:type', 'website'],
        ['property', 'og:site_name', 'Digeratist: The Soundtracks'],
        ['property', 'og:url', url],
        ['property', 'og:title', title],
        ['property', 'og:description', text],
        ['name', 'description', text],
        ['name', 'twitter:card', 'summary'],
    ];
    if (song.cover) {
        meta.push(['property', 'og:image', song.cover], ['property', 'og:image:width', COVER_SIZE],
            ['property', 'og:image:height', COVER_SIZE], ['property', 'og:image:alt', song.label]);
    }
    const tags = meta.map(([a, n, v]) => `    <meta ${a}="${n}" content="${esc(v)}">\n`).join('');
    const end = html.indexOf('</head>');
    if (end < 0) return html;
    const head = html.slice(0, end)
        .replace(/[ \t]*<meta (?:property="og:|name="twitter:|name="description")[^>]*>\r?\n?/g, (m) =>
            (!song.cover && m.includes('og:image') ? m : ''))
        .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`);
    return head + tags + html.slice(end);
}

export default async (request, context) => {
    const params = new URL(request.url).searchParams;
    const key = params.get('song');
    if (request.method !== 'GET' || !key || !isPreviewer(request.headers)) return;
    let song = null;
    try {
        const res = await fetch(API, { signal: AbortSignal.timeout(API_WAIT_MS) });
        if (res.ok) song = publicSong(await res.json(), key);
    } catch (e) { /* the API is down or asleep: the page as it is */ }
    if (!song) return;
    const page = await context.next();
    if (!page.ok || !(page.headers.get('content-type') || '').includes('text/html')) return page;
    const headers = new Headers(page.headers);
    ['content-length', 'content-encoding', 'etag'].forEach((h) => headers.delete(h));
    headers.set('cache-control', 'no-store');
    return new Response(withSong(await page.text(), song, params.get('via')), { status: page.status, headers });
};

// A fault here must never keep anyone out of the app.
export const config = { path: '/', onError: 'bypass' };
