/**
 * Isolated content script injected on user-approved media tabs.
 * Reads playback metadata from navigator.mediaSession (via page hook + direct fallback),
 * site-specific DOM selectors, and HTML5 <audio>/<video> elements, and sends snapshots to background.js.
 */
(function () {
  var browser = globalThis.browser || globalThis.chrome;
  if (window.__WE_MEDIA_COLLECTOR_ACTIVE__) return;
  window.__WE_MEDIA_COLLECTOR_ACTIVE__ = true;

  var pageHookState = {
    playbackState: 'none',
    metadata: null,
    positionState: null
  };
  var pendingActions = new Map();
  var actionSeq = 1;
  var lastSentJson = '';
  var lastMediaEl = null;

  function parseTimeStr(str) {
    var s = String(str || '').trim();
    if (!s) return 0;
    var negative = /^[-−–]/.test(s);
    s = s.replace(/^[-−–]\s*/, '').trim();
    var parts = s.split(':').map(Number);
    if (!parts.length || parts.some(function (n) { return !Number.isFinite(n); })) return 0;
    var sec = 0;
    for (var i = 0; i < parts.length; i++) {
      sec = sec * 60 + parts[i];
    }
    return negative ? -sec : sec;
  }

  function cleanBgUrl(bg) {
    var m = String(bg || '').match(/url\(["']?(.*?)["']?\)/i);
    return m ? m[1] : '';
  }

  function pickArtwork(artwork) {
    if (!Array.isArray(artwork) || artwork.length === 0) return '';
    var best = artwork[0];
    var bestArea = 0;
    for (var i = 0; i < artwork.length; i++) {
      var item = artwork[i];
      if (!item || !item.src) continue;
      var m = String(item.sizes || '').match(/(\d+)\s*x\s*(\d+)/i);
      var area = m ? Number(m[1]) * Number(m[2]) : 1;
      if (area >= bestArea) {
        bestArea = area;
        best = item;
      }
    }
    return best && best.src ? String(best.src) : '';
  }

  function readDirectMediaSession() {
    try {
      var ms = navigator.mediaSession || window.wrappedJSObject?.navigator?.mediaSession;
      if (!ms) return null;
      var md = ms.metadata;
      return {
        playbackState: ms.playbackState || 'none',
        metadata: md
          ? {
              title: md.title || '',
              artist: md.artist || '',
              album: md.album || '',
              artworkUrl: pickArtwork(md.artwork)
            }
          : null
      };
    } catch (_) {
      return null;
    }
  }

  function findActiveMediaElement() {
    var host = location.hostname.toLowerCase();
    if (host.endsWith('youtube.com')) {
      var mainYt = document.querySelector('#movie_player video.html5-main-video, ytd-player video.html5-main-video');
      if (mainYt) {
        lastMediaEl = mainYt;
        return mainYt;
      }
    }

    var list = Array.from(document.querySelectorAll('video, audio'));
    if (!list.length) return null;

    var unmutedPlaying = list.find(function (el) {
      return !el.paused && !el.ended && !el.muted && el.readyState > 0;
    });
    if (unmutedPlaying) {
      lastMediaEl = unmutedPlaying;
      return unmutedPlaying;
    }

    var playing = list.find(function (el) {
      return !el.paused && !el.ended && el.readyState > 0;
    });
    if (playing) {
      lastMediaEl = playing;
      return playing;
    }

    var longest = list
      .filter(function (el) { return Number.isFinite(el.duration) && el.duration > 2; })
      .sort(function (a, b) { return b.duration - a.duration; })[0];
    if (longest) {
      lastMediaEl = longest;
      return longest;
    }

    if (lastMediaEl && document.contains(lastMediaEl)) return lastMediaEl;
    return list[0];
  }

  function textOf(selector) {
    try {
      var el = document.querySelector(selector);
      return el && el.textContent ? el.textContent.trim() : '';
    } catch (_) {
      return '';
    }
  }

  function attrOf(selector, attr) {
    try {
      var el = document.querySelector(selector);
      return el ? el.getAttribute(attr) || '' : '';
    } catch (_) {
      return '';
    }
  }

  function collectDomFallback() {
    var host = location.hostname.toLowerCase();
    var info = {
      site: 'generic',
      title: '',
      artist: '',
      albumTitle: '',
      artworkUrl: '',
      state: -1, // -1 unknown
      position: 0,
      duration: 0
    };

    if (host === 'music.youtube.com') {
      info.site = 'ytmusic';
      info.title = textOf('ytmusic-player-bar .title');
      var byline = textOf('ytmusic-player-bar .byline');
      if (byline) {
        var parts = byline.split('•').map(function (s) { return s.trim(); }).filter(Boolean);
        info.artist = parts[0] || '';
        if (parts.length >= 2 && !/^\d{4}$/.test(parts[1])) {
          info.albumTitle = parts[1];
        }
      }
      info.artworkUrl = attrOf('ytmusic-player-bar .thumbnail-image-wrapper img', 'src') ||
        attrOf('ytmusic-player-bar img.image', 'src');
      var ytmTime = textOf('ytmusic-player-bar .time-info');
      if (ytmTime && ytmTime.indexOf('/') !== -1) {
        var tp = ytmTime.split('/');
        var cur = parseTimeStr(tp[0]);
        var tot = parseTimeStr(tp[1]);
        if (tot > 0) {
          info.position = Math.max(0, Math.min(tot, cur));
          info.duration = tot;
        }
      }
    } else if (host.endsWith('youtube.com')) {
      info.site = 'youtube';
      info.title = textOf('h1.ytd-watch-metadata yt-formatted-string') ||
        textOf('.ytp-title-link') ||
        document.title.replace(/\s*-\s*YouTube$/i, '').trim();
      info.artist = textOf('#owner ytd-channel-name #text a') ||
        textOf('#upload-info ytd-channel-name #text a') ||
        'YouTube';
      var ytCur = textOf('.ytp-time-current');
      var ytDur = textOf('.ytp-time-duration');
      if (ytDur) {
        var dSec = parseTimeStr(ytDur);
        if (dSec > 0) {
          info.duration = dSec;
          info.position = Math.max(0, Math.min(dSec, parseTimeStr(ytCur)));
        }
      }
    } else if (host === 'open.spotify.com') {
      info.site = 'spotify';
      info.title = textOf('[data-testid="context-item-info-title"] a') ||
        textOf('[data-testid="context-item-info-title"]');
      info.artist = textOf('[data-testid="context-item-info-subtitles"]') ||
        textOf('[data-testid="context-item-info-artist"]');
      info.artworkUrl = attrOf('[data-testid="cover-art-image"]', 'src');
      var posTxt = textOf('[data-testid="playback-position"]');
      var durTxt = textOf('[data-testid="playback-duration"]');
      if (posTxt && durTxt) {
        info.position = Math.max(0, parseTimeStr(posTxt));
        var parsedDur = parseTimeStr(durTxt);
        info.duration = parsedDur < 0
          ? Math.max(info.position, info.position + Math.abs(parsedDur))
          : Math.max(0, parsedDur);
      } else {
        var spRange = document.querySelector('[data-testid="playback-progressbar"] input[type="range"]');
        if (spRange) {
          var rMax = Number(spRange.getAttribute('aria-valuemax') || spRange.getAttribute('max') || spRange.max) || 0;
          var rVal = Number(spRange.getAttribute('aria-valuenow') || spRange.getAttribute('value') || spRange.value) || 0;
          if (rMax > 1000) {
            rMax /= 1000;
            rVal /= 1000;
          }
          if (rMax > 0) {
            info.duration = rMax;
            info.position = Math.max(0, Math.min(rMax, rVal));
          }
        }
      }
      var ppLabel = (attrOf('[data-testid="control-button-playpause"]', 'aria-label') || '').toLowerCase();
      if (ppLabel) {
        info.state = /pause|пауза/.test(ppLabel) ? 1 : 2;
      }
    } else if (host === 'music.yandex.ru' || host === 'music.yandex.com') {
      info.site = 'yandex';
      info.title = textOf('[class*="Meta_title"]') || textOf('.track__title');
      info.artist = textOf('[class*="Meta_artists"]') || textOf('.d-artists');
      info.artworkUrl = attrOf('[class*="PlayerBarDesktop"] img', 'src') ||
        attrOf('.track-cover img', 'src');
      var ymCur = textOf('[data-test-id="TIMECODE_CURRENT"]') || textOf('.progress__left');
      var ymDur = textOf('[data-test-id="TIMECODE_DURATION"]') || textOf('.progress__right');
      if (ymCur && ymDur) {
        var yc = Math.max(0, parseTimeStr(ymCur));
        var yd = parseTimeStr(ymDur);
        info.position = yc;
        info.duration = yd < 0 ? Math.max(yc, yc + Math.abs(yd)) : Math.max(0, yd);
      } else {
        var ymTimes = Array.from(document.querySelectorAll('[class*="PlayerBar"] [class*="Timecode"], [class*="player"] [class*="Timecode"]'))
          .map(function (el) { return (el.textContent || '').trim(); })
          .filter(function (txt) { return /^[-−–]?\d{1,2}:\d{2}(?::\d{2})?$/.test(txt); });
        if (ymTimes.length >= 2) {
          var y0 = Math.max(0, parseTimeStr(ymTimes[0]));
          var y1 = parseTimeStr(ymTimes[ymTimes.length - 1]);
          info.position = y0;
          info.duration = y1 < 0 ? Math.max(y0, y0 + Math.abs(y1)) : Math.max(0, y1);
        } else {
          var ymBar = document.querySelector('[class*="PlayerBar"] input[type="range"], [class*="player"] input[type="range"]');
          if (ymBar) {
            var yMax = Number(ymBar.getAttribute('aria-valuemax') || ymBar.max) || 0;
            var yVal = Number(ymBar.getAttribute('aria-valuenow') || ymBar.value) || 0;
            if (yMax > 0) {
              info.duration = yMax;
              info.position = Math.max(0, Math.min(yMax, yVal));
            }
          }
        }
      }
    } else if (host.endsWith('soundcloud.com')) {
      info.site = 'soundcloud';
      info.title = textOf('.playbackSoundBadge__titleLink span:last-child') ||
        textOf('.playbackSoundBadge__titleLink');
      info.artist = textOf('.playbackSoundBadge__lightLink');
      var avatar = document.querySelector('.playbackSoundBadge__avatar span');
      if (avatar) {
        info.artworkUrl = cleanBgUrl(getComputedStyle(avatar).backgroundImage);
      }
      var passed = textOf('.playbackTimeline__timePassed span:last-child');
      var dur = textOf('.playbackTimeline__duration span:last-child');
      if (passed) info.position = Math.max(0, parseTimeStr(passed));
      if (dur) {
        var scDur = parseTimeStr(dur);
        info.duration = scDur < 0 ? Math.max(info.position, info.position + Math.abs(scDur)) : Math.max(0, scDur);
      }
      var scBtn = document.querySelector('.playControl');
      if (scBtn) {
        info.state = scBtn.classList.contains('playing') ? 1 : 2;
      }
    } else if (host === 'vk.com' || host === 'vk.ru') {
      info.site = 'vk';
      info.title = textOf('.audio_page_player_title_song') || textOf('.top_audio_player_title');
      info.artist = textOf('.audio_page_player_title_performer');
      var vkPlay = document.querySelector('.audio_page_player_play, .top_audio_player_play');
      if (vkPlay) {
        info.state = vkPlay.classList.contains('audio_playing') || vkPlay.classList.contains('top_audio_player_playing') ? 1 : 2;
      }
    }

    return info;
  }

  function buildSnapshot() {
    var dom = collectDomFallback();
    var direct = readDirectMediaSession();
    var el = findActiveMediaElement();

    var msMeta = pageHookState.metadata || direct?.metadata || null;
    var msPlayState = pageHookState.playbackState !== 'none'
      ? pageHookState.playbackState
      : (direct?.playbackState || 'none');

    var title = (msMeta && msMeta.title) || dom.title || '';
    var artist = (msMeta && msMeta.artist) || dom.artist || '';
    var albumTitle = (msMeta && msMeta.album) || dom.albumTitle || '';
    var artworkUrl = (msMeta && msMeta.artworkUrl) || dom.artworkUrl || '';

    var state = 0; // 0 = stopped, 1 = playing, 2 = paused
    if (el) {
      if (!el.paused && !el.ended) state = 1;
      else if (el.currentTime > 0 && !el.ended) state = 2;
      else if (msPlayState === 'playing') state = 1;
      else if (msPlayState === 'paused') state = 2;
    } else if (msPlayState === 'playing') {
      state = 1;
    } else if (msPlayState === 'paused') {
      state = 2;
    } else if (dom.state === 1 || dom.state === 2) {
      state = dom.state;
    }

    if (!title && state === 0) {
      return null;
    }

    var duration = 0;
    var position = 0;
    var playbackRate = 1;

    var ps = pageHookState.positionState;
    var psMatchesTrack = Boolean(
      ps &&
      ps.duration > 0 &&
      (!ps.title || !title || ps.title === title)
    );

    if (dom.duration > 0) {
      duration = dom.duration;
      position = Math.max(0, Math.min(duration, dom.position));
    } else if (psMatchesTrack) {
      duration = ps.duration;
      playbackRate = ps.playbackRate || 1;
      var elapsed = state === 1 ? Math.max(0, (Date.now() - ps.updatedAt) / 1000) * playbackRate : 0;
      position = Math.max(0, Math.min(duration, ps.position + elapsed));
    } else if (el && Number.isFinite(el.duration) && el.duration > 0) {
      duration = el.duration;
      position = Math.max(0, Math.min(duration, el.currentTime || 0));
      playbackRate = Number.isFinite(el.playbackRate) && el.playbackRate > 0 ? el.playbackRate : 1;
    }

    return {
      site: dom.site,
      title: title || document.title || '',
      artist: artist,
      albumTitle: albumTitle,
      artworkUrl: artworkUrl,
      state: state,
      position: Math.round(position * 10) / 10,
      duration: Math.round(duration * 10) / 10,
      playbackRate: playbackRate,
      updatedAt: Date.now()
    };
  }

  function sendSnapshot(force) {
    try {
      var snap = buildSnapshot();
      var compareObj = snap
        ? {
            site: snap.site,
            title: snap.title,
            artist: snap.artist,
            albumTitle: snap.albumTitle,
            artworkUrl: snap.artworkUrl,
            state: snap.state,
            posRounded: Math.round(snap.position),
            duration: snap.duration
          }
        : null;
      var json = JSON.stringify(compareObj);
      if (!force && json === lastSentJson) return;
      lastSentJson = json;
      browser.runtime.sendMessage({ type: 'we:media-report', payload: snap }).catch(function () {});
    } catch (_) {}
  }

  function invokePageAction(action, details) {
    return new Promise(function (resolve) {
      var reqId = actionSeq++;
      var timer = setTimeout(function () {
        pendingActions.delete(reqId);
        resolve(false);
      }, 250);
      pendingActions.set(reqId, function (handled) {
        clearTimeout(timer);
        resolve(Boolean(handled));
      });
      window.postMessage(
        { type: '__we_page_media_action__', reqId: reqId, action: action, details: details || {} },
        '*'
      );
    });
  }

  function clickFirst(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el) {
        el.click();
        return true;
      }
    }
    return false;
  }

  function dispatchBarClick(selectors, ratio) {
    for (var i = 0; i < selectors.length; i++) {
      var bar = document.querySelector(selectors[i]);
      if (!bar) continue;
      var rect = bar.getBoundingClientRect();
      if (!rect || rect.width < 16 || rect.height <= 0) continue;
      var clampedRatio = Math.max(0, Math.min(1, ratio));
      var x = rect.left + rect.width * clampedRatio;
      var y = rect.top + rect.height / 2;
      var common = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
      try {
        bar.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }, common)));
      } catch (_) {}
      bar.dispatchEvent(new MouseEvent('mousedown', Object.assign({ buttons: 1 }, common)));
      try {
        bar.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }, common)));
      } catch (_) {}
      bar.dispatchEvent(new MouseEvent('mouseup', Object.assign({ buttons: 0 }, common)));
      bar.dispatchEvent(new MouseEvent('click', common));
      return true;
    }
    return false;
  }

  async function executeMediaCommand(action, value) {
    var host = location.hostname.toLowerCase();
    var el = findActiveMediaElement();

    if (action === 'seek') {
      var snapBeforeSeek = buildSnapshot();
      var totalDur = snapBeforeSeek && snapBeforeSeek.duration > 0 ? snapBeforeSeek.duration : 0;
      var targetSec = Math.max(0, Number(value) || 0);
      if (totalDur > 0) targetSec = Math.min(totalDur, targetSec);
      var ratio = totalDur > 0 ? targetSec / totalDur : 0;

      var handledPage = await invokePageAction('seekto', { seekTime: targetSec, duration: totalDur, ratio: ratio });
      var appliedUi = false;

      if (host === 'open.spotify.com') {
        appliedUi = dispatchBarClick([
          '[data-testid="progress-bar"]',
          '[data-testid="playback-progressbar"] [data-testid="progress-bar-background"]',
          '[data-testid="playback-progressbar"]'
        ], ratio);
      } else if (host === 'music.youtube.com') {
        var ytmSlider = document.querySelector('ytmusic-player-bar #progress-bar #sliderBar, ytmusic-player-bar #progress-bar');
        if (ytmSlider) {
          appliedUi = dispatchBarClick(['ytmusic-player-bar #progress-bar #sliderContainer', 'ytmusic-player-bar #progress-bar'], ratio);
        }
      } else if (host === 'music.yandex.ru' || host === 'music.yandex.com') {
        appliedUi = dispatchBarClick([
          '[class*="PlayerBar"] [class*="Slider_root"]',
          '[class*="PlayerBar"] [class*="Slider"]',
          '.progress__bar',
          '.progress__line'
        ], ratio);
      } else if (host.endsWith('soundcloud.com')) {
        appliedUi = dispatchBarClick(['.playbackTimeline__progressWrapper'], ratio);
      } else if (host === 'vk.com' || host === 'vk.ru') {
        appliedUi = dispatchBarClick(['.audio_page_player_track_slider .slider_slide', '.audio_page_player_track_slider'], ratio);
      } else if (host.endsWith('youtube.com')) {
        appliedUi = dispatchBarClick(['.ytp-progress-bar'], ratio);
      }

      if (!handledPage && !appliedUi && el && Number.isFinite(el.duration) && el.duration >= 15) {
        el.currentTime = Math.min(el.duration, targetSec);
      }
      setTimeout(function () { sendSnapshot(true); }, 90);
      setTimeout(function () { sendSnapshot(true); }, 280);
      return true;
    }

    if (action === 'toggle') {
      var snapBefore = buildSnapshot();
      var wantAction = snapBefore && snapBefore.state === 1 ? 'pause' : 'play';
      var handled = await invokePageAction(wantAction);
      if (!handled) {
        handled = clickFirst([
          'ytmusic-player-bar .play-pause-button',
          '.ytp-play-button',
          '[data-testid="control-button-playpause"]',
          '.playControl',
          '.audio_page_player_play',
          '.top_audio_player_play',
          '[class*="PlayerBarDesktop"] [class*="play"]',
          'button[aria-label*="Pause"]',
          'button[aria-label*="Play"]',
          'button[aria-label*="Пауза"]',
          'button[aria-label*="Воспроизвести"]'
        ]);
      }
      if (!handled && el) {
        if (el.paused) el.play().catch(function () {});
        else el.pause();
      }
      setTimeout(function () { sendSnapshot(true); }, 120);
      return true;
    }

    if (action === 'next' || action === 'prev') {
      var msAct = action === 'next' ? 'nexttrack' : 'previoustrack';
      var handledSkip = await invokePageAction(msAct);
      if (!handledSkip) {
        var sels = action === 'next'
          ? [
              'ytmusic-player-bar .next-button',
              '.ytp-next-button',
              '[data-testid="control-button-skip-forward"]',
              '.skipControl__next',
              '.audio_page_player_next',
              '.top_audio_player_next'
            ]
          : [
              'ytmusic-player-bar .previous-button',
              '.ytp-prev-button',
              '[data-testid="control-button-skip-back"]',
              '.skipControl__previous',
              '.audio_page_player_prev',
              '.top_audio_player_prev'
            ];
        clickFirst(sels);
      }
      setTimeout(function () { sendSnapshot(true); }, 200);
      return true;
    }

    return false;
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.type === '__we_page_media_state__' && ev.data.payload) {
      pageHookState = ev.data.payload;
      sendSnapshot(false);
    } else if (ev.data.type === '__we_page_media_action_result__') {
      var cb = pendingActions.get(ev.data.reqId);
      if (cb) {
        pendingActions.delete(ev.data.reqId);
        cb(ev.data.handled);
      }
    }
  });

  function bindMediaEvents(el) {
    if (!el || el.__weMediaBound) return;
    el.__weMediaBound = true;
    ['play', 'pause', 'ended', 'seeked', 'loadedmetadata', 'durationchange', 'ratechange'].forEach(function (evt) {
      el.addEventListener(evt, function () { sendSnapshot(true); }, { passive: true });
    });
  }

  document.querySelectorAll('video, audio').forEach(bindMediaEvents);
  var observer = new MutationObserver(function () {
    document.querySelectorAll('video, audio').forEach(bindMediaEvents);
  });
  observer.observe(document.documentElement || document.body, { childList: true, subtree: true });

  if (typeof browser !== 'undefined' && browser.runtime?.onMessage) {
    browser.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'we:media-ping') {
        window.postMessage({ type: '__we_page_media_ping__' }, '*');
        sendSnapshot(true);
        sendResponse(true);
        return false;
      }
      if (msg.type === 'we:media-cmd') {
        Promise.resolve(executeMediaCommand(msg.action, msg.value))
          .then(function (ok) { sendResponse(Boolean(ok)); })
          .catch(function () { sendResponse(false); });
        return true;
      }
      return false;
    });
  }

  window.postMessage({ type: '__we_page_media_ping__' }, '*');
  setTimeout(function () { sendSnapshot(true); }, 350);
  setInterval(function () {
    var snap = buildSnapshot();
    if (snap && snap.state === 1) {
      sendSnapshot(false);
    }
  }, 1500);
})();
