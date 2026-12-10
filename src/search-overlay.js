(function () {
  const browser = globalThis.browser || globalThis.chrome;
  if (window !== window.top) return;
  if (window.__WALLENGINE_SEARCH_LOADED__) return;
  window.__WALLENGINE_SEARCH_LOADED__ = true;

  const ROOT_ID = 'wallengine-search-root';
  const STYLE_ID = 'wallengine-search-style';
  const DEFAULT_CONFIG = {
    enabled: true,
    dimOpacity: 0.68,
    palette: {
      primaryHex: '#38bdf8',
      secondaryHex: '#818cf8',
      base1Hex: '#0a0f1e',
      base2Hex: '#111833'
    }
  };

  let currentConfig = { ...DEFAULT_CONFIG };
  let fallbackRafId = null;

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return [56, 189, 248];
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  }

  function buildSearchCss(host) {
    const isYandex = /(^|\.)ya\.ru$|(^|\.)yandex\./i.test(host);
    const isGoogle = /(^|\.)google\./i.test(host);
    const isBing = /(^|\.)bing\.com$/i.test(host);
    const isDdg = /(^|\.)duckduckgo\.com$/i.test(host);

    let siteRules = '';

    if (isYandex) {
      siteRules = `
        html, body, header,
        .Root, .main, .Main, .Content, .Content-Main, .serp-list,
        .HeaderDesktop, .HeaderDesktop-Wrapper, .HeaderDesktop-Top,
        .HeaderDesktop-Main, .HeaderDesktop-Bottom, .HeaderDesktop-Navigation,
        .HeaderDesktop-Actions, .HeaderDesktop-Container,
        .HeaderPhone, .SerpHeader, .serp-header, .serp-header__wrapper,
        .NavigationTabs, .Theme, .Theme_color_yandex-default,
        .body__wrapper, .b-page, .Page, .App,
        [class*="Background"], [class*="Wall"], [class*="Canvas"] {
          background: transparent !important;
          background-color: transparent !important;
          background-image: none !important;
          backdrop-filter: none !important;
          box-shadow: none !important;
        }
        .HeaderDesktop::before, .HeaderDesktop::after,
        .serp-header::before, .serp-header::after,
        .SerpHeader::before, .SerpHeader::after {
          background: transparent !important;
          background-image: none !important;
          box-shadow: none !important;
        }
        .serp-item, .organic, .Card, .RelatedBottom, .Pager,
        .mini-suggest__input, .search3__input, .input__box,
        .mini-suggest__popup:not(:empty), .ExtraActions:not(:empty) {
          background-color: rgba(12, 16, 28, 0.78) !important;
          backdrop-filter: blur(12px) !important;
          border-radius: 14px !important;
        }
        .serp-item, .organic, .organic__text, .OrganicText,
        .HeaderDesktop, .HeaderDesktop a, .Link, body {
          color: #e2e8f0 !important;
        }
        .OrganicTitle-Link, .organic__url-text, h2, h2 a {
          color: #93c5fd !important;
        }
      `;
    } else if (isGoogle) {
      siteRules = `
        html, :root {
          --xhUGwc: transparent !important;
          --COEmY: transparent !important;
          --gVUKcd: transparent !important;
          --TMYS9: transparent !important;
          --m3c5: rgba(12, 16, 28, 0.72) !important;
          --m3c6: rgba(12, 16, 28, 0.72) !important;
          --m3c7: transparent !important;
          --m3c10: rgba(12, 16, 28, 0.72) !important;
          --m3c22: transparent !important;
          --m3c23: transparent !important;
          --bbje: transparent !important;
        }
        html, body, body.srp, .srp, #main, #cnt, #rcnt, #center_col, #appbar,
        #topstuff, #taw, #botstuff, #fbar, footer, .c93Gbe, .GLcBOb, .e9EfHf,
        .GyAeWb, .s6JM6d, .rhscol, .sfbg, .sfbgg, #searchform, .minidiv .sfbg,
        #top_nav, #hdtb, #hdtb-msb, .crJ18e, .Lj9fsd, .CvDJxb, .yg51vc,
        .L3eUgb, .o3j99, .K44Hce {
          background: transparent !important;
          background-color: transparent !important;
          background-image: none !important;
          backdrop-filter: none !important;
        }
        #rso > .g, #rso > .MjjYud, #rso > .N54PNb, #rso > .hlcw0c,
        #taw .M8OgIe, #rhs .kp-wholepage,
        .RNNXgb, .SDkEP, .aajZCb, .gLFyf, .Lu57id, .ca2kAc {
          background-color: rgba(12, 16, 28, 0.72) !important;
          backdrop-filter: blur(10px) !important;
          border-radius: 14px !important;
        }
        #rso .MjjYud .MjjYud, #rso .MjjYud .g,
        #rso .M8OgIe div, #taw .M8OgIe div {
          background-image: none !important;
        }
        #rso > .g, #rso > .MjjYud, #taw .M8OgIe, .YzCcne {
          padding: 12px 16px !important;
          margin-bottom: 10px !important;
        }
        [role="tooltip"], [role="tooltip"] span {
          background-color: #0f172a !important;
          color: #f8fafc !important;
        }
        body, #center_col, .VwiC3b, .gLFyf, .MUxGbd, span {
          color: #e2e8f0 !important;
        }
        [role="tooltip"] span {
          color: #f8fafc !important;
        }
        a h3, .LC20lb {
          color: #93c5fd !important;
        }
      `;
    } else if (isBing) {
      siteRules = `
        html, body, #b_content, #b_header, .b_searchboxForm, .sb_form {
          background-color: transparent !important;
          background-image: none !important;
        }
        .b_algo, .b_ans, .b_searchboxForm {
          background-color: rgba(12, 16, 28, 0.78) !important;
          backdrop-filter: blur(12px) !important;
          border-radius: 14px !important;
        }
        body, .b_caption p, #sb_form_q, .b_attribution cite, .b_count, #b_header a, .b_scopebar a, .b_scopebar li a {
          color: #e2e8f0 !important;
        }
        .b_algo h2 a {
          color: #93c5fd !important;
        }
      `;
    } else if (isDdg) {
      siteRules = `
        html, body, .site-wrapper, .body--serp, .header-wrap,
        .results--main, .react-results--main {
          background-color: transparent !important;
          background-image: none !important;
        }
        article[data-testid="result"], .result, .search--header,
        .searchbox_input__bEGZu, .header__search-wrap {
          background-color: rgba(12, 16, 28, 0.78) !important;
          backdrop-filter: blur(12px) !important;
          border-radius: 14px !important;
        }
        body, article[data-testid="result"] span {
          color: #e2e8f0 !important;
        }
      `;
    }

    return `
      html {
        background: #040712 !important;
      }
      body {
        position: relative !important;
        z-index: 1 !important;
        background-color: transparent !important;
        background-image: none !important;
      }
      #${ROOT_ID} {
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        z-index: 0 !important;
        pointer-events: none !important;
        overflow: hidden !important;
        background: #040712 !important;
      }
      #${ROOT_ID} iframe,
      #${ROOT_ID} canvas {
        position: absolute !important;
        inset: 0 !important;
        width: 100% !important;
        height: 100% !important;
        border: none !important;
        display: block !important;
        pointer-events: none !important;
      }
      #${ROOT_ID} .we-search-scrim {
        position: absolute !important;
        inset: 0 !important;
        pointer-events: none !important;
      }
      ${siteRules}
    `;
  }

  function stopCanvasFallback() {
    if (fallbackRafId !== null) {
      cancelAnimationFrame(fallbackRafId);
      fallbackRafId = null;
    }
  }

  function startCanvasFallback(root, palette) {
    stopCanvasFallback();
    const existing = root.querySelector('canvas');
    if (existing) existing.remove();

    const canvas = document.createElement('canvas');
    root.insertBefore(canvas, root.firstChild);
    const ctx = canvas.getContext('2d');
    const c1 = hexToRgb(palette?.primaryHex);
    const c2 = hexToRgb(palette?.secondaryHex);

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
      canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    }
    window.addEventListener('resize', resize);
    resize();

    let t = 0;
    let last = performance.now();
    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (document.visibilityState === 'visible') {
        t += dt;
        const w = canvas.width;
        const h = canvas.height;
        const bg = ctx.createLinearGradient(0, 0, w, h);
        bg.addColorStop(0, palette?.base1Hex || '#060a16');
        bg.addColorStop(1, palette?.base2Hex || '#0b1228');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < 3; i++) {
          ctx.beginPath();
          const baseY = h * (0.35 + i * 0.16);
          for (let x = 0; x <= w; x += 36) {
            const y = baseY + Math.sin(x * 0.003 + t * (0.4 + i * 0.12) + i * 1.7) * (h * 0.11);
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.lineTo(w, h);
          ctx.lineTo(0, h);
          ctx.closePath();
          const rgb = i % 2 === 0 ? c1 : c2;
          ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.20)`;
          ctx.fill();
        }
      }
      fallbackRafId = requestAnimationFrame(frame);
    }
    fallbackRafId = requestAnimationFrame(frame);
  }

  let cleanupTimer = null;
  let cleanupObserver = null;

  function isSearchSurfaceColor(bgStr) {
    const m = String(bgStr || '').match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
    if (!m) return false;
    const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.25) return false;
    // Search dark/slate gray surfaces (#0a0a0e..#3c4043) and light surfaces (#e8eaed..#ffffff)
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    return spread <= 18 && ((r >= 10 && r <= 68) || r >= 232);
  }

  function cleanSearchBackdropVeils() {
    const host = window.location.hostname;
    const isGoogle = /(^|\.)google\./i.test(host);
    const isYandex = /(^|\.)ya\.ru$|(^|\.)yandex\./i.test(host);
    if (!isGoogle && !isYandex) return;
    if (!currentConfig.enabled) return;
    const vw = window.innerWidth || 1280;

    // Hide/clear empty or collapsed spacer/popup boxes so no blank thin dark bars appear
    const cardSpacerSelector = isGoogle
      ? '#rso > .MjjYud, #rso > .g, #rso > .N54PNb, #rso > .hlcw0c, #taw .M8OgIe, .YzCcne'
      : '.serp-item, .organic, .Card, .RelatedBottom, .Pager, .ExtraActions, .mini-suggest__popup, .serp-list > li';
    document.querySelectorAll(cardSpacerSelector).forEach((card) => {
      const rect = card.getBoundingClientRect();
      const hasText = (card.textContent || '').trim().length > 0;
      const hasVisibleChild = Array.from(
        card.querySelectorAll('textarea, input:not([type="hidden"]), button, img, video, svg, canvas, iframe')
      ).some((child) => {
        const cr = child.getBoundingClientRect();
        return cr.width >= 8 && cr.height >= 8;
      });
      const isThinEmptyBar = !hasText && (!hasVisibleChild || rect.height <= 26);
      if (isThinEmptyBar) {
        card.style.setProperty('background', 'transparent', 'important');
        card.style.setProperty('background-color', 'transparent', 'important');
        card.style.setProperty('background-image', 'none', 'important');
        card.style.setProperty('backdrop-filter', 'none', 'important');
        card.style.setProperty('box-shadow', 'none', 'important');
        card.style.setProperty('border-color', 'transparent', 'important');
        if (!card.classList.contains('mini-suggest__popup')) {
          card.style.setProperty('padding', '0', 'important');
          card.style.setProperty('margin', '0', 'important');
        }
      }
    });

    const preserveCardSelector = isGoogle
      ? '#rso > .MjjYud, #rso > .g, #rso > .hlcw0c, #taw .M8OgIe, .YzCcne, #rhs .kp-wholepage, .RNNXgb, .SDkEP, .aajZCb'
      : '.serp-item, .organic, .Card, .RelatedBottom, .Pager, .mini-suggest__input, .search3__input, .input__box, .mini-suggest__popup, .ExtraActions';

    const nodes = document.body ? document.body.querySelectorAll('div, header, footer, section, nav') : [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.id === ROOT_ID || el.closest(`#${ROOT_ID}`)) continue;
      if (el.closest('[role="tooltip"], [role="menu"], [role="listbox"], [role="dialog"]')) continue;
      if (el.closest('button, a, [role="button"], [role="tab"]')) continue;
      if (el.matches(preserveCardSelector)) continue;

      const rect = el.getBoundingClientRect();
      if (!rect || rect.height < 12) continue;
      const cs = getComputedStyle(el);
      const hasGradient = cs.backgroundImage && cs.backgroundImage.includes('gradient');
      const radiusPx = parseFloat(cs.borderTopLeftRadius) || 0;

      // Preserve rounded interactive prompt/search pills containing text inputs
      if (radiusPx >= 14 && el.querySelector('textarea, input[type="text"], input[type="search"], [contenteditable="true"]') && rect.height <= 140) {
        if (isSearchSurfaceColor(cs.backgroundColor) || hasGradient) {
          el.style.setProperty('background-color', 'rgba(12, 16, 28, 0.72)', 'important');
          el.style.setProperty('background-image', 'none', 'important');
          el.style.setProperty('backdrop-filter', 'blur(10px)', 'important');
        }
        continue;
      }

      if (hasGradient) {
        el.style.setProperty('background-image', 'none', 'important');
        el.style.setProperty('background-color', 'transparent', 'important');
        el.style.setProperty('backdrop-filter', 'none', 'important');
        continue;
      }

      const isWideOrFlatBackdrop = rect.width > vw * 0.78 || (rect.width > 360 && radiusPx < 10);
      if (isWideOrFlatBackdrop || isSearchSurfaceColor(cs.backgroundColor)) {
        if (isSearchSurfaceColor(cs.backgroundColor) || cs.backdropFilter !== 'none') {
          el.style.setProperty('background-color', 'transparent', 'important');
          el.style.setProperty('background-image', 'none', 'important');
          el.style.setProperty('backdrop-filter', 'none', 'important');
        }
      }
    }
  }

  function startBackdropCleanupObserver() {
    const host = window.location.hostname;
    if (!/(^|\.)google\.|(^|\.)ya\.ru$|(^|\.)yandex\./i.test(host)) return;
    cleanSearchBackdropVeils();
    if (cleanupObserver) return;
    cleanupObserver = new MutationObserver(() => {
      clearTimeout(cleanupTimer);
      cleanupTimer = setTimeout(cleanSearchBackdropVeils, 120);
    });
    if (document.body) {
      cleanupObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributeFilter: ['class', 'hidden']
      });
    }
  }

  function unmountOverlay() {
    stopCanvasFallback();
    if (cleanupObserver) {
      cleanupObserver.disconnect();
      cleanupObserver = null;
    }
    clearTimeout(cleanupTimer);
    const root = document.getElementById(ROOT_ID);
    if (root) root.remove();
    const st = document.getElementById(STYLE_ID);
    if (st) st.remove();
  }

  function applyConfig(cfg) {
    currentConfig = { ...DEFAULT_CONFIG, ...(cfg || {}) };
    if (!currentConfig.enabled) {
      unmountOverlay();
      return;
    }

    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = buildSearchCss(window.location.hostname);
      (document.head || document.documentElement).appendChild(styleEl);
    }

    let root = document.getElementById(ROOT_ID);
    let scrim = root?.querySelector('.we-search-scrim');

    if (!root) {
      root = document.createElement('div');
      root.id = ROOT_ID;

      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.src = browser.runtime.getURL('stage-embed.html');

      scrim = document.createElement('div');
      scrim.className = 'we-search-scrim';

      root.append(iframe, scrim);
      // Mount directly on <html> so z-index: 0 sits behind <body> (z-index: 1)
      document.documentElement.appendChild(root);

      let embedReady = false;
      const onMsg = (ev) => {
        if (ev.source === iframe.contentWindow && ev.data?.type === 'we:embed-ready') {
          embedReady = true;
          window.removeEventListener('message', onMsg);
        }
      };
      window.addEventListener('message', onMsg);

      setTimeout(() => {
        if (!embedReady && document.getElementById(ROOT_ID) === root) {
          window.removeEventListener('message', onMsg);
          iframe.remove();
          startCanvasFallback(root, currentConfig.palette);
        }
      }, 1800);
    } else if (root.querySelector('canvas') && !root.querySelector('iframe')) {
      startCanvasFallback(root, currentConfig.palette);
    }

    if (scrim) {
      const alpha = Math.max(0.32, Math.min(0.92, Number(currentConfig.dimOpacity) || 0.68));
      scrim.style.background = `rgba(5, 8, 18, ${alpha.toFixed(2)})`;
    }
    startBackdropCleanupObserver();
  }

  async function init() {
    if (typeof browser === 'undefined' || !browser.storage?.local) return;
    const data = await browser.storage.local.get('searchWallpaperConfig');
    applyConfig(data.searchWallpaperConfig || DEFAULT_CONFIG);

    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.searchWallpaperConfig) {
        applyConfig(changes.searchWallpaperConfig.newValue || DEFAULT_CONFIG);
      }
    });
  }

  init().catch(() => {});
})();
