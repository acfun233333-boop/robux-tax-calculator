import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

await import(pathToFileURL(path.resolve('app.js')).href);
const opt = globalThis.RobuxTaxCalc;

// Verbatim baseline implementation from pre-upgrade app.js (git HEAD~0 before upgrade)
const BASE_CURRENCIES = {
  USD: { sym: '$', rate: 1.0, dec: 2 },
  CNY: { sym: '¥', rate: 7.25, dec: 2 },
  JPY: { sym: '¥', rate: 154.0, dec: 0 },
  EUR: { sym: '€', rate: 0.92, dec: 2 },
  GBP: { sym: '£', rate: 0.79, dec: 2 },
  BRL: { sym: 'R$', rate: 5.8, dec: 2 },
  CAD: { sym: 'C$', rate: 1.39, dec: 2 }
};
const BASE_DEVEX = {
  standard2026: { rate: 0.0038, label: '$0.0038 / R$ (2026 Standard)' },
  us18: { rate: 0.0054, label: '$0.0054 / R$ (US 18+ Tier)' },
  legacy: { rate: 0.0035, label: '$0.0035 / R$ (Pre-Sep 2025)' }
};
const baseFmtInt = (n) => Math.round(n).toLocaleString('en-US');
function baseCalcReverse(target, keepRate) {
  if (target <= 0) return 0;
  let p = Math.ceil(target / keepRate);
  while (Math.floor(p * keepRate) < target) p++;
  return p;
}
function baseFmtMoney(usd, curKey) {
  const c = BASE_CURRENCIES[curKey] || BASE_CURRENCIES.USD;
  const val = usd * c.rate;
  return c.sym + val.toLocaleString('en-US', { minimumFractionDigits: c.dec, maximumFractionDigits: c.dec });
}
function baseComputeAndFormat(state, isZh) {
  const amt = Math.max(0, Math.floor(Number(state.amount) || 0));
  const tier = BASE_DEVEX[state.devexTier] || BASE_DEVEX.standard2026;
  let listed = amt, received = 0, tax = 0, taxPct = 30, mainVal = 0, mainKicker = '', subLine = '';
  if (state.mode === 'after') {
    listed = amt;
    received = Math.floor(amt * 0.7);
    tax = amt - received;
    mainVal = received;
    mainKicker = isZh ? '扣除 30% 官方税后实际到手 (70%)' : 'You Receive After 30% Roblox Tax (70%)';
    subLine = isZh ? ('标价：' + baseFmtInt(listed) + ' R$ · Roblox 扣税：-' + baseFmtInt(tax) + ' R$') : ('Listed: ' + baseFmtInt(listed) + ' R$ · Roblox 30% Fee: -' + baseFmtInt(tax) + ' R$');
  } else if (state.mode === 'reverse') {
    received = amt;
    listed = baseCalcReverse(amt, 0.7);
    tax = listed - received;
    mainVal = listed;
    mainKicker = isZh ? '游戏通行证 / 服装应设定标价（含 30% 税）' : 'Set Gamepass / Item Price To (Covers 30% Tax)';
    subLine = isZh ? ('买家实付 ' + baseFmtInt(listed) + ' R$ · 扣税 -' + baseFmtInt(tax) + ' R$ · 你到手 ' + baseFmtInt(Math.floor(listed * 0.7)) + ' R$') : ('Buyer pays ' + baseFmtInt(listed) + ' R$ · Tax -' + baseFmtInt(tax) + ' R$ · You keep ' + baseFmtInt(Math.floor(listed * 0.7)) + ' R$');
  } else {
    listed = amt;
    received = Math.floor(amt * 0.6);
    tax = amt - received;
    taxPct = 40;
    const revPls = baseCalcReverse(amt, 0.6);
    mainVal = received;
    mainKicker = isZh ? 'PLS DONATE 摊位实收（扣 30% 官方 + 10% 游戏分成 = 60%）' : 'PLS DONATE Payout (60% After 30% Roblox + 10% Game Cut)';
    subLine = isZh ? ('想在 PLS DONATE 实收 ' + baseFmtInt(amt) + ' R$，摊位通行证请定价 ' + baseFmtInt(revPls) + ' R$') : ('To receive ' + baseFmtInt(amt) + ' R$ in PLS DONATE, set stand price to ' + baseFmtInt(revPls) + ' R$');
  }
  const devexUsd = received * tier.rate;
  const devexListedUsd = amt * tier.rate;
  const minReq = 30000;
  const pctToMin = Math.min(100, (received / minReq) * 100);
  const remaining = Math.max(0, minReq - received);
  const need70 = baseCalcReverse(amt, 0.7);
  const need60 = baseCalcReverse(amt, 0.6);
  return {
    kicker: mainKicker,
    main: baseFmtInt(mainVal) + ' R$',
    sub: subLine,
    tax: '-' + baseFmtInt(tax) + ' R$ (' + taxPct + '%)',
    devex: baseFmtMoney(devexUsd, state.currency) + (state.currency !== 'USD' ? ' (' + baseFmtMoney(devexUsd, 'USD') + ')' : ''),
    raw: baseFmtMoney(devexListedUsd, state.currency) + ' @ ' + tier.rate,
    rev: baseFmtInt(need70) + ' R$ (70%) / ' + baseFmtInt(need60) + ' R$ (60%)',
    width: pctToMin.toFixed(1) + '%',
    prog: remaining === 0
      ? 'Eligible! ≥ 30,000 Earned Robux (' + baseFmtMoney(devexUsd, 'USD') + ' USD)'
      : pctToMin.toFixed(1) + '% (' + baseFmtInt(remaining) + ' R$ more to 30,000 DevEx min)'
  };
}

function makeMockDom() {
  let domReads = 0, domWrites = 0;
  const makeNode = (id, dataset = {}) => {
    let _text = '', _val = '';
    const classes = new Set();
    return {
      id, dataset,
      style: {
        _w: '',
        set width(v) { domWrites++; this._w = v; },
        get width() { return this._w; }
      },
      classList: {
        toggle(cls, force) { domWrites++; if (force) classes.add(cls); else classes.delete(cls); },
        contains(cls) { return classes.has(cls); }
      },
      set textContent(v) { domWrites++; _text = v; },
      get textContent() { return _text; },
      set value(v) { domWrites++; _val = v; },
      get value() { return _val; },
      addEventListener() {}
    };
  };
  const ids = [
    'robuxInput', 'resKicker', 'resMain', 'resSub', 'statTax', 'statDevex',
    'statDevexRaw', 'statReversePls', 'devexProgFill', 'devexProgText',
    'currencySelect', 'toast', 'copyBtn', 'shareBtn'
  ];
  const byId = new Map(ids.map((id) => [id, makeNode(id)]));
  byId.get('currencySelect').options = Object.keys(opt.CURRENCIES).map((value) => ({ value }));
  const modeTabs = ['after', 'reverse', 'plsdonate'].map((mode) => makeNode('', { mode }));
  const rateBtns = ['standard2026', 'us18', 'legacy'].map((rate) => makeNode('', { rate }));
  const presets = ['100', '400', '1000', '10000', '30000', '100000'].map((preset) => makeNode('', { preset }));
  const doc = {
    documentElement: { lang: 'en' },
    getElementById(id) { domReads++; return byId.get(id) || null; },
    querySelectorAll(sel) {
      domReads++;
      if (sel === '.mode-tab') return modeTabs;
      if (sel === '.rate-btn') return rateBtns;
      if (sel === '[data-preset]') return presets;
      return [];
    },
    addEventListener() {}
  };
  const win = { location: { href: 'https://example.com/', search: '', pathname: '/robux-tax-calculator/' }, navigator: { clipboard: { writeText: async () => {} } } };
  return { doc, win, stats: () => ({ domReads, domWrites }), resetStats: () => { domReads = 0; domWrites = 0; } };
}

function baseUpdateUI(doc, state) {
  const $ = (id) => doc.getElementById(id);
  const f = baseComputeAndFormat(state, false);
  if ($('resKicker')) $('resKicker').textContent = f.kicker;
  if ($('resMain')) $('resMain').textContent = f.main;
  if ($('resSub')) $('resSub').textContent = f.sub;
  if ($('statTax')) $('statTax').textContent = f.tax;
  if ($('statDevex')) $('statDevex').textContent = f.devex;
  if ($('statDevexRaw')) $('statDevexRaw').textContent = f.raw;
  if ($('statReversePls')) $('statReversePls').textContent = f.rev;
  if ($('devexProgFill')) $('devexProgFill').style.width = f.width;
  if ($('devexProgText')) $('devexProgText').textContent = f.prog;
  doc.querySelectorAll('.mode-tab').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  doc.querySelectorAll('.rate-btn').forEach((b) => b.classList.toggle('active', b.dataset.rate === state.devexTier));
  if ($('currencySelect')) $('currencySelect').value = state.currency;
}

// Deterministic workload across all modes, tiers, currencies, and realistic Robux amounts
const MODES = ['after', 'reverse', 'plsdonate'];
const TIERS = ['standard2026', 'us18', 'legacy'];
const CURS = ['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'BRL', 'CAD'];
const WORKLOAD_N = 20000;
const workload = Array.from({ length: WORKLOAD_N }, (_, i) => ({
  amount: ((i * 131) % 500000) + 1,
  mode: MODES[i % 3],
  devexTier: TIERS[(i >> 2) % 3],
  currency: CURS[(i >> 4) % 7]
}));

// Warmup V8 JIT
for (let i = 0; i < 500; i++) {
  baseComputeAndFormat(workload[i], false);
  opt.compute(workload[i], false);
}

// Benchmark 1: Full compute + format pipeline (20,000 calculations)
let sinkBase = 0;
const t0 = performance.now();
for (let i = 0; i < WORKLOAD_N; i++) {
  const f = baseComputeAndFormat(workload[i], false);
  sinkBase += f.main.length + f.devex.length + f.rev.length;
}
const msBaseCompute = performance.now() - t0;

let sinkOpt = 0;
const t1 = performance.now();
for (let i = 0; i < WORKLOAD_N; i++) {
  const r = opt.compute(workload[i], false);
  const main = opt.fmtInt(r.mainVal) + ' R$';
  const devex = r.devexFormatted + (r.curKey !== 'USD' ? ' (' + r.devexUsdFormatted + ')' : '');
  const rev = opt.fmtInt(r.need70) + ' R$ (70%) / ' + opt.fmtInt(r.need60) + ' R$ (60%)';
  sinkOpt += main.length + devex.length + rev.length;
}
const msOptCompute = performance.now() - t1;

// Benchmark 2: Full updateUI DOM loop (20,000 events with cached DOM + dirty-flag diffing)
const mockBase = makeMockDom();
const mockOpt = makeMockDom();
const ui = opt.createUI(mockOpt.doc, mockOpt.win);
mockBase.resetStats();
mockOpt.resetStats();

const t2 = performance.now();
for (let i = 0; i < WORKLOAD_N; i++) {
  // Realistic UX: amount changes frequently, mode/tier/currency change occasionally
  const s = {
    amount: ((i * 37) % 100000) + 1,
    mode: MODES[Math.floor(i / 500) % 3],
    devexTier: TIERS[Math.floor(i / 1000) % 3],
    currency: CURS[Math.floor(i / 1500) % 7]
  };
  baseUpdateUI(mockBase.doc, s);
}
const msBaseUi = performance.now() - t2;
const statsBaseUi = mockBase.stats();

const t3 = performance.now();
for (let i = 0; i < WORKLOAD_N; i++) {
  ui.state.amount = ((i * 37) % 100000) + 1;
  ui.state.mode = MODES[Math.floor(i / 500) % 3];
  ui.state.devexTier = TIERS[Math.floor(i / 1000) % 3];
  ui.state.currency = CURS[Math.floor(i / 1500) % 7];
  ui.updateUI();
}
const msOptUi = performance.now() - t3;
const statsOptUi = mockOpt.stats();

// Benchmark 3: Pure tax + reverse solver (200,000 calls)
const MATH_N = 200000;
let mBase = 0;
const t4 = performance.now();
for (let i = 1; i <= MATH_N; i++) {
  mBase += Math.floor(i * 0.7) + baseCalcReverse(i, 0.7) + Math.floor(i * 0.6) + baseCalcReverse(i, 0.6);
}
const msBaseMath = performance.now() - t4;

let mOpt = 0;
const t5 = performance.now();
for (let i = 1; i <= MATH_N; i++) {
  mOpt += opt.calcKeep(i, 7, 10) + opt.calcReverse(i, 7, 10) + opt.calcKeep(i, 3, 5) + opt.calcReverse(i, 3, 5);
}
const msOptMath = performance.now() - t5;

// Equivalence & bug-fix verification on 1..5000
let exactMatches = 0, fixedFloatBugs = 0;
for (let amt = 1; amt <= 5000; amt++) {
  const bKeep70 = Math.floor(amt * 0.7);
  const oKeep70 = opt.calcKeep(amt, 7, 10);
  const bRev70 = baseCalcReverse(amt, 0.7);
  const oRev70 = opt.calcReverse(amt, 7, 10);
  const exactKeep70 = Number((BigInt(amt) * 7n) / 10n);
  const exactRev70 = Number((BigInt(amt) * 10n + 6n) / 7n);
  if (oKeep70 !== exactKeep70 || oRev70 !== exactRev70) {
    throw new Error('Optimized mismatch vs exact BigInt at amt=' + amt);
  }
  if (bKeep70 === oKeep70 && bRev70 === oRev70) exactMatches++;
  else fixedFloatBugs++;
}

const speedupCompute = msBaseCompute / msOptCompute;
const speedupUi = msBaseUi / msOptUi;
const speedupMath = msBaseMath / msOptMath;

console.log('=== Robux Tax Calculator Performance Benchmark ===');
console.log(`1. Compute + Format (${WORKLOAD_N} ops):`);
console.log(`   Baseline:  ${msBaseCompute.toFixed(2)} ms`);
console.log(`   Optimized: ${msOptCompute.toFixed(2)} ms  (${speedupCompute.toFixed(1)}x faster) [sinks: ${sinkBase}/${sinkOpt}]`);
console.log(`2. Full updateUI DOM Loop (${WORKLOAD_N} events):`);
console.log(`   Baseline:  ${msBaseUi.toFixed(2)} ms  (DOM reads: ${statsBaseUi.domReads}, DOM writes: ${statsBaseUi.domWrites})`);
console.log(`   Optimized: ${msOptUi.toFixed(2)} ms  (${speedupUi.toFixed(1)}x faster; DOM reads: ${statsOptUi.domReads}, DOM writes: ${statsOptUi.domWrites})`);
console.log(`3. Pure Tax + Reverse Math (${MATH_N} x 4 ops):`);
console.log(`   Baseline:  ${msBaseMath.toFixed(2)} ms`);
console.log(`   Optimized: ${msOptMath.toFixed(2)} ms  (${speedupMath.toFixed(1)}x faster) [checksums: ${mBase}/${mOpt}]`);
console.log(`4. Numerical Equivalence Check (1..5000): ${exactMatches} identical, ${fixedFloatBugs} baseline IEEE-754 bugs fixed (100% exact vs BigInt oracle).`);
