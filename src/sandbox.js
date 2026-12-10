(function () {
  function blobToDataUrl(blob, fallbackMime) {
    return new Promise((resolve) => {
      try {
        let b = blob instanceof Blob ? blob : new Blob([blob], { type: fallbackMime || 'application/octet-stream' });
        if (fallbackMime && (!b.type || b.type === 'application/octet-stream') && fallbackMime !== 'application/octet-stream') {
          b = b.slice(0, b.size, fallbackMime);
        }
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(b);
      } catch (_) {
        resolve('');
      }
    });
  }

  function normPath(p) {
    return String(p || '')
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '');
  }

  function dirOf(p) {
    const idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(0, idx) : '';
  }

  function joinAndResolve(baseDir, rel) {
    const clean = String(rel || '').trim();
    if (
      !clean ||
      clean.startsWith('#') ||
      clean.startsWith('//') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)
    ) {
      return null;
    }
    const stripped = clean.split('#')[0].split('?')[0];
    if (!stripped) return null;

    const rawSegments = stripped.startsWith('/')
      ? stripped.slice(1).split('/')
      : (baseDir ? baseDir.split('/').concat(stripped.split('/')) : stripped.split('/'));

    const stack = [];
    for (const seg of rawSegments) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return stack.join('/');
  }

  function lookupAsset(resolvedPath, exactMap, lowerMap) {
    if (!resolvedPath) return null;
    if (exactMap[resolvedPath]) return exactMap[resolvedPath];
    const lower = resolvedPath.toLowerCase();
    return lowerMap[lower] || null;
  }

  function rewriteCssText(cssText, baseDir, exactMap, lowerMap) {
    let out = String(cssText || '');
    out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, rawUrl) => {
      const resolved = joinAndResolve(baseDir, rawUrl);
      const mapped = lookupAsset(resolved, exactMap, lowerMap);
      if (!mapped) return full;
      return `url("${mapped}")`;
    });
    out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (full, quote, rawUrl) => {
      const resolved = joinAndResolve(baseDir, rawUrl);
      const mapped = lookupAsset(resolved, exactMap, lowerMap);
      if (!mapped) return full;
      return `@import "${mapped}"`;
    });
    return out;
  }

  function rewriteSrcset(srcsetVal, baseDir, exactMap, lowerMap) {
    return String(srcsetVal)
      .split(',')
      .map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return trimmed;
        const spaceIdx = trimmed.search(/\s/);
        const urlPart = spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed;
        const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx) : '';
        const resolved = joinAndResolve(baseDir, urlPart);
        const mapped = lookupAsset(resolved, exactMap, lowerMap);
        return (mapped || urlPart) + rest;
      })
      .join(', ');
  }

  function buildBridgeScript(exactMap, lowerMap, entryDir, initialProps, initialPaused) {
    const configJson = JSON.stringify({
      exactMap,
      lowerMap,
      entryDir,
      initialProps: initialProps || {},
      initialPaused: Boolean(initialPaused)
    }).replace(/<\/script/gi, '<\\/script');

    return `(function(){
      var CFG = ${configJson};
      var EXACT = CFG.exactMap;
      var LOWER = CFG.lowerMap;
      var BASE_DIR = CFG.entryDir || '';

      function resolveAsset(raw) {
        if (typeof raw !== 'string') return raw;
        var s = raw.trim();
        if (!s) return raw;
        var sl = s.toLowerCase();
        if (sl.indexOf('file:///') === 0 && (sl.indexOf('data:', 8) === 8 || sl.indexOf('blob:', 8) === 8)) {
          return s.slice(8);
        }
        try {
          var origin = window.location.origin;
          if (origin && origin !== 'null' && s.indexOf(origin + '/') === 0) {
            s = s.slice(origin.length);
          } else if (window.location.href && window.location.href.indexOf('moz-extension://') === 0) {
            var qIdx = window.location.href.search(/[#?]/);
            var cleanHref = qIdx >= 0 ? window.location.href.slice(0, qIdx) : window.location.href;
            var slashIdx = cleanHref.lastIndexOf('/');
            var basePrefix = slashIdx >= 0 ? cleanHref.slice(0, slashIdx + 1) : '';
            if (basePrefix && s.indexOf(basePrefix) === 0) {
              s = s.slice(basePrefix.length);
            }
          }
        } catch (_) {}
        if (s.startsWith('#') || s.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
          return raw;
        }
        var clean = s.split('#')[0].split('?')[0];
        if (!clean) return raw;
        var parts = clean.startsWith('/') ? clean.slice(1).split('/') : (BASE_DIR ? BASE_DIR.split('/').concat(clean.split('/')) : clean.split('/'));
        var stack = [];
        for (var i = 0; i < parts.length; i++) {
          var seg = parts[i];
          if (!seg || seg === '.') continue;
          if (seg === '..') { if (stack.length) stack.pop(); }
          else stack.push(seg);
        }
        var path = stack.join('/');
        return EXACT[path] || LOWER[path.toLowerCase()] || raw;
      }

      function rewriteCssValue(val) {
        if (typeof val !== 'string' || val.indexOf('url(') === -1) return val;
        return val.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/gi, function(full, q, inner) {
          var mapped = resolveAsset(inner);
          return mapped !== inner ? 'url("' + mapped + '")' : full;
        });
      }

      // 1. Safe storage & history on opaque sandbox origin
      function makeMemoryStorage() {
        var data = Object.create(null);
        return {
          getItem: function(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
          setItem: function(k, v) { data[String(k)] = String(v); },
          removeItem: function(k) { delete data[String(k)]; },
          clear: function() { data = Object.create(null); },
          key: function(i) { return Object.keys(data)[i] || null; },
          get length() { return Object.keys(data).length; }
        };
      }
      try { void window.localStorage.length; } catch (_) {
        try { Object.defineProperty(window, 'localStorage', { value: makeMemoryStorage(), configurable: true }); } catch (__) {}
      }
      try { void window.sessionStorage.length; } catch (_) {
        try { Object.defineProperty(window, 'sessionStorage', { value: makeMemoryStorage(), configurable: true }); } catch (__) {}
      }
      if (window.history) {
        var origPush = window.history.pushState;
        var origReplace = window.history.replaceState;
        window.history.pushState = function() {
          try { return origPush.apply(this, arguments); } catch (_) {}
        };
        window.history.replaceState = function() {
          try { return origReplace.apply(this, arguments); } catch (_) {}
        };
      }

      // 2. Patch fetch / XHR / Worker
      if (window.fetch) {
        var origFetch = window.fetch.bind(window);
        window.fetch = function(input, init) {
          if (typeof input === 'string') {
            input = resolveAsset(input);
          } else if (input && typeof Request !== 'undefined' && input instanceof Request) {
            var mappedUrl = resolveAsset(input.url);
            if (mappedUrl !== input.url) {
              input = new Request(mappedUrl, input);
            }
          }
          return origFetch(input, init);
        };
      }

      if (window.XMLHttpRequest) {
        var origOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function(method, url) {
          var args = Array.prototype.slice.call(arguments);
          if (typeof url === 'string') {
            args[1] = resolveAsset(url);
          }
          return origOpen.apply(this, args);
        };
      }

      if (window.Worker) {
        var OrigWorker = window.Worker;
        window.Worker = function(scriptURL, options) {
          var mapped = typeof scriptURL === 'string' ? resolveAsset(scriptURL) : scriptURL;
          return new OrigWorker(mapped, options);
        };
        window.Worker.prototype = OrigWorker.prototype;
      }

      if (window.Audio) {
        var OrigAudio = window.Audio;
        window.Audio = function(src) {
          return new OrigAudio(typeof src === 'string' ? resolveAsset(src) : src);
        };
        window.Audio.prototype = OrigAudio.prototype;
      }

      // 3. Patch DOM src/href attributes & properties
      var URL_ATTRS = { src: true, href: true, poster: true, 'data-src': true };
      var origSetAttr = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function(name, value) {
        var lname = String(name).toLowerCase();
        if (URL_ATTRS[lname] && typeof value === 'string') {
          value = resolveAsset(value);
        } else if (lname === 'style' && typeof value === 'string') {
          value = rewriteCssValue(value);
        }
        return origSetAttr.call(this, name, value);
      };

      var origSetAttrNS = Element.prototype.setAttributeNS;
      Element.prototype.setAttributeNS = function(ns, name, value) {
        var lname = String(name).toLowerCase();
        if ((lname === 'href' || lname === 'xlink:href') && typeof value === 'string') {
          value = resolveAsset(value);
        }
        return origSetAttrNS.call(this, ns, name, value);
      };

      function patchUrlProp(Proto, prop) {
        if (!Proto) return;
        var desc = Object.getOwnPropertyDescriptor(Proto, prop);
        if (!desc || !desc.set) return;
        Object.defineProperty(Proto, prop, {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: function(val) {
            return desc.set.call(this, typeof val === 'string' ? resolveAsset(val) : val);
          }
        });
      }
      patchUrlProp(window.HTMLImageElement && HTMLImageElement.prototype, 'src');
      patchUrlProp(window.HTMLScriptElement && HTMLScriptElement.prototype, 'src');
      patchUrlProp(window.HTMLLinkElement && HTMLLinkElement.prototype, 'href');
      patchUrlProp(window.HTMLMediaElement && HTMLMediaElement.prototype, 'src');
      patchUrlProp(window.HTMLSourceElement && HTMLSourceElement.prototype, 'src');
      patchUrlProp(window.HTMLTrackElement && HTMLTrackElement.prototype, 'src');

      // 4. Patch CSSStyleDeclaration & dynamic <style> tags (e.g. Angular/Webpack)
      if (window.CSSStyleDeclaration) {
        var origSetProp = CSSStyleDeclaration.prototype.setProperty;
        CSSStyleDeclaration.prototype.setProperty = function(prop, val, priority) {
          return origSetProp.call(this, prop, rewriteCssValue(val), priority);
        };
        ['backgroundImage', 'background', 'maskImage', 'webkitMaskImage', 'borderImageSource', 'listStyleImage'].forEach(function(prop) {
          var desc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, prop);
          if (desc && desc.set) {
            Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
              configurable: true,
              enumerable: desc.enumerable,
              get: desc.get,
              set: function(v) { return desc.set.call(this, rewriteCssValue(v)); }
            });
          }
        });
      }

      if (window.CSSStyleSheet && CSSStyleSheet.prototype.insertRule) {
        var origInsertRule = CSSStyleSheet.prototype.insertRule;
        CSSStyleSheet.prototype.insertRule = function(rule, index) {
          return origInsertRule.call(this, rewriteCssValue(rule), index);
        };
      }

      var styleObserver = new MutationObserver(function(mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var node = added[j];
            if (node && node.tagName === 'STYLE' && node.textContent && node.textContent.indexOf('url(') !== -1) {
              var rewritten = rewriteCssValue(node.textContent);
              if (rewritten !== node.textContent) {
                node.textContent = rewritten;
              }
            }
          }
        }
      });
      styleObserver.observe(document.documentElement, { childList: true, subtree: true });

      // 5. Boot configuration for we-api-shim.js
      window.__WE_SHIM_BOOT__ = {
        initialProps: CFG.initialProps || {},
        initialPaused: Boolean(CFG.initialPaused),
        generalProps: {
          fps: 60,
          language: (typeof navigator !== 'undefined' && navigator.language) || 'ru-RU'
        }
      };

      window.addEventListener('load', function() {
        try { window.parent.postMessage({ type: 'we:ready' }, '*'); } catch (_) {}
      });
    })();`;
  }

  async function mountWebWallpaper(payload) {
    const entryNorm = normPath(payload.entryFile || 'index.html');
    const assets = Array.isArray(payload.assets) ? payload.assets : [];

    const exactMap = Object.create(null);
    const lowerMap = Object.create(null);
    const cssAssets = [];
    const mediaOrAssetJobs = [];
    let entryAsset = null;

    for (const item of assets) {
      const p = normPath(item.path);
      if (p === entryNorm || (!entryAsset && p.toLowerCase() === entryNorm.toLowerCase())) {
        entryAsset = { ...item, normPath: p };
      }
      if (/\.css$/i.test(p)) {
        cssAssets.push({ ...item, normPath: p });
      } else if (!/\.html?$/i.test(p) || p !== entryNorm) {
        let mime = item.mimeType || '';
        if (/\.(m?js)$/i.test(p)) mime = 'application/javascript';
        mediaOrAssetJobs.push({ item, normPath: p, mime });
      }
    }

    if (!entryAsset) {
      const errDiv = document.createElement('div');
      errDiv.style.cssText = 'color:#f87171;font-family:sans-serif;padding:24px;';
      errDiv.textContent = 'Entry HTML not found.';
      document.body.replaceChildren(errDiv);
      return;
    }

    // Encode assets as data: URLs so Firefox MV3 sandboxed pages (NullPrincipal + moz-extension URL) load them cleanly
    const CHUNK = 8;
    for (let i = 0; i < mediaOrAssetJobs.length; i += CHUNK) {
      const slice = mediaOrAssetJobs.slice(i, i + CHUNK);
      const urls = await Promise.all(
        slice.map(({ item, mime }) => blobToDataUrl(item.blob, mime || item.mimeType || 'application/octet-stream'))
      );
      slice.forEach(({ normPath }, idx) => {
        const url = urls[idx];
        if (url) {
          exactMap[normPath] = url;
          lowerMap[normPath.toLowerCase()] = url;
        }
      });
    }

    // Rewrite CSS assets (2 passes so @import between CSS files resolves)
    const cssTexts = await Promise.all(
      cssAssets.map(async (c) => ({
        normPath: c.normPath,
        dir: dirOf(c.normPath),
        text: await (c.blob instanceof Blob ? c.blob.text() : new Blob([c.blob]).text())
      }))
    );

    for (let pass = 0; pass < 2; pass++) {
      for (const c of cssTexts) {
        const rewritten = rewriteCssText(c.text, c.dir, exactMap, lowerMap);
        const url = await blobToDataUrl(new Blob([rewritten], { type: 'text/css; charset=utf-8' }), 'text/css');
        if (url) {
          exactMap[c.normPath] = url;
          lowerMap[c.normPath.toLowerCase()] = url;
        }
      }
    }

    // Build importmap + rewrite relative ES module imports inside script[type="module"]
    const jsAssets = [];
    const jsExact = Object.create(null);
    const jsLower = Object.create(null);
    for (const item of assets) {
      const p = normPath(item.path);
      if (/\.(m?js)$/i.test(p) && !/\.css$/i.test(p)) {
        jsAssets.push({ ...item, normPath: p });
      }
    }
    for (const [p, url] of Object.entries(exactMap)) {
      if (/\.(m?js)$/i.test(p)) {
        jsExact[p] = url;
        jsLower[p.toLowerCase()] = url;
      }
    }
    const jsTexts = await Promise.all(
      jsAssets.map(async (j) => ({
        normPath: j.normPath,
        dir: dirOf(j.normPath),
        text: await (j.blob instanceof Blob ? j.blob.text() : new Blob([j.blob]).text())
      }))
    );
    const rewriteJsModuleImports = (code, baseDir) =>
      code.replace(
        /(\bfrom\s+|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"\r\n]+|\/[^'"\r\n]+)\2/g,
        (full, prefix, q, spec) => {
          const resolved = joinAndResolve(baseDir, spec);
          const mapped = lookupAsset(resolved, jsExact, jsLower) || lookupAsset(resolved, exactMap, lowerMap);
          return mapped ? `${prefix}${q}${mapped}${q}` : full;
        }
      );
    for (const j of jsTexts) {
      if (/\b(?:from|import)\b/.test(j.text) && /(\.\.?\/|\/)[^'"`\s\r\n]+\.m?js/i.test(j.text)) {
        const rewritten = rewriteJsModuleImports(j.text, j.dir);
        if (rewritten !== j.text) {
          const url = await blobToDataUrl(
            new Blob([rewritten], { type: 'application/javascript; charset=utf-8' }),
            'application/javascript'
          );
          if (url) {
            exactMap[j.normPath] = url;
            lowerMap[j.normPath.toLowerCase()] = url;
            jsExact[j.normPath] = url;
            jsLower[j.normPath.toLowerCase()] = url;
          }
        }
      }
    }

    const imports = {};
    for (const [p, url] of Object.entries(exactMap)) {
      if (/\.(m?js)$/i.test(p)) {
        imports[p] = url;
        imports['./' + p] = url;
        imports['/' + p] = url;
      }
    }

    const htmlRaw = await (entryAsset.blob instanceof Blob ? entryAsset.blob.text() : new Blob([entryAsset.blob]).text());
    const doc = new DOMParser().parseFromString(htmlRaw, 'text/html');

    let entryDir = dirOf(entryAsset.normPath);
    const baseEl = doc.querySelector('base[href]');
    if (baseEl) {
      const baseHref = (baseEl.getAttribute('href') || '').trim();
      const resolvedBase = joinAndResolve(entryDir, baseHref);
      if (resolvedBase !== null) {
        entryDir = resolvedBase;
      }
      baseEl.remove();
    }

    // Rewrite static attributes across document
    const attrTargets = [
      ['script[src]', 'src'],
      ['link[href]', 'href'],
      ['img[src]', 'src'],
      ['source[src]', 'src'],
      ['video[src]', 'src'],
      ['video[poster]', 'poster'],
      ['audio[src]', 'src'],
      ['track[src]', 'src'],
      ['[data-src]', 'data-src']
    ];

    for (const [selector, attr] of attrTargets) {
      doc.querySelectorAll(selector).forEach((el) => {
        const val = el.getAttribute(attr);
        if (!val) return;
        const resolved = joinAndResolve(entryDir, val);
        const mapped = lookupAsset(resolved, exactMap, lowerMap);
        if (mapped) {
          el.setAttribute(attr, mapped);
        }
      });
    }

    doc.querySelectorAll('[srcset]').forEach((el) => {
      const val = el.getAttribute('srcset');
      if (val) el.setAttribute('srcset', rewriteSrcset(val, entryDir, exactMap, lowerMap));
    });

    doc.querySelectorAll('script[type="module"]:not([src])').forEach((sc) => {
      if (sc.textContent) {
        sc.textContent = rewriteJsModuleImports(sc.textContent, entryDir);
      }
    });

    doc.querySelectorAll('style').forEach((styleEl) => {
      styleEl.textContent = rewriteCssText(styleEl.textContent, entryDir, exactMap, lowerMap);
    });

    doc.querySelectorAll('[style]').forEach((el) => {
      const st = el.getAttribute('style');
      if (st && st.includes('url(')) {
        el.setAttribute('style', rewriteCssText(st, entryDir, exactMap, lowerMap));
      }
    });

    const head = doc.head || doc.documentElement;
    const bridgeScript = doc.createElement('script');
    bridgeScript.textContent = buildBridgeScript(
      exactMap,
      lowerMap,
      entryDir,
      payload.userProperties,
      payload.paused
    );

    const shimScript = doc.createElement('script');
    shimScript.textContent = String(payload.shimCode || '');

    const importMapScript = doc.createElement('script');
    importMapScript.type = 'importmap';
    importMapScript.textContent = JSON.stringify({ imports });

    head.insertBefore(shimScript, head.firstChild);
    head.insertBefore(bridgeScript, head.firstChild);
    head.insertBefore(importMapScript, head.firstChild);

    const finalHtml = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
    document.open();
    document.write(finalHtml);
    document.close();
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (data && data.type === 'we:load') {
      mountWebWallpaper(data).catch((err) => {
        console.error('[WallEngine] Sandbox mount error:', err);
      });
    }
  });

  try {
    window.parent.postMessage({ type: 'we:sandbox-booted' }, '*');
  } catch (_) {}
})();
