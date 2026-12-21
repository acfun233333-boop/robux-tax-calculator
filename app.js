(function () {
  const MAX_AMOUNT = 1000000000000;
  const MAX_PRICE = 2000000000000; // Covers rev60(MAX_AMOUNT) = 1,666,666,666,667 so calcKeep(calcReverse(t)) == t for all t <= MAX_AMOUNT
  const DEVEX_MIN = 30000;
  const freezeMap = (obj) => {
    const m = Object.create(null);
    for (const k of Object.keys(obj)) m[k] = Object.freeze(obj[k]);
    return Object.freeze(m);
  };

  // Single source of truth: exact integer fx100 (fx * 100) and bp (rate * 10,000)
  const CURRENCIES = freezeMap({
    USD: { sym: '$', fx100: 100, rate: 1.0, dec: 2 },
    CNY: { sym: '¥', fx100: 725, rate: 7.25, dec: 2 },
    JPY: { sym: '¥', fx100: 15400, rate: 154.0, dec: 0 },
    EUR: { sym: '€', fx100: 92, rate: 0.92, dec: 2 },
    GBP: { sym: '£', fx100: 79, rate: 0.79, dec: 2 },
    BRL: { sym: 'R$', fx100: 580, rate: 5.8, dec: 2 },
    CAD: { sym: 'C$', fx100: 139, rate: 1.39, dec: 2 }
  });
  const DEVEX_RATES = freezeMap({
    standard2026: { bp: 38, rate: 0.0038, label: '$0.0038 / R$ (2026 Standard)' },
    us18: { bp: 54, rate: 0.0054, label: '$0.0054 / R$ (US 18+ Tier)' },
    legacy: { bp: 35, rate: 0.0035, label: '$0.0035 / R$ (Pre-Sep 2025)' }
  });
  const MODES = freezeMap({
    after: { keepPct: 70, taxPct: 30, zh: '扣除 30% 官方税后实际到手 (70%)', en: 'You Receive After 30% Roblox Tax (70%)' },
    reverse: { keepPct: 70, taxPct: 30, zh: '游戏通行证 / 服装应设定标价（含 30% 税）', en: 'Set Gamepass / Item Price To (Covers 30% Tax)' },
    plsdonate: { keepPct: 60, taxPct: 40, zh: 'PLS DONATE 摊位实收（扣 30% 官方 + 10% 游戏分成 = 60%）', en: 'PLS DONATE Payout (60% After 30% Roblox + 10% Game Cut)' }
  });

  const SHARE_RE = /download|share|copy|png|export|certificate|challenge|导出|下载|分享|复制|证书/;
  const FIELD_RE = /^(INPUT|SELECT|TEXTAREA)$/;
  const GH_SITE_RE = /github\.io\/([^\/?#]+)/;
  const DOM_IDS = ['resKicker', 'resSub', 'statTax', 'statDevex', 'statDevexRaw', 'statReversePls', 'devexProgFill', 'devexProgText', 'currencySelect', 'toast', 'copyBtn', 'shareBtn'];

  function sanitizeAmount(raw, cap) {
    const limit = cap === undefined ? MAX_AMOUNT : cap;
    if (typeof raw === 'number') {
      if (raw <= 0 || !Number.isFinite(raw)) return 0;
      return raw >= limit ? limit : Math.floor(raw);
    }
    if (raw === null || raw === undefined || raw === '' || (typeof raw === 'string' && raw.trim() === '')) return 0;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n >= limit ? limit : Math.floor(n);
  }

  // Exact O(1) integer math: floor(p * num / den) (exact for all p <= 2*10^12, p*n <= 2*10^13 < 2^53)
  function calcKeep(price, num, den) {
    const p = sanitizeAmount(price, MAX_PRICE);
    if (!p) return 0;
    const d = den === undefined ? (num === 0.6 ? 5 : 10) : den;
    const n = den === undefined ? (num === 0.6 ? 3 : 7) : num;
    if (!(n > 0 && d > 0 && n <= d && (n | 0) === n && (d | 0) === d)) return 0;
    return d <= 100 ? Math.floor((p * n) / d) : Math.floor(p / d) * n + Math.floor(((p % d) * n) / d);
  }

  // Exact O(1) closed-form inverse: min p >= 0 with floor(p * num / den) >= target
  function calcReverse(target, num, den) {
    const t = sanitizeAmount(target, MAX_AMOUNT);
    if (!t) return 0;
    const d = den === undefined ? (num === 0.6 ? 5 : 10) : den;
    const n = den === undefined ? (num === 0.6 ? 3 : 7) : num;
    if (!(n > 0 && d > 0 && n <= d && (n | 0) === n && (d | 0) === d)) return 0;
    return d <= 100 ? Math.floor((t * d + n - 1) / n) : Math.floor(t / n) * d + Math.floor(((t % n) * d + n - 1) / n);
  }

  // Zero-ICU fast integer thousands formatter
  function fmtInt(n) {
    if (!Number.isFinite(n)) return '0';
    const neg = n < 0;
    const v = Math.round(neg ? -n : n);
    if (!v) return '0';
    if (v < 1000) return neg ? '-' + v : '' + v;
    const s = '' + v;
    if (s.indexOf('e') !== -1) return neg ? '-' + s : s;
    let i = s.length % 3 || 3;
    let out = neg ? '-' + s.slice(0, i) : s.slice(0, i);
    for (; i < s.length; i += 3) out += ',' + s.slice(i, i + 3);
    return out;
  }

  // Exact integer-scaled DevEx payout in minor currency units (half-up)
  function calcDevexMinor(robux, tierKey, curKey) {
    const amt = sanitizeAmount(robux);
    const tier = DEVEX_RATES[tierKey] || DEVEX_RATES.standard2026;
    const cur = CURRENCIES[curKey] || CURRENCIES.USD;
    const k = tier.bp * cur.fx100;
    const d = cur.dec === 0 ? 1000000 : 10000;
    const q = Math.floor(amt / d);
    return q * k + Math.floor(((amt - q * d) * k + d / 2) / d);
  }

  function fmtMinor(minor, cur) {
    if (cur.dec === 0) return cur.sym + fmtInt(minor);
    const whole = Math.floor(minor / 100);
    const frac = minor - whole * 100;
    return cur.sym + fmtInt(whole) + (frac < 10 ? '.0' : '.') + frac;
  }

  function fmtDevex(robux, tierKey, curKey) {
    const cur = CURRENCIES[curKey] || CURRENCIES.USD;
    return fmtMinor(calcDevexMinor(robux, tierKey, curKey), cur);
  }

  function fmtMoney(usd, curKey) {
    const c = CURRENCIES[curKey] || CURRENCIES.USD;
    if (!Number.isFinite(usd)) return c.sym + (c.dec ? '0.00' : '0');
    const neg = usd < 0;
    const abs = (neg ? -usd : usd) * c.rate;
    const minor = c.dec === 0 ? Math.floor(abs + 0.5 + 1e-12) : Math.floor(abs * 100 + 0.5 + 1e-9);
    return (neg && minor > 0 ? '-' : '') + fmtMinor(minor, c);
  }

  function defaultCurrency(lang) {
    const l = String(lang || '');
    return /^zh/i.test(l) ? 'CNY' : /^ja/i.test(l) ? 'JPY' : /^pt/i.test(l) ? 'BRL' : 'USD';
  }

  function parseQuery(search, lang) {
    const out = { mode: 'after', amount: 1000, devexTier: 'standard2026', currency: defaultCurrency(lang) };
    if (!search) return out;
    const q = new URLSearchParams(search);
    const raw = q.get('amount');
    if (raw !== null && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) out.amount = sanitizeAmount(n);
    }
    const mode = q.get('mode'), rate = q.get('rate'), cur = q.get('cur');
    if (mode && MODES[mode]) out.mode = mode;
    if (rate && DEVEX_RATES[rate]) out.devexTier = rate;
    if (cur && CURRENCIES[cur]) out.currency = cur;
    return out;
  }

  function compute(inputState, isZh) {
    const s = inputState || {};
    const mode = MODES[s.mode] ? s.mode : 'after';
    const meta = MODES[mode];
    const amt = sanitizeAmount(s.amount);
    const tierKey = DEVEX_RATES[s.devexTier] ? s.devexTier : 'standard2026';
    const curKey = CURRENCIES[s.currency] ? s.currency : 'USD';
    const tier = DEVEX_RATES[tierKey];
    const zh = Boolean(isZh);
    const need70 = Math.floor((amt * 10 + 6) / 7);
    const need60 = Math.floor((amt * 5 + 2) / 3);

    const listed = mode === 'reverse' ? need70 : amt;
    const received = mode === 'reverse' ? amt : (mode === 'plsdonate' ? Math.floor((amt * 3) / 5) : Math.floor((amt * 7) / 10));
    const tax = listed - received;
    const mainVal = mode === 'reverse' ? listed : received;
    const mainKicker = zh ? meta.zh : meta.en;

    const subLine = mode === 'after'
      ? (zh ? '标价：' + fmtInt(listed) + ' R$ · Roblox 扣税：-' + fmtInt(tax) + ' R$' : 'Listed: ' + fmtInt(listed) + ' R$ · Roblox 30% Fee: -' + fmtInt(tax) + ' R$')
      : mode === 'reverse'
        ? (zh ? '买家实付 ' + fmtInt(listed) + ' R$ · 扣税 -' + fmtInt(tax) + ' R$ · 你到手 ' + fmtInt(received) + ' R$' : 'Buyer pays ' + fmtInt(listed) + ' R$ · Tax -' + fmtInt(tax) + ' R$ · You keep ' + fmtInt(received) + ' R$')
        : (zh ? '想在 PLS DONATE 实收 ' + fmtInt(amt) + ' R$，摊位通行证请定价 ' + fmtInt(need60) + ' R$' : 'To receive ' + fmtInt(amt) + ' R$ in PLS DONATE, set stand price to ' + fmtInt(need60) + ' R$');

    const devexUsd = (received * tier.bp) / 10000;
    const devexListedUsd = (amt * tier.bp) / 10000;
    const remaining = received >= DEVEX_MIN ? 0 : DEVEX_MIN - received;
    // Floor tenths when ineligible so 29,985..29,999 R$ never falsely displays 100.0%
    const pctTenths = remaining === 0 ? 1000 : Math.floor((received * 1000) / DEVEX_MIN);
    const pctToMin = pctTenths / 10;
    const pctStr = Math.floor(pctTenths / 10) + '.' + (pctTenths % 10) + '%';
    const devexFormatted = fmtDevex(received, tierKey, curKey);
    const devexUsdFormatted = curKey === 'USD' ? devexFormatted : fmtDevex(received, tierKey, 'USD');
    const devexRawFormatted = fmtDevex(amt, tierKey, curKey);

    return {
      mode, amt, listed, received, tax, keepPct: meta.keepPct, taxPct: meta.taxPct, mainVal, mainKicker, subLine,
      need70, need60, devexUsd, devexListedUsd, devexFormatted, devexUsdFormatted, devexRawFormatted,
      tier, tierKey, curKey, pctToMin, pctStr, remaining
    };
  }

  function formatCopySummary(r) {
    return 'Robux Calculator (' + r.mode.toUpperCase() + '): Listed ' + fmtInt(r.listed) +
      ' R$ -> Keep ' + fmtInt(r.received) + ' R$ (Tax -' + fmtInt(r.tax) +
      ' R$) | DevEx @ ' + r.tier.rate + ': ' + r.devexUsdFormatted + ' USD';
  }

  function buildShareUrl(href, s) {
    const u = new URL(href);
    u.search = '';
    u.searchParams.set('amount', String(sanitizeAmount(s.amount)));
    u.searchParams.set('mode', MODES[s.mode] ? s.mode : 'after');
    u.searchParams.set('rate', DEVEX_RATES[s.devexTier] ? s.devexTier : 'standard2026');
    u.searchParams.set('cur', CURRENCIES[s.currency] ? s.currency : 'USD');
    return u.href;
  }

  function createUI(doc, win) {
    const inp = doc.getElementById('robuxInput'), resMain = doc.getElementById('resMain');
    if (!inp && !resMain) return null;

    const lang = (doc.documentElement && doc.documentElement.lang) || '';
    const isZh = /^zh/i.test(lang);
    const state = parseQuery(win.location ? win.location.search : '', lang);
    const el = { inp, resMain, modeTabs: Array.from(doc.querySelectorAll('.mode-tab')), rateBtns: Array.from(doc.querySelectorAll('.rate-btn')), presets: Array.from(doc.querySelectorAll('[data-preset]')) };
    for (let i = 0; i < DOM_IDS.length; i++) el[DOM_IDS[i]] = doc.getElementById(DOM_IDS[i]);
    const curOpts = el.currencySelect && el.currencySelect.options ? new Set(Array.from(el.currencySelect.options, (o) => o.value)) : null;
    const prev = Object.create(null);

    const setText = (key, node, val) => { if (node && prev[key] !== val) { prev[key] = val; node.textContent = val; } };
    const syncActive = (key, nodes, attr, activeVal) => {
      if (prev[key] === activeVal) return;
      prev[key] = activeVal;
      for (let i = 0; i < nodes.length; i++) nodes[i].classList.toggle('active', nodes[i].dataset[attr] === activeVal);
    };

    function updateUI() {
      const r = compute(state, isZh);
      setText('kicker', el.resKicker, r.mainKicker);
      setText('main', el.resMain, fmtInt(r.mainVal) + ' R$');
      setText('sub', el.resSub, r.subLine);
      setText('tax', el.statTax, '-' + fmtInt(r.tax) + ' R$ (' + r.taxPct + '%)');
      setText('devex', el.statDevex, r.devexFormatted + (r.curKey !== 'USD' ? ' (' + r.devexUsdFormatted + ')' : ''));
      setText('raw', el.statDevexRaw, r.devexRawFormatted + ' @ ' + r.tier.rate);
      setText('rev', el.statReversePls, fmtInt(r.need70) + ' R$ (70%) / ' + fmtInt(r.need60) + ' R$ (60%)');

      const widthStr = r.pctStr;
      if (el.devexProgFill && prev.width !== widthStr) { prev.width = widthStr; el.devexProgFill.style.width = widthStr; }
      setText('prog', el.devexProgText, r.remaining === 0
        ? (isZh ? '已达标！≥ 30,000 创作收益 Robux（约 ' + r.devexUsdFormatted + ' USD）' : 'Eligible! ≥ 30,000 Earned Robux (' + r.devexUsdFormatted + ' USD)')
        : (isZh ? widthStr + '（距 30,000 DevEx 提现门槛还差 ' + fmtInt(r.remaining) + ' R$）' : widthStr + ' (' + fmtInt(r.remaining) + ' R$ more to 30,000 DevEx min)'));

      syncActive('mode', el.modeTabs, 'mode', r.mode);
      syncActive('tier', el.rateBtns, 'rate', r.tierKey);
      if (el.currencySelect && prev.cur !== r.curKey) {
        prev.cur = r.curKey;
        if (!curOpts || curOpts.has(r.curKey)) el.currencySelect.value = r.curKey;
      }
      return r;
    }

    const showToast = (msg) => {
      if (!el.toast) return;
      el.toast.textContent = msg;
      clearTimeout(el.toast._t);
      el.toast._t = setTimeout(() => { el.toast.textContent = ''; }, 2600);
    };
    const bindCopy = (btn, getText, zhMsg, enMsg) => btn && btn.addEventListener('click', async () => {
      const txt = getText();
      try { await win.navigator.clipboard.writeText(txt); showToast(isZh ? zhMsg : enMsg); } catch { showToast(txt); }
    });

    if (el.inp) {
      el.inp.value = String(state.amount);
      el.inp.addEventListener('input', (e) => { state.amount = sanitizeAmount(e.target.value); updateUI(); });
    }
    el.modeTabs.forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; updateUI(); }));
    el.rateBtns.forEach((b) => b.addEventListener('click', () => { state.devexTier = b.dataset.rate; updateUI(); }));
    el.presets.forEach((b) => b.addEventListener('click', () => {
      state.amount = sanitizeAmount(b.dataset.preset);
      if (el.inp) el.inp.value = String(state.amount);
      updateUI();
    }));
    if (el.currencySelect) el.currencySelect.addEventListener('change', (e) => { state.currency = e.target.value; updateUI(); });
    bindCopy(el.copyBtn, () => formatCopySummary(compute(state, isZh)), '已复制税率与 DevEx 计算结果！', 'Copied calculation summary!');
    bindCopy(el.shareBtn, () => buildShareUrl(win.location.href, state), '已复制可分享链接！', 'Copied shareable link!');
    updateUI();
    return { state, updateUI };
  }

  function bindMatrixGa(doc, win) {
    if (!win || !doc || win.__matrixGaBound) return;
    win.__matrixGaBound = true;
    const slug = (win.location && win.location.pathname.split('/').filter(Boolean)[0]) || 'root';
    let lastTs = 0;
    const send = (name, params) => {
      try { if (typeof win.gtag === 'function') win.gtag('event', name, Object.assign({ site_slug: slug }, params)); } catch {}
    };
    const sendThrottled = (label) => {
      const now = Date.now();
      if (now - lastTs > 4000) { lastTs = now; send('tool_use', { action_label: label.slice(0, 60) }); }
    };
    doc.addEventListener('click', (e) => {
      const t = e.target;
      const a = t && t.closest ? t.closest('a[href]') : null;
      if (a) {
        const href = a.getAttribute('href') || '';
        if (a.hasAttribute('data-matrix-link') || (href.includes('acfun233333-boop.github.io/') && !href.includes('/' + slug + '/'))) {
          const m = GH_SITE_RE.exec(href);
          send('matrix_cross_click', { target_site: m ? m[1] : href, link_text: (a.textContent || '').trim().slice(0, 60) });
        }
        return;
      }
      const btn = t && t.closest ? t.closest('button, [role="button"]') : null;
      if (!btn) return;
      const raw = (btn.id || btn.textContent || '').trim();
      const lower = ((btn.id || '') + ' ' + (btn.textContent || '')).toLowerCase();
      if (SHARE_RE.test(lower)) send('share_or_download', { action_label: raw.slice(0, 60) });
      else sendThrottled(raw);
    }, { passive: true });
    doc.addEventListener('change', (e) => {
      const el = e.target;
      if (el && FIELD_RE.test(el.tagName)) sendThrottled(el.id || el.name || el.tagName);
    }, { passive: true });
  }

  const api = {
    MAX_AMOUNT, MAX_PRICE, DEVEX_MIN, CURRENCIES, DEVEX_RATES, MODES,
    sanitizeAmount, calcKeep, calcReverse, calcDevexMinor,
    fmtInt, fmtDevex, fmtMoney, defaultCurrency, parseQuery,
    compute, formatCopySummary, buildShareUrl, createUI, bindMatrixGa
  };
  if (typeof globalThis !== 'undefined') globalThis.RobuxTaxCalc = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    bindMatrixGa(document, window);
    const boot = () => createUI(document, window);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
