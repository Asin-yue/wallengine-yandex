(function () {
  const browser = globalThis.browser || globalThis.chrome;
  if (window !== window.top) return;
  if (window.__WALLENGINE_ADBLOCK_LOADED__) return;
  window.__WALLENGINE_ADBLOCK_LOADED__ = true;

  const STYLE_ID = 'wallengine-search-adblock-style';
  const HIDDEN_ATTR = 'data-we-ad-hidden';
  const DEFAULT_CFG = {
    hideSearchAds: true,
    blockNetworkAds: true,
    showBadge: true
  };

  let config = { ...DEFAULT_CFG };
  let observer = null;
  let scanTimer = null;
  let lastHref = location.href;
  let lastReportedCount = -1;

  const ADBLOCK_CSS = `
    [${HIDDEN_ATTR}="1"],
    .serp-adv,
    .serp-adv__item,
    .b-spec-adv,
    [class*="DirectBanner"],
    [class*="AdvBanner"],
    [class*="Organic_withAdvLabel"],
    [class*="Organic_withPromoOffer"],
    [data-fast-name="ad"],
    [data-adv-type],
    #tads,
    #tadsb,
    #tvcap,
    #bottomads,
    [data-text-ad],
    li.b_ad,
    .b_adTop,
    .b_adBottom,
    #ads,
    [data-testid="ad"],
    .results--ads {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden !important;
      pointer-events: none !important;
    }
  `;

  function isPromoBadgeText(raw) {
    const text = String(raw || '').trim().toLowerCase();
    if (!text || text.length > 32) return false;
    return (
      text === 'промо' ||
      text === 'promo' ||
      text === 'реклама' ||
      text === 'sponsored' ||
      text.startsWith('промо ') ||
      text.startsWith('promo ') ||
      text.endsWith(' промо') ||
      text.endsWith(' promo') ||
      text.startsWith('реклама ') ||
      text.startsWith('промо·') ||
      text.startsWith('промо •')
    );
  }

  function ensureStyle() {
    let st = document.getElementById(STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      st.textContent = ADBLOCK_CSS;
      (document.head || document.documentElement).appendChild(st);
    }
  }

  function removeStyleAndRestore() {
    const st = document.getElementById(STYLE_ID);
    if (st) st.remove();
    document.querySelectorAll(`[${HIDDEN_ATTR}="1"]`).forEach((el) => {
      el.removeAttribute(HIDDEN_ATTR);
    });
    lastReportedCount = -1;
    reportBadgeCount(0);
  }

  function reportBadgeCount(count) {
    const next = config.hideSearchAds && config.showBadge ? count : 0;
    if (next === lastReportedCount) return;
    lastReportedCount = next;
    try {
      browser.runtime?.sendMessage?.({
        type: 'we:adblock-badge',
        count: next,
        url: location.href
      })?.catch?.(() => {});
    } catch (_) {}
  }

  function findYandexCard(el) {
    if (!el) return null;
    return (
      el.closest('li.serp-item') ||
      el.closest('li[class*="serp-item"]') ||
      el.closest('li[data-cid]') ||
      el.closest('#search-result > li') ||
      el.closest('.serp-item') ||
      el.closest('[data-cid]')
    );
  }

  function markHidden(el) {
    if (!el || el.id === 'wallengine-search-root' || el.closest('#wallengine-search-root')) return;
    if (el.getAttribute(HIDDEN_ATTR) !== '1') {
      el.setAttribute(HIDDEN_ATTR, '1');
    }
  }

  function scanAndHideAds() {
    if (!config.hideSearchAds) return;
    ensureStyle();

    const host = location.hostname;
    const isYandex = /(^|\.)ya\.ru$|(^|\.)yandex\./i.test(host);
    const isGoogle = /(^|\.)google\./i.test(host);
    const isBing = /(^|\.)bing\.com$/i.test(host);

    if (isYandex) {
      // Strategy 1: SERP items containing AdvLabel or promo marker classes
      const items = document.querySelectorAll(
        'li.serp-item, li[class*="serp-item"], li[data-cid], #search-result > li, div[data-cid]'
      );
      items.forEach((card) => {
        if (card.getAttribute(HIDDEN_ATTR) === '1') return;
        if (
          card.classList.contains('Organic_withAdvLabel') ||
          card.classList.contains('Organic_withPromoOffer') ||
          card.querySelector('[class*="Organic_withAdvLabel"], [class*="Organic_withPromoOffer"], [data-adv-type], [data-fast-name="ad"]')
        ) {
          markHidden(card);
          return;
        }
        const labels = card.querySelectorAll('.AdvLabel, .OrganicAdvLabel, .AdvLabel-Text, [class*="AdvLabel"]');
        for (const lbl of labels) {
          if (isPromoBadgeText(lbl.textContent)) {
            markHidden(card);
            return;
          }
        }
      });

      // Strategy 2: Direct AdvLabel nodes anywhere on SERP
      document.querySelectorAll('.AdvLabel, .OrganicAdvLabel, .AdvLabel-Text, [class*="AdvLabel"]').forEach((lbl) => {
        if (isPromoBadgeText(lbl.textContent)) {
          const card = findYandexCard(lbl);
          if (card) markHidden(card);
        }
      });

      // Strategy 3: Obfuscated leaf badge text exact match ("Промо", "Promo", "Реклама")
      const root = document.querySelector('#search-result, main, .serp-list') || document.body;
      if (root) {
        const candidates = root.querySelectorAll('span, div, a');
        for (let i = 0; i < candidates.length; i++) {
          const el = candidates[i];
          if (el.children.length > 0) continue;
          const t = String(el.textContent || '').trim().toLowerCase();
          if (t === 'промо' || t === 'promo' || t === 'реклама') {
            const card = findYandexCard(el);
            if (card) markHidden(card);
          }
        }
      }
    } else if (isGoogle) {
      document.querySelectorAll('#tads, #tadsb, #tvcap, #bottomads, [data-text-ad], .uEierd').forEach(markHidden);
    } else if (isBing) {
      document.querySelectorAll('li.b_ad, .b_adTop, .b_adBottom').forEach(markHidden);
    }

    const totalHidden = document.querySelectorAll(`[${HIDDEN_ATTR}="1"]`).length;
    reportBadgeCount(totalHidden);
  }

  function scheduleScan(delay = 100) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        lastReportedCount = -1;
      }
      scanAndHideAds();
    }, delay);
  }

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver(() => {
      if (!config.hideSearchAds) return;
      scheduleScan(90);
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-promo', 'data-ad']
    });
  }

  function applyConfig(nextCfg) {
    config = { ...DEFAULT_CFG, ...(nextCfg || {}) };
    if (config.hideSearchAds) {
      ensureStyle();
      scanAndHideAds();
      setTimeout(scanAndHideAds, 350);
      setTimeout(scanAndHideAds, 1100);
      startObserver();
    } else {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      clearTimeout(scanTimer);
      removeStyleAndRestore();
    }
  }

  async function init() {
    if (typeof browser === 'undefined' || !browser.storage?.local) {
      applyConfig(DEFAULT_CFG);
      return;
    }
    const data = await browser.storage.local.get('searchAdblockConfig');
    applyConfig(data.searchAdblockConfig || DEFAULT_CFG);

    browser.storage.onChanged?.addListener((changes, area) => {
      if (area === 'local' && changes.searchAdblockConfig) {
        applyConfig(changes.searchAdblockConfig.newValue || DEFAULT_CFG);
      }
    });

    window.addEventListener('popstate', () => scheduleScan(180));
  }

  init().catch(() => {});
})();
