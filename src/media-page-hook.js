/**
 * Page-world (MAIN) lightweight hook for navigator.mediaSession.
 * Captures metadata, playbackState, position state, and registered action handlers
 * so the isolated content script can read exact track info and send play/pause/seek/skip.
 */
(function () {
  if (window.__WE_MEDIA_PAGE_HOOK__) return;
  window.__WE_MEDIA_PAGE_HOOK__ = true;

  var actionHandlers = Object.create(null);
  var lastPositionState = null;

  function pickArtwork(artwork) {
    if (!Array.isArray(artwork) || artwork.length === 0) return '';
    var best = artwork[0];
    var bestArea = 0;
    for (var i = 0; i < artwork.length; i++) {
      var item = artwork[i];
      if (!item || !item.src) continue;
      var sizes = String(item.sizes || '');
      var m = sizes.match(/(\d+)\s*x\s*(\d+)/i);
      var area = m ? Number(m[1]) * Number(m[2]) : 1;
      if (area >= bestArea) {
        bestArea = area;
        best = item;
      }
    }
    return best && best.src ? String(best.src) : '';
  }

  function emitSnapshot() {
    try {
      var ms = navigator.mediaSession;
      if (!ms) return;
      var md = ms.metadata;
      var payload = {
        playbackState: ms.playbackState || 'none',
        metadata: md
          ? {
              title: md.title || '',
              artist: md.artist || '',
              album: md.album || '',
              artworkUrl: pickArtwork(md.artwork)
            }
          : null,
        positionState: lastPositionState
      };
      window.postMessage({ type: '__we_page_media_state__', payload: payload }, '*');
    } catch (_) {}
  }

  function wrapMediaSession() {
    var ms = navigator.mediaSession;
    if (!ms || ms.__weWrapped) return;
    ms.__weWrapped = true;

    try {
      var origSetPositionState = typeof ms.setPositionState === 'function' ? ms.setPositionState.bind(ms) : null;
      if (origSetPositionState) {
        ms.setPositionState = function (state) {
          if (state && typeof state === 'object') {
            var curTitle = ms.metadata && ms.metadata.title ? String(ms.metadata.title) : '';
            lastPositionState = {
              title: curTitle,
              duration: Number(state.duration) || 0,
              playbackRate: Number(state.playbackRate) || 1,
              position: Number(state.position) || 0,
              updatedAt: Date.now()
            };
          } else {
            lastPositionState = null;
          }
          emitSnapshot();
          return origSetPositionState(state);
        };
      }
    } catch (_) {}

    try {
      var origSetActionHandler = typeof ms.setActionHandler === 'function' ? ms.setActionHandler.bind(ms) : null;
      if (origSetActionHandler) {
        ms.setActionHandler = function (action, handler) {
          if (action) {
            if (typeof handler === 'function') {
              actionHandlers[action] = handler;
            } else {
              delete actionHandlers[action];
            }
          }
          return origSetActionHandler(action, handler);
        };
      }
    } catch (_) {}

    try {
      var proto = Object.getPrototypeOf(ms);
      var mdDesc = proto && Object.getOwnPropertyDescriptor(proto, 'metadata');
      if (mdDesc && mdDesc.set && mdDesc.configurable) {
        Object.defineProperty(ms, 'metadata', {
          configurable: true,
          enumerable: true,
          get: function () {
            return mdDesc.get.call(ms);
          },
          set: function (val) {
            mdDesc.set.call(ms, val);
            setTimeout(emitSnapshot, 0);
          }
        });
      }
      var psDesc = proto && Object.getOwnPropertyDescriptor(proto, 'playbackState');
      if (psDesc && psDesc.set && psDesc.configurable) {
        Object.defineProperty(ms, 'playbackState', {
          configurable: true,
          enumerable: true,
          get: function () {
            return psDesc.get.call(ms);
          },
          set: function (val) {
            psDesc.set.call(ms, val);
            setTimeout(emitSnapshot, 0);
          }
        });
      }
    } catch (_) {}
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.type === '__we_page_media_ping__') {
      wrapMediaSession();
      emitSnapshot();
      return;
    }
    if (ev.data.type === '__we_page_media_action__') {
      var action = ev.data.action;
      var details = ev.data.details || {};
      var handled = false;
      try {
        if (typeof actionHandlers[action] === 'function') {
          actionHandlers[action](Object.assign({ action: action }, details));
          handled = true;
        }
      } catch (_) {}

      if (action === 'seekto' && Number.isFinite(details.seekTime)) {
        var t = Math.max(0, Number(details.seekTime));
        try {
          var ytPlayer = document.getElementById('movie_player');
          if (ytPlayer && typeof ytPlayer.seekTo === 'function') {
            ytPlayer.seekTo(t, true);
            handled = true;
          }
        } catch (_) {}

        try {
          var rangeSels = [
            '[data-testid="playback-progressbar"] input[type="range"]',
            '[class*="PlayerBar"] input[type="range"]',
            '[class*="Slider"] input[type="range"]'
          ];
          var nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          for (var i = 0; i < rangeSels.length; i++) {
            var inp = document.querySelector(rangeSels[i]);
            if (!inp || !nativeSetter) continue;
            var rMax = Number(inp.getAttribute('aria-valuemax') || inp.max) || 0;
            if (rMax > 0) {
              var nextVal = rMax > 1000 && details.duration > 0 && details.duration < 1000 ? Math.round(t * 1000) : t;
              nativeSetter.call(inp, String(Math.min(rMax, Math.max(0, nextVal))));
              inp.dispatchEvent(new Event('input', { bubbles: true }));
              inp.dispatchEvent(new Event('change', { bubbles: true }));
              handled = true;
              break;
            }
          }
        } catch (_) {}
      }

      window.postMessage(
        { type: '__we_page_media_action_result__', reqId: ev.data.reqId, handled: handled },
        '*'
      );
      setTimeout(emitSnapshot, 120);
    }
  });

  wrapMediaSession();
  setTimeout(emitSnapshot, 300);
})();
