/**
 * Wallpaper Engine Web API compatibility shim injected into <head>
 * inside the sandboxed Web wallpaper frame before wallpaper scripts execute.
 */
(function () {
  if (window.__WE_API_SHIM_ACTIVE__) return;
  window.__WE_API_SHIM_ACTIVE__ = true;

  var CFG = window.__WE_SHIM_BOOT__ || {};
  var isPaused = Boolean(CFG.initialPaused);
  var currentProps = Object.assign({}, CFG.initialProps || {});
  var generalProps = Object.assign(
    {
      fps: 60,
      language: (typeof navigator !== 'undefined' && navigator.language) || 'ru-RU'
    },
    CFG.generalProps || {}
  );

  // 1. Wallpaper Engine Media Integration constants
  window.wallpaperMediaIntegration = {
    PLAYBACK_STOPPED: 0,
    PLAYBACK_PLAYING: 1,
    PLAYBACK_PAUSED: 2
  };

  // 2. Listener registries + latest snapshots for late-registering wallpapers
  var audioListeners = [];
  var mediaPropListeners = [];
  var mediaThumbListeners = [];
  var mediaPlaybackListeners = [];
  var mediaTimelineListeners = [];
  var userPropListeners = [];

  var latestMediaProps = null;
  var latestMediaThumb = null;
  var latestMediaPlayback = null;
  var latestMediaTimeline = null;

  function safeCall(fn, arg, arg2) {
    try {
      fn(arg, arg2);
    } catch (err) {
      console.warn('[WE-Shim] Listener callback error:', err);
    }
  }

  window.wallpaperRegisterAudioListener = function (callback) {
    if (typeof callback === 'function' && audioListeners.indexOf(callback) === -1) {
      audioListeners.push(callback);
      try {
        window.parent.postMessage({ type: 'we:audio-registered' }, '*');
      } catch (_) {}
    }
  };

  window.wallpaperRegisterMediaPropertiesListener = function (callback) {
    if (typeof callback === 'function') {
      if (mediaPropListeners.indexOf(callback) === -1) mediaPropListeners.push(callback);
      if (latestMediaProps) setTimeout(function () { safeCall(callback, latestMediaProps); }, 0);
    }
  };

  window.wallpaperRegisterMediaThumbnailListener = function (callback) {
    if (typeof callback === 'function') {
      if (mediaThumbListeners.indexOf(callback) === -1) mediaThumbListeners.push(callback);
      if (latestMediaThumb) setTimeout(function () { safeCall(callback, latestMediaThumb); }, 0);
    }
  };

  window.wallpaperRegisterMediaPlaybackListener = function (callback) {
    if (typeof callback === 'function') {
      if (mediaPlaybackListeners.indexOf(callback) === -1) mediaPlaybackListeners.push(callback);
      if (latestMediaPlayback) setTimeout(function () { safeCall(callback, latestMediaPlayback); }, 0);
    }
  };

  window.wallpaperRegisterMediaTimelineListener = function (callback) {
    if (typeof callback === 'function') {
      if (mediaTimelineListeners.indexOf(callback) === -1) mediaTimelineListeners.push(callback);
      if (latestMediaTimeline) setTimeout(function () { safeCall(callback, latestMediaTimeline); }, 0);
    }
  };

  // Optional status/plugin/random-file/property stubs
  window.wallpaperRegisterMediaStatusListener = window.wallpaperRegisterMediaStatusListener || function () {};
  window.wallpaperRegisterPluginListener = window.wallpaperRegisterPluginListener || function () {};
  window.wallpaperRequestRandomFileForProperty = window.wallpaperRequestRandomFileForProperty || function (propName, cb) {
    if (typeof cb === 'function' && currentProps[propName]) {
      setTimeout(function () { safeCall(cb, propName, currentProps[propName]); }, 0);
    }
  };
  window.wallpaperRegisterUserPropertiesListener = function (cb) {
    if (typeof cb === 'function') {
      if (userPropListeners.indexOf(cb) === -1) userPropListeners.push(cb);
      scheduleDeliverListener();
    }
  };
  window.wallpaperPluginListener = window.wallpaperPluginListener || null;

  // 3. Property Listener bridge (waits for window.onload so canvas/DOM refs are ready, matching WE CEF)
  function toWePropsPayload(flatProps) {
    var out = {};
    var keys = Object.keys(flatProps || {});
    for (var i = 0; i < keys.length; i++) {
      out[keys[i]] = { value: flatProps[keys[i]] };
    }
    return out;
  }

  var listenerRef = window.wallpaperPropertyListener || null;
  var isPageReady = document.readyState === 'complete';
  var queuedListenerDelivery = false;
  var pendingInitialDelivery = true;

  function deliverToPropertyListener(listener) {
    pendingInitialDelivery = false;
    var payload = toWePropsPayload(currentProps);
    if (userPropListeners.length && Object.keys(payload).length) {
      for (var u = 0; u < userPropListeners.length; u++) {
        safeCall(userPropListeners[u], payload);
      }
    }
    if (!listener) {
      if (!isPaused) flushPausedRafs();
      return;
    }
    try {
      if (typeof listener.applyGeneralProperties === 'function') {
        listener.applyGeneralProperties(Object.assign({}, generalProps));
      }
      if (typeof listener.applyUserProperties === 'function' && Object.keys(currentProps).length) {
        listener.applyUserProperties(payload);
      }
      if (typeof listener.setPaused === 'function') {
        listener.setPaused(isPaused);
      }
    } catch (err) {
      console.warn('[WE-Shim] wallpaperPropertyListener error:', err);
    }
    if (!isPaused) {
      flushPausedRafs();
    }
  }

  function scheduleDeliverListener() {
    if (!listenerRef && !userPropListeners.length) {
      pendingInitialDelivery = false;
      return;
    }
    if (queuedListenerDelivery) return;
    queuedListenerDelivery = true;
    function flush() {
      queuedListenerDelivery = false;
      deliverToPropertyListener(listenerRef);
    }
    if (isPageReady || document.readyState === 'complete') {
      isPageReady = true;
      setTimeout(flush, 0);
    } else {
      window.addEventListener('load', function onWinLoad() {
        window.removeEventListener('load', onWinLoad);
        isPageReady = true;
        setTimeout(flush, 0);
      });
    }
  }

  // If page finishes loading and wallpaper never registered any property listener, release RAF gate cleanly
  if (!isPageReady) {
    window.addEventListener('load', function onReleaseRaf() {
      window.removeEventListener('load', onReleaseRaf);
      setTimeout(function () {
        if (!queuedListenerDelivery && pendingInitialDelivery) {
          pendingInitialDelivery = false;
          if (!isPaused) flushPausedRafs();
        }
      }, 0);
    });
  } else {
    setTimeout(function () {
      if (!queuedListenerDelivery && pendingInitialDelivery) {
        pendingInitialDelivery = false;
        if (!isPaused) flushPausedRafs();
      }
    }, 0);
  }

  Object.defineProperty(window, 'wallpaperPropertyListener', {
    configurable: true,
    enumerable: true,
    get: function () {
      return listenerRef;
    },
    set: function (val) {
      listenerRef = val;
      pendingInitialDelivery = Boolean(val);
      scheduleDeliverListener();
    }
  });

  if (listenerRef) {
    scheduleDeliverListener();
  }

  // 4. RAF pause gate when hidden/paused or awaiting initial applyUserProperties
  var pendingRafs = [];
  var rafSeq = 1;
  var activeRafMap = Object.create(null);
  var nativeRaf = window.requestAnimationFrame.bind(window);
  var nativeCancelRaf = window.cancelAnimationFrame.bind(window);

  window.requestAnimationFrame = function (cb) {
    var id = rafSeq++;
    if (isPaused || pendingInitialDelivery) {
      activeRafMap[id] = true;
      pendingRafs.push({ id: id, cb: cb });
      return id;
    }
    var realId = nativeRaf(function (ts) {
      delete activeRafMap[id];
      cb(ts);
    });
    activeRafMap[id] = realId;
    return id;
  };

  window.cancelAnimationFrame = function (id) {
    var realId = activeRafMap[id];
    delete activeRafMap[id];
    if (typeof realId === 'number') {
      nativeCancelRaf(realId);
    }
  };

  function flushPausedRafs() {
    var list = pendingRafs.splice(0, pendingRafs.length);
    for (var i = 0; i < list.length; i++) {
      (function (item) {
        if (!activeRafMap[item.id]) return;
        var realId = nativeRaf(function (ts) {
          delete activeRafMap[item.id];
          item.cb(ts);
        });
        activeRafMap[item.id] = realId;
      })(list[i]);
    }
  }

  // 5. Parent <-> Sandbox postMessage handler
  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'we:properties') {
      currentProps = Object.assign({}, currentProps, msg.properties || {});
      var deltaPayload = toWePropsPayload(msg.properties || {});
      if (userPropListeners.length) {
        for (var up = 0; up < userPropListeners.length; up++) {
          safeCall(userPropListeners[up], deltaPayload);
        }
      }
      if (listenerRef && typeof listenerRef.applyUserProperties === 'function') {
        try {
          listenerRef.applyUserProperties(deltaPayload);
        } catch (_) {}
      }
    } else if (msg.type === 'we:general-properties') {
      generalProps = Object.assign({}, generalProps, msg.properties || {});
      if (listenerRef && typeof listenerRef.applyGeneralProperties === 'function') {
        try {
          listenerRef.applyGeneralProperties(Object.assign({}, generalProps));
        } catch (_) {}
      }
    } else if (msg.type === 'we:pause') {
      var nextPaused = Boolean(msg.paused);
      if (nextPaused === isPaused) return;
      isPaused = nextPaused;
      if (listenerRef && typeof listenerRef.setPaused === 'function') {
        try {
          listenerRef.setPaused(isPaused);
        } catch (_) {}
      }
      if (!isPaused) {
        flushPausedRafs();
      }
    } else if (msg.type === 'we:audio') {
      if (isPaused || !audioListeners.length) return;
      var arr = msg.data;
      if (Array.isArray(arr) && arr.length === 128) {
        for (var i = 0; i < audioListeners.length; i++) {
          safeCall(audioListeners[i], arr);
        }
      }
    } else if (msg.type === 'we:media-properties') {
      latestMediaProps = msg.payload || null;
      if (latestMediaProps) {
        for (var p = 0; p < mediaPropListeners.length; p++) {
          safeCall(mediaPropListeners[p], latestMediaProps);
        }
      }
    } else if (msg.type === 'we:media-thumbnail') {
      latestMediaThumb = msg.payload || null;
      if (latestMediaThumb) {
        for (var t = 0; t < mediaThumbListeners.length; t++) {
          safeCall(mediaThumbListeners[t], latestMediaThumb);
        }
      }
    } else if (msg.type === 'we:media-playback') {
      latestMediaPlayback = msg.payload || null;
      if (latestMediaPlayback) {
        for (var b = 0; b < mediaPlaybackListeners.length; b++) {
          safeCall(mediaPlaybackListeners[b], latestMediaPlayback);
        }
      }
    } else if (msg.type === 'we:media-timeline') {
      latestMediaTimeline = msg.payload || null;
      if (latestMediaTimeline) {
        for (var l = 0; l < mediaTimelineListeners.length; l++) {
          safeCall(mediaTimelineListeners[l], latestMediaTimeline);
        }
      }
    }
  });
})();
