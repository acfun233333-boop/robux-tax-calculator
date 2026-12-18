(function () {
  const CURRENCIES = {
    USD: { sym: '$', rate: 1.0, dec: 2 },
    CNY: { sym: '¥', rate: 7.25, dec: 2 },
    JPY: { sym: '¥', rate: 154.0, dec: 0 },
    EUR: { sym: '€', rate: 0.92, dec: 2 },
    GBP: { sym: '£', rate: 0.79, dec: 2 },
    BRL: { sym: 'R$', rate: 5.8, dec: 2 },
    CAD: { sym: 'C$', rate: 1.39, dec: 2 }
  };

  const DEVEX_RATES = {
    standard2026: { rate: 0.0038, label: '$0.0038 / R$ (2026 Standard)' },
    us18: { rate: 0.0054, label: '$0.0054 / R$ (US 18+ Tier)' },
    legacy: { rate: 0.0035, label: '$0.0035 / R$ (Pre-Sep 2025)' }
  };

  const state = {
    mode: 'after',       // 'after' | 'reverse' | 'plsdonate'
    amount: 1000,
    devexTier: 'standard2026',
    currency: /^zh/i.test(document.documentElement.lang) ? 'CNY' : document.documentElement.lang === 'ja' ? 'JPY' : document.documentElement.lang === 'pt' ? 'BRL' : 'USD'
  };

  const $ = (id) => document.getElementById(id);
  const IS_ZH = /^zh/i.test(document.documentElement.lang || '');
  const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

  function calcReverse(target, keepRate) {
    if (target <= 0) return 0;
    let p = Math.ceil(target / keepRate);
    while (Math.floor(p * keepRate) < target) p++;
    return p;
  }

  function fmtMoney(usd, curKey) {
    const c = CURRENCIES[curKey] || CURRENCIES.USD;
    const val = usd * c.rate;
    return c.sym + val.toLocaleString('en-US', { minimumFractionDigits: c.dec, maximumFractionDigits: c.dec });
  }

  function compute() {
    const amt = Math.max(0, Math.floor(Number(state.amount) || 0));
    const tier = DEVEX_RATES[state.devexTier] || DEVEX_RATES.standard2026;
    let listed = amt, received = 0, tax = 0, keepPct = 70, taxPct = 30, mainVal = 0, mainKicker = '', subLine = '';

    if (state.mode === 'after') {
      listed = amt;
      received = Math.floor(amt * 0.7);
      tax = amt - received;
      keepPct = 70; taxPct = 30;
      mainVal = received;
      mainKicker = IS_ZH ? '扣除 30% 官方税后实际到手 (70%)' : 'You Receive After 30% Roblox Tax (70%)';
      subLine = IS_ZH ? ('标价：' + fmtInt(listed) + ' R$ · Roblox 扣税：-' + fmtInt(tax) + ' R$') : ('Listed: ' + fmtInt(listed) + ' R$ · Roblox 30% Fee: -' + fmtInt(tax) + ' R$');
    } else if (state.mode === 'reverse') {
      received = amt;
      listed = calcReverse(amt, 0.7);
      tax = listed - received;
      keepPct = 70; taxPct = 30;
      mainVal = listed;
      mainKicker = IS_ZH ? '游戏通行证 / 服装应设定标价（含 30% 税）' : 'Set Gamepass / Item Price To (Covers 30% Tax)';
      subLine = IS_ZH ? ('买家实付 ' + fmtInt(listed) + ' R$ · 扣税 -' + fmtInt(tax) + ' R$ · 你到手 ' + fmtInt(Math.floor(listed * 0.7)) + ' R$') : ('Buyer pays ' + fmtInt(listed) + ' R$ · Tax -' + fmtInt(tax) + ' R$ · You keep ' + fmtInt(Math.floor(listed * 0.7)) + ' R$');
    } else {
      listed = amt;
      received = Math.floor(amt * 0.6);
      tax = amt - received;
      keepPct = 60; taxPct = 40;
      const revPls = calcReverse(amt, 0.6);
      mainVal = received;
      mainKicker = IS_ZH ? 'PLS DONATE 摊位实收（扣 30% 官方 + 10% 游戏分成 = 60%）' : 'PLS DONATE Payout (60% After 30% Roblox + 10% Game Cut)';
      subLine = IS_ZH ? ('想在 PLS DONATE 实收 ' + fmtInt(amt) + ' R$，摊位通行证请定价 ' + fmtInt(revPls) + ' R$') : ('To receive ' + fmtInt(amt) + ' R$ in PLS DONATE, set stand price to ' + fmtInt(revPls) + ' R$');
    }

    const devexBasis = state.mode === 'reverse' ? received : received;
    const devexUsd = devexBasis * tier.rate;
    const devexListedUsd = amt * tier.rate;
    const minReq = 30000;
    const pctToMin = Math.min(100, (devexBasis / minReq) * 100);
    const remaining = Math.max(0, minReq - devexBasis);
    return { amt, listed, received, tax, keepPct, taxPct, mainVal, mainKicker, subLine, devexUsd, devexListedUsd, tier, pctToMin, remaining };
  }

  function updateUI() {
    const r = compute();
    if ($('resKicker')) $('resKicker').textContent = r.mainKicker;
    if ($('resMain')) $('resMain').textContent = fmtInt(r.mainVal) + ' R$';
    if ($('resSub')) $('resSub').textContent = r.subLine;
    if ($('statTax')) $('statTax').textContent = '-' + fmtInt(r.tax) + ' R$ (' + r.taxPct + '%)';
    if ($('statDevex')) $('statDevex').textContent = fmtMoney(r.devexUsd, state.currency) + (state.currency !== 'USD' ? ' (' + fmtMoney(r.devexUsd, 'USD') + ')' : '');
    if ($('statDevexRaw')) $('statDevexRaw').textContent = fmtMoney(r.devexListedUsd, state.currency) + ' @ ' + r.tier.rate;
    if ($('statReversePls')) {
      const need70 = calcReverse(r.amt, 0.7);
      const need60 = calcReverse(r.amt, 0.6);
      $('statReversePls').textContent = fmtInt(need70) + ' R$ (70%) / ' + fmtInt(need60) + ' R$ (60%)';
    }
    if ($('devexProgFill')) $('devexProgFill').style.width = r.pctToMin.toFixed(1) + '%';
    if ($('devexProgText')) {
      $('devexProgText').textContent = r.remaining === 0
        ? (IS_ZH ? '已达标！≥ 30,000 创作收益 Robux（约 ' + fmtMoney(r.devexUsd, 'USD') + ' USD）' : 'Eligible! ≥ 30,000 Earned Robux (' + fmtMoney(r.devexUsd, 'USD') + ' USD)')
        : (IS_ZH ? r.pctToMin.toFixed(1) + '%（距 30,000 DevEx 提现门槛还差 ' + fmtInt(r.remaining) + ' R$）' : r.pctToMin.toFixed(1) + '% (' + fmtInt(r.remaining) + ' R$ more to 30,000 DevEx min)');
    }

    document.querySelectorAll('.mode-tab').forEach(b => b.classList.toggle('active', b.dataset.mode === state.mode));
    document.querySelectorAll('.rate-btn').forEach(b => b.classList.toggle('active', b.dataset.rate === state.devexTier));
    if ($('currencySelect')) $('currencySelect').value = state.currency;
  }

  function showToast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    clearTimeout(t._t);
    t._t = setTimeout(() => { t.textContent = ''; }, 2600);
  }

  function init() {
    const q = new URLSearchParams(location.search);
    if (q.get('amount') && Number(q.get('amount')) >= 0) state.amount = Math.floor(Number(q.get('amount')));
    if (['after', 'reverse', 'plsdonate'].includes(q.get('mode'))) state.mode = q.get('mode');
    if (DEVEX_RATES[q.get('rate')]) state.devexTier = q.get('rate');
    if (CURRENCIES[q.get('cur')]) state.currency = q.get('cur');

    const inp = $('robuxInput');
    if (inp) {
      inp.value = String(state.amount);
      inp.addEventListener('input', (e) => {
        state.amount = Math.max(0, Math.floor(Number(e.target.value) || 0));
        updateUI();
      });
    }
    document.querySelectorAll('.mode-tab').forEach(b => b.addEventListener('click', () => { state.mode = b.dataset.mode; updateUI(); }));
    document.querySelectorAll('.rate-btn').forEach(b => b.addEventListener('click', () => { state.devexTier = b.dataset.rate; updateUI(); }));
    document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => {
      state.amount = Number(b.dataset.preset);
      if (inp) inp.value = String(state.amount);
      updateUI();
    }));
    if ($('currencySelect')) {
      $('currencySelect').addEventListener('change', (e) => { state.currency = e.target.value; updateUI(); });
    }
    if ($('copyBtn')) {
      $('copyBtn').addEventListener('click', async () => {
        const r = compute();
        const txt = 'Robux Calculator (' + state.mode.toUpperCase() + '): Listed ' + fmtInt(r.listed) + ' R$ -> Keep ' + fmtInt(r.received) + ' R$ (Tax -' + fmtInt(r.tax) + ' R$) | DevEx @ ' + r.tier.rate + ': ' + fmtMoney(r.devexUsd, 'USD') + ' USD';
        try { await navigator.clipboard.writeText(txt); showToast(IS_ZH ? '已复制税率与 DevEx 计算结果！' : 'Copied calculation summary!'); } catch { showToast(txt); }
      });
    }
    if ($('shareBtn')) {
      $('shareBtn').addEventListener('click', async () => {
        const u = new URL(location.href);
        u.search = '';
        u.searchParams.set('amount', String(state.amount));
        u.searchParams.set('mode', state.mode);
        u.searchParams.set('rate', state.devexTier);
        u.searchParams.set('cur', state.currency);
        try { await navigator.clipboard.writeText(u.href); showToast(IS_ZH ? '已复制可分享链接！' : 'Copied shareable link!'); } catch { showToast(u.href); }
      });
    }
    updateUI();
  }
  document.addEventListener('DOMContentLoaded', init);
})();
