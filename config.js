/**
 * Digeratist: The Soundtracks — configuration.
 * Loaded first by index.html, and by sw.js via importScripts(), so it must
 * stay safe in a service-worker context: no DOM / window / document here.
 *
 * Universal rule 1: PROJECT_NAME is the display name, PROJECT_SLUG the
 * storage / cache namespace. Everything else references these two.
 */
const PROJECT_NAME = 'Digeratist: The Soundtracks';
const PROJECT_SLUG = 'digeratist';

const AppConfig = {
    // The umbrella API owns the songs DB, so it serves this app's catalogue
    // and stats too (official-intelligence-api/digeratist.py). There is no
    // digeratist back-end of its own.
    API: 'https://official-intelligence-api.onrender.com',
    // Shared static audio host (oi-music). Every song is in one flat folder.
    // Song covers on the image host: <key>.jpg are square crops (lists,
    // backdrop, media controls); full/<key>.jpg and full/<key>.mp4 are the
    // uncropped image and animated cover for the big cover, listed with
    // their shapes in full/index.json (2026-12-08, from
    // oi-images/build-full-covers.py).
    COVERS_BASE_URL: 'https://images.official-intelligence.art/covers/',
    MUSIC_BASE_URL: 'https://music.official-intelligence.art/Music/',
    // How often an open app checks for catalogue changes (a song added while
    // someone listens). It asks for a small fingerprint and fetches the full
    // catalogue only when that changes (Ryan, 2026-12-07).
    CATALOG_POLL_MS: 30000,
    // How often an open app asks for a new version (sw.js, a few KB). The
    // browser only checks by itself on a page load, so a window left open
    // would otherwise never hear of one (Ryan, 2026-12-07).
    UPDATE_POLL_MS: 30000,
    // Canonical public URL: share links point here, never at location.href.
    SHARE_URL: 'https://digeratist.official-intelligence.art/',
    SUNO_PROFILE_URL: 'https://suno.com/@digeratist',
    SUNO_SONG_URL: 'https://suno.com/song/',
    // The title's other half in the blog view (a name, like "The
    // Soundtracks", so not translated), and where a post lives on the
    // umbrella site (/blog/<slug>).
    BLOGS_SUBTITLE: 'The Blogs',
    BLOG_URL: 'https://official-intelligence.art/blog/',
};

// ── The games ───────────────────────────────────────────────────────
// Slug (as in the songs DB's SongMembership.game) → display name and URL.
// Drives the soundtrack selector and turns every mention of a game's name
// into a link to it. `match` finds the name in free text such as playlist
// names ("TANTЯO Gameplay", "CIRCUITOUSNESS End Credits by Claude").
// A game that appears in the catalogue but not here still gets a selector
// button, labelled with its slug, and no links.
const GAMES = {
    tantro: { name: 'TANTЯO', url: 'https://tantro.official-intelligence.art/', match: 'TANT[ЯR]O' },
    circuitousness: { name: 'Circuitousness', url: 'https://circuitousness.official-intelligence.art/', match: 'CIRCUITOUSNESS' },
};

// ── Playlists for invited listeners only ────────────────────────────
// Playlist name (lowercase) → the audience tags (?aud=, audience.js) that see
// it. For everyone else the playlist isn't there, nor are the songs that are
// in no other playlist (Ryan, 2026-12-12). A ?track=false browser, Digeratist's
// own, sees them all. Hidden, not secret: the API still
// lists them. Matched by name, so renaming it on the admin page shows it
// again until this is changed too.
const AUDIENCE_PLAYLISTS = { family: ['fam', 'minda', 'allie'] };

// ── Ratings & listening modes ───────────────────────────────────────
// Every song starts at DEFAULT_RATING. A listening mode of N plays songs
// rated N or more. 0 stars = never plays in any mode.
const DEFAULT_RATING = 2;
// Listening mode 4, "Digeratist's Favorites" (2026-12-08): plays the songs
// Digeratist himself rated 3 stars (the catalogue's `artistFav` flag),
// whatever the listener's own stars say — except their 0 stars, which still
// never play. He publishes his set with Ctrl+Shift+F from a ?track=false
// browser (digeratist.js syncArtistFavorites).
const ARTIST_MODE = 4;
// Until a listener picks a mode themselves (Ryan, 2026-12-12; was 2, Most).
const DEFAULT_MODE = ARTIST_MODE;

// ── Listen counting ─────────────────────────────────────────────────
// A play counts as a "listen" for the stats once this many seconds have
// actually played (or the whole song, if it is shorter).
const LISTEN_THRESHOLD_SECONDS = 30;

// ── Shuffle weighting ───────────────────────────────────────────────
// weight = newness × popularity
// newness    = FLOOR + (1 − FLOOR) × 0.5^(ageDays / HALF_LIFE)
//              A brand-new song weighs 1; one HALF_LIFE old ~0.6; very old
//              songs approach FLOOR, so they still turn up.
// popularity = POP_MIN + (POP_MAX − POP_MIN) × pop, where pop is the song's
//              0..1 popularity percentile from the API (listeners in the last
//              90 days and everyone's ratings). With no data every song is
//              0.5, i.e. a neutral ×1.
// Within a session no song repeats until every other song in rotation has
// played (a shuffle "bag", queue.js). A new session — a fresh page load —
// starts a new bag. Tune here; queue.js reads them.
const SHUFFLE_HALF_LIFE_DAYS = 120;
const SHUFFLE_WEIGHT_FLOOR = 0.2;
const SHUFFLE_POP_MIN = 0.5;
const SHUFFLE_POP_MAX = 1.5;

// "Previous" restarts the current song instead when it has played longer than this.
const PREV_RESTART_SECONDS = 3;
