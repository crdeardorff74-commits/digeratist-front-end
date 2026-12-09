/**
 * Keyboard controls (rule b: keyboard is first-class).
 *
 * The map is data so it can be changed in one place; the settings popup's
 * shortcut hint (i18n key settings.keys) describes these defaults — keep
 * the two in step. Keys match KeyboardEvent.key, or `code:` + .code where
 * the character varies by layout or Shift.
 *
 * Gamepad: deliberately not supported (rule b allows skipping it). A music
 * player has no use for one, and phones, headsets and lock screens are
 * already covered by the Media Session controls in player.js.
 */
const ControlsConfig = (() => {
    const ACTIONS = {
        ' ':           'toggle',
        'k':           'toggle',
        'MediaPlayPause': 'toggle',
        'ArrowRight':  'next',
        'l':           'next',
        'MediaTrackNext': 'next',
        'ArrowLeft':   'prev',
        'j':           'prev',
        'MediaTrackPrevious': 'prev',
        'shift+ArrowRight': 'seekFwd',
        'shift+ArrowLeft':  'seekBack',
        'ArrowUp':     'volUp',
        'ArrowDown':   'volDown',
        'm':           'mute',
        's':           'shuffle',
        'r':           'repeat',
        'y':           'lyrics',
        'o':           'karaoke',
        'code:Digit0': 'rate0',
        'code:Digit1': 'rate1',
        'code:Digit2': 'rate2',
        'code:Digit3': 'rate3',
        'shift+code:Digit1': 'mode1',
        'shift+code:Digit2': 'mode2',
        'shift+code:Digit3': 'mode3',
        'shift+code:Digit4': 'mode4',
        '/':           'search',
        'Escape':      'escape',
    };

    function actionFor(e) {
        const shift = e.shiftKey ? 'shift+' : '';
        const key = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
        return ACTIONS[shift + 'code:' + e.code] || ACTIONS[shift + key] || null;
    }

    /** handlers: { toggle: fn, next: fn, ... } */
    function bind(handlers) {
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const t = e.target;
            const typing = t && (t.tagName === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
            const action = actionFor(e);
            if (!action) return;
            if (typing && action !== 'escape') return;
            // Let Space / arrows keep their native job on a focused button or slider.
            if (t && (t.tagName === 'BUTTON' || t.type === 'range') && (e.key === ' ' || e.key.startsWith('Arrow'))) return;
            const fn = handlers[action];
            if (!fn) return;
            e.preventDefault();
            fn();
        });
    }

    return { bind, ACTIONS };
})();
