/**
 * Share — the share popup's per-platform buttons, same pattern as the games.
 *
 * Every link carries ?via=<platform> so arrivals through it can be counted
 * (tracking.js reads and strips it). The platform list must stay in step
 * with SHARE_PLATFORMS in official-intelligence-api/digeratist.py, which
 * drops anything else.
 */
const Share = (() => {
    const SHARE_PLATFORMS = ['twitter', 'facebook', 'reddit', 'whatsapp', 'telegram', 'copylink', 'native'];

    function url(platform) { return AppConfig.SHARE_URL + '?via=' + encodeURIComponent(platform); }
    function text() { return I18n.t('share.text'); }

    const BUILDERS = {
        twitter:  (u, t) => 'https://x.com/intent/tweet?text=' + encodeURIComponent(t) + '&url=' + encodeURIComponent(u),
        facebook: (u) => 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(u),
        reddit:   (u, t) => 'https://www.reddit.com/submit?url=' + encodeURIComponent(u) + '&title=' + encodeURIComponent(t),
        whatsapp: (u, t) => 'https://wa.me/?text=' + encodeURIComponent(t + ' ' + u),
        telegram: (u, t) => 'https://t.me/share/url?url=' + encodeURIComponent(u) + '&text=' + encodeURIComponent(t),
    };

    function copy(textToCopy) {
        try {
            const ta = document.createElement('textarea');
            ta.value = textToCopy;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;top:-100vh;opacity:0;';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand && document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) return true;
        } catch (e) {}
        if (navigator.clipboard) { navigator.clipboard.writeText(textToCopy).catch(() => {}); return true; }
        return false;
    }

    function handle(platform, btn) {
        if (!SHARE_PLATFORMS.includes(platform)) return;
        Tracking.share(platform);
        const u = url(platform);
        if (platform === 'native') {
            navigator.share({ title: PROJECT_NAME, text: text(), url: u }).catch(() => {});
            return;
        }
        if (platform === 'copylink') {
            if (copy(u)) {
                const label = btn.querySelector('span');
                const prev = label.textContent;
                label.textContent = I18n.t('share.copied');
                setTimeout(() => { label.textContent = prev; }, 1500);
            }
            return;
        }
        window.open(BUILDERS[platform](u, text()), '_blank', 'noopener');
    }

    function init() {
        document.querySelectorAll('[data-share-platform]').forEach((btn) => {
            btn.addEventListener('click', () => handle(btn.dataset.sharePlatform, btn));
        });
        // The phone's own share sheet, where there is one.
        if (navigator.share) document.querySelector('.share-native').hidden = false;
    }

    return { init, open: () => UI.openOverlay('shareOverlay') };
})();
