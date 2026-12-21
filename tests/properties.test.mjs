import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
await import(pathToFileURL(path.join(ROOT, 'app.js')).href);
const api = globalThis.RobuxTaxCalc;

// Zero-dependency deterministic Mulberry32 PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

// Shrinker for integers toward 0 and for objects field-by-field
function shrinkInt(n) {
  if (n <= 0) return [];
  const out = [0];
  let cur = Math.floor(n / 2);
  while (cur > 0) { out.push(cur); cur = Math.floor(cur / 2); }
  if (n > 1) out.push(n - 1);
  return [...new Set(out)].filter((x) => x < n);
}

function shrinkState(s) {
  const cands = [];
  for (const a of shrinkInt(s.amount)) cands.push({ ...s, amount: a });
  return cands;
}

// Property runner with automatic counterexample shrinking
function forAll(name, seed, trials, gen, shrink, predicate) {
  const rng = mulberry32(seed);
  for (let i = 0; i < trials; i++) {
    const sample = gen(rng, i);
    let err = null;
    try {
      const ok = predicate(sample);
      if (ok === false) err = new Error('Property returned false');
    } catch (e) {
      err = e;
    }
    if (err) {
      let best = sample, bestErr = err, improved = true;
      while (improved) {
        improved = false;
        for (const cand of shrink(best)) {
          try {
            const ok = predicate(cand);
            if (ok === false) { best = cand; bestErr = new Error('Property returned false'); improved = true; break; }
          } catch (e) {
            best = cand; bestErr = e; improved = true; break;
          }
        }
      }
      assert.fail(`[${name}] Failed after ${i + 1} trials (seed=${seed}). Minimal counterexample: ${JSON.stringify(best)} -> ${bestErr.message}`);
    }
  }
}

const MODE_LIST = ['after', 'reverse', 'plsdonate'];
const TIER_LIST = ['standard2026', 'us18', 'legacy'];
const CUR_LIST = ['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'BRL', 'CAD'];

function genAmount(rng, i) {
  const buckets = [
    () => i % 250,
    () => randInt(rng, 0, 50000),
    () => randInt(rng, 29970, 30030),
    () => randInt(rng, 0, 1000000000),
    () => Math.floor(rng() * api.MAX_AMOUNT)
  ];
  return buckets[i % buckets.length]();
}

function genState(rng, i) {
  return {
    amount: genAmount(rng, i),
    mode: pick(rng, MODE_LIST),
    devexTier: pick(rng, TIER_LIST),
    currency: pick(rng, CUR_LIST)
  };
}

// Exact BigInt oracles (independent of float64)
const bigKeep = (p, n, d) => Number((BigInt(p) * BigInt(n)) / BigInt(d));
const bigRev = (t, n, d) => t === 0 ? 0 : Number((BigInt(t) * BigInt(d) + BigInt(n) - 1n) / BigInt(n));
const bigDevexMinor = (amt, bp, fx100, dec) => {
  const d = dec === 0 ? 1000000n : 10000n;
  return Number((BigInt(amt) * BigInt(bp) * BigInt(fx100) + d / 2n) / d);
};

test('P1: Exact 70% & 60% floor math matches BigInt oracle (covers IEEE-754 p=90, 2900 bug)', () => {
  // Explicit regression witnesses from baseline IEEE-754 truncation bug
  assert.equal(api.calcKeep(90, 7, 10), 63);
  assert.equal(api.calcKeep(90, 0.7), 63);
  assert.equal(api.calcKeep(2900, 7, 10), 2030);
  assert.equal(api.calcKeep(0, 7, 10), 0);
  assert.equal(api.calcKeep(0, 3, 5), 0);

  forAll('calcKeep-exact', 0x101, 4000, genAmount, shrinkInt, (p) => {
    assert.equal(api.calcKeep(p, 7, 10), bigKeep(p, 7, 10));
    assert.equal(api.calcKeep(p, 0.7), bigKeep(p, 7, 10));
    assert.equal(api.calcKeep(p, 3, 5), bigKeep(p, 3, 5));
    assert.equal(api.calcKeep(p, 0.6), bigKeep(p, 3, 5));
  });
});

test('P2: Reverse pricing Galois minimality & exact surjectivity (covers t=21, 42, 63, 84, 119 bug)', () => {
  // Explicit regression witnesses where baseline Math.ceil(t / 0.7) overcharged by +1 R$
  for (const [t, exp] of [[21, 30], [42, 60], [63, 90], [84, 120], [119, 170], [100, 143], [1000, 1429], [30000, 42858], [700000000001, 1000000000002], [1000000000000, 1428571428572]]) {
    assert.equal(api.calcReverse(t, 7, 10), exp);
    assert.equal(api.calcReverse(t, 0.7), exp);
    assert.equal(api.calcKeep(exp, 7, 10), t);
  }
  for (const [t, exp] of [[0, 0], [5, 9], [10, 17], [100, 167], [1000, 1667], [30000, 50000], [600000000001, 1000000000002], [1000000000000, 1666666666667]]) {
    assert.equal(api.calcReverse(t, 3, 5), exp);
    assert.equal(api.calcReverse(t, 0.6), exp);
    assert.equal(api.calcKeep(exp, 3, 5), t);
  }

  forAll('calcReverse-galois', 0x202, 4000, genAmount, shrinkInt, (t) => {
    for (const [n, d] of [[7, 10], [3, 5]]) {
      const p = api.calcReverse(t, n, d);
      assert.equal(p, bigRev(t, n, d));
      assert.equal(api.calcKeep(p, n, d), t, 'Production keep(rev(t)) == t');
      assert.equal(bigKeep(p, n, d), t, 'BigInt keep(rev(t)) == t');
      if (t > 0) {
        assert.ok(api.calcKeep(p - 1, n, d) < t, 'Production strict minimality keep(rev(t) - 1) < t');
        assert.ok(bigKeep(p - 1, n, d) < t, 'BigInt strict minimality keep(rev(t) - 1) < t');
      } else {
        assert.equal(p, 0);
      }
    }
  });
});

test('P3: Conservation law, non-negativity & sharp bounds across all 3 modes', () => {
  forAll('conservation', 0x303, 3000, genState, shrinkState, (s) => {
    for (const isZh of [false, true]) {
      const r = api.compute(s, isZh);
      assert.equal(r.listed, r.received + r.tax);
      assert.ok(Number.isSafeInteger(r.listed) && r.listed >= 0);
      assert.ok(Number.isSafeInteger(r.received) && r.received >= 0);
      assert.ok(Number.isSafeInteger(r.tax) && r.tax >= 0);
      assert.ok(r.received <= r.listed);
      assert.equal(r.keepPct + r.taxPct, 100);
      if (s.mode === 'reverse') {
        assert.equal(r.received, r.amt);
        assert.equal(r.mainVal, r.listed);
        assert.equal(bigKeep(r.listed, 7, 10), r.received);
      } else if (s.mode === 'after') {
        assert.equal(r.listed, r.amt);
        assert.equal(r.mainVal, r.received);
        assert.equal(r.received, bigKeep(r.amt, 7, 10));
      } else {
        assert.equal(r.listed, r.amt);
        assert.equal(r.mainVal, r.received);
        assert.equal(r.received, bigKeep(r.amt, 3, 5));
      }
    }
  });
});

test('P4: O(1) termination & clamping on adversarial/huge/NaN/Infinity inputs (covers infinite-loop bug)', () => {
  // 6305039478318703 caused an infinite loop in baseline while(Math.floor(p * 0.7) < target) p++
  const hostile = [
    6305039478318703, 1000000000000007000, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE,
    1e308, Infinity, -Infinity, NaN, -1, -999999, -0, 0, 0.9999, 100.99,
    '', '   ', '\t\n', null, undefined, 'abc', {}, [], '<script>alert(1)</script>', '99999999999999999999'
  ];
  for (const h of hostile) {
    const t0 = performance.now();
    const s = api.sanitizeAmount(h);
    assert.ok(Number.isSafeInteger(s) && s >= 0 && s <= api.MAX_AMOUNT);
    const k7 = api.calcKeep(h, 7, 10);
    const r7 = api.calcReverse(h, 7, 10);
    const r6 = api.calcReverse(h, 3, 5);
    const res = api.compute({ amount: h, mode: 'reverse', devexTier: 'us18', currency: 'CNY' }, false);
    assert.ok(performance.now() - t0 < 50, 'Must terminate instantaneously');
    for (const v of [k7, r7, r6, res.listed, res.received, res.tax, res.remaining]) {
      assert.ok(Number.isSafeInteger(v) && v >= 0);
    }
    assert.ok(!res.devexFormatted.includes('NaN') && !res.devexFormatted.includes('Infinity'));
  }
});

test('P5: Monotonicity of keep, reverse, DevEx payout, progress & anti-monotonicity of remaining', () => {
  forAll(
    'monotonicity',
    0x505,
    2500,
    (rng, i) => {
      const a = genAmount(rng, i), b = genAmount(rng, i + 1);
      return { lo: Math.min(a, b), hi: Math.max(a, b), mode: pick(rng, MODE_LIST), tier: pick(rng, TIER_LIST), cur: pick(rng, CUR_LIST) };
    },
    (x) => shrinkInt(x.lo).map((lo) => ({ ...x, lo })),
    ({ lo, hi, mode, tier, cur }) => {
      assert.ok(api.calcKeep(lo, 7, 10) <= api.calcKeep(hi, 7, 10));
      assert.ok(api.calcKeep(lo, 3, 5) <= api.calcKeep(hi, 3, 5));
      assert.ok(api.calcReverse(lo, 7, 10) <= api.calcReverse(hi, 7, 10));
      assert.ok(api.calcReverse(lo, 3, 5) <= api.calcReverse(hi, 3, 5));
      assert.ok(api.calcDevexMinor(lo, tier, cur) <= api.calcDevexMinor(hi, tier, cur));
      const rLo = api.compute({ amount: lo, mode, devexTier: tier, currency: cur }, false);
      const rHi = api.compute({ amount: hi, mode, devexTier: tier, currency: cur }, false);
      assert.ok(rLo.received <= rHi.received);
      assert.ok(rLo.pctToMin <= rHi.pctToMin);
      assert.ok(rLo.remaining >= rHi.remaining);
      // Tier dominance: legacy <= standard2026 <= us18
      assert.ok(api.calcDevexMinor(lo, 'legacy', cur) <= api.calcDevexMinor(lo, 'standard2026', cur));
      assert.ok(api.calcDevexMinor(lo, 'standard2026', cur) <= api.calcDevexMinor(lo, 'us18', cur));
    }
  );
});

test('P6: Exact half-up decimal DevEx currency rounding matches BigInt rational oracle (covers CNY ¥8.27 bug)', () => {
  // Explicit regression witnesses where baseline float64 rounded .xx5 DOWN
  assert.equal(api.fmtDevex(300, 'standard2026', 'CNY'), '¥8.27');
  assert.equal(api.fmtDevex(500, 'standard2026', 'CNY'), '¥13.78');
  assert.equal(api.fmtDevex(900, 'standard2026', 'CNY'), '¥24.80');
  assert.equal(api.fmtDevex(1375, 'standard2026', 'BRL'), 'R$30.31');
  assert.equal(api.fmtDevex(30000, 'standard2026', 'USD'), '$114.00');
  assert.equal(api.fmtDevex(30000, 'us18', 'USD'), '$162.00');
  assert.equal(api.fmtDevex(30000, 'legacy', 'USD'), '$105.00');
  assert.equal(api.fmtDevex(30000, 'standard2026', 'JPY'), '¥17,556');

  forAll('devex-exact-rational', 0x606, 3000, genState, shrinkState, (s) => {
    const tier = api.DEVEX_RATES[s.devexTier];
    const cur = api.CURRENCIES[s.currency];
    const gotMinor = api.calcDevexMinor(s.amount, s.devexTier, s.currency);
    const expMinor = bigDevexMinor(s.amount, tier.bp, cur.fx100, cur.dec);
    assert.equal(gotMinor, expMinor);
    const formatted = api.fmtDevex(s.amount, s.devexTier, s.currency);
    assert.ok(formatted.startsWith(cur.sym));
    if (cur.dec === 0) {
      assert.ok(!formatted.includes('.'));
    } else {
      assert.match(formatted.slice(cur.sym.length), /^\d{1,3}(,\d{3})*\.\d{2}$/);
    }
  });
});

test('P7: DevEx progress bar never shows 100.0% while remaining > 0 (covers 29,985..29,999 bug)', () => {
  for (let received = 0; received <= 30005; received++) {
    const r = api.compute({ amount: received, mode: 'reverse', devexTier: 'standard2026', currency: 'USD' }, false);
    assert.equal(r.received, received);
    assert.equal(r.remaining, Math.max(0, 30000 - received));
    if (received < 30000) {
      assert.ok(r.remaining > 0);
      assert.ok(r.pctToMin >= 0 && r.pctToMin <= 99.9);
      assert.notEqual(r.pctStr, '100.0%');
    } else {
      assert.equal(r.remaining, 0);
      assert.equal(r.pctToMin, 100);
      assert.equal(r.pctStr, '100.0%');
    }
  }
});

test('P8: Prototype pollution, invalid params & XSS immunity in parseQuery/compute', () => {
  const protoKeys = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'prototype', '<img src=x onerror=alert(1)>', '💰'];
  for (const bad of protoKeys) {
    const qs = `?amount=${encodeURIComponent(bad)}&mode=${encodeURIComponent(bad)}&rate=${encodeURIComponent(bad)}&cur=${encodeURIComponent(bad)}`;
    const parsed = api.parseQuery(qs, 'en');
    assert.deepEqual(parsed, { mode: 'after', amount: 1000, devexTier: 'standard2026', currency: 'USD' });
    const r = api.compute({ amount: bad, mode: bad, devexTier: bad, currency: bad }, false);
    assert.equal(r.mode, 'after');
    assert.equal(r.tierKey, 'standard2026');
    assert.equal(r.curKey, 'USD');
    assert.equal(r.amt, 0);
    assert.ok(!r.devexFormatted.includes('undefined') && !r.devexFormatted.includes('NaN'));
  }
  // Whitespace and Infinity must NOT corrupt default amount
  assert.equal(api.parseQuery('?amount=%20%20', 'en').amount, 1000);
  assert.equal(api.parseQuery('?amount=Infinity', 'en').amount, 1000);
  assert.equal(api.parseQuery('?amount=-50', 'en').amount, 1000);
  assert.equal(api.parseQuery('?amount=0', 'en').amount, 0);
  assert.equal(api.parseQuery('?amount=999999999999999', 'en').amount, api.MAX_AMOUNT);
  // Locale defaults
  assert.equal(api.defaultCurrency('zh-CN'), 'CNY');
  assert.equal(api.defaultCurrency('ja'), 'JPY');
  assert.equal(api.defaultCurrency('pt'), 'BRL');
  assert.equal(api.defaultCurrency('es'), 'USD');
  assert.equal(api.defaultCurrency('en'), 'USD');
});

test('P9: Share URL round-trip bijection & idempotence', () => {
  const base = 'https://acfun233333-boop.github.io/robux-tax-calculator/index.html?junk=1#hash';
  forAll('share-url-roundtrip', 0x909, 1000, genState, shrinkState, (s) => {
    const u1 = api.buildShareUrl(base, s);
    const parsed1 = api.parseQuery(new URL(u1).search, 'en');
    assert.deepEqual(parsed1, s);
    const u2 = api.buildShareUrl(u1, parsed1);
    assert.equal(u1, u2, 'buildShareUrl must be idempotent');
  });
});

test('P10: fmtInt & fmtMoney formatting edge cases (no -0, no NaN, valid commas)', () => {
  assert.equal(api.fmtInt(-0), '0');
  assert.equal(api.fmtInt(-0.4), '0');
  assert.equal(api.fmtInt(NaN), '0');
  assert.equal(api.fmtInt(Infinity), '0');
  assert.equal(api.fmtInt(0), '0');
  assert.equal(api.fmtInt(999), '999');
  assert.equal(api.fmtInt(1000), '1,000');
  assert.equal(api.fmtInt(1000000000000), '1,000,000,000,000');
  assert.equal(api.fmtMoney(-0, 'USD'), '$0.00');
  assert.equal(api.fmtMoney(NaN, 'JPY'), '¥0');
  assert.equal(api.fmtMoney(Infinity, 'EUR'), '€0.00');

  forAll('fmtInt-roundtrip', 0xA0A, 2000, genAmount, shrinkInt, (n) => {
    const s = api.fmtInt(n);
    assert.match(s, /^\d{1,3}(,\d{3})*$/);
    assert.equal(Number(s.replaceAll(',', '')), n);
  });
});

test('P11: Classic browser <script> VM execution, cached DOM dirty-flags & GA4 tracking', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  const listeners = { click: [], change: [], DOMContentLoaded: [] };
  const gaEvents = [];
  let writes = 0;

  const makeEl = (id, dataset = {}) => {
    let _text = '', _val = '';
    const cls = new Set();
    const evs = {};
    return {
      id, dataset,
      style: { _w: '', set width(v) { writes++; this._w = v; }, get width() { return this._w; } },
      classList: { toggle(c, f) { writes++; if (f) cls.add(c); else cls.delete(c); }, contains(c) { return cls.has(c); } },
      set textContent(v) { writes++; _text = v; },
      get textContent() { return _text; },
      set value(v) { writes++; _val = v; },
      get value() { return _val; },
      addEventListener(type, fn) { (evs[type] ||= []).push(fn); },
      dispatch(type, payload) { (evs[type] || []).forEach((fn) => fn(payload)); }
    };
  };

  const ids = ['robuxInput', 'resKicker', 'resMain', 'resSub', 'statTax', 'statDevex', 'statDevexRaw', 'statReversePls', 'devexProgFill', 'devexProgText', 'currencySelect', 'toast', 'copyBtn', 'shareBtn'];
  const byId = new Map(ids.map((id) => [id, makeEl(id)]));
  byId.get('currencySelect').options = Object.keys(api.CURRENCIES).map((value) => ({ value }));
  const modeTabs = MODE_LIST.map((mode) => makeEl('', { mode }));
  const rateBtns = TIER_LIST.map((rate) => makeEl('', { rate }));
  const presets = ['100', '1000', '30000'].map((preset) => makeEl('', { preset }));

  const doc = {
    readyState: 'complete',
    documentElement: { lang: 'zh-CN' },
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => sel === '.mode-tab' ? modeTabs : sel === '.rate-btn' ? rateBtns : presets,
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn)
  };
  const win = {
    location: { href: 'https://acfun233333-boop.github.io/robux-tax-calculator/zh/?amount=90', search: '?amount=90', pathname: '/robux-tax-calculator/zh/' },
    navigator: { clipboard: { writeText: async () => {} } },
    gtag: (cmd, name, params) => gaEvents.push({ cmd, name, params })
  };

  const ctx = { window: win, document: doc, URL, URLSearchParams, setTimeout, clearTimeout, Date };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);

  // ZH default currency CNY + fixed IEEE-754 amount=90 -> 63 R$
  assert.equal(byId.get('resMain').textContent, '63 R$');
  assert.equal(byId.get('currencySelect').value, 'CNY');

  // Dirty-flag check: firing identical input triggers ZERO DOM writes
  writes = 0;
  byId.get('robuxInput').dispatch('input', { target: { value: '90' } });
  assert.equal(writes, 0, 'Unchanged state should perform zero DOM writes');

  // GA4 matrix cross-click + share_or_download event
  listeners.click.forEach((fn) => fn({
    target: { closest: (sel) => sel === 'a[href]' ? { getAttribute: () => 'https://acfun233333-boop.github.io/roblox-the-forge-calc/', hasAttribute: () => true, textContent: 'The Forge' } : null }
  }));
  listeners.click.forEach((fn) => fn({
    target: { closest: (sel) => sel === 'a[href]' ? null : { id: 'copyBtn', textContent: '复制结果' } }
  }));
  assert.equal(gaEvents[0].name, 'matrix_cross_click');
  assert.equal(gaEvents[0].params.target_site, 'roblox-the-forge-calc');
  assert.equal(gaEvents[1].name, 'share_or_download');
});

test('P12: All 18 SEO/i18n HTML pages preserve H1, ads, GA4, valid relative links & zero duplicated inline matrix blocks', () => {
  const htmlFiles = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules' || e.name === 'tests') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.html') && !e.name.startsWith('google')) htmlFiles.push(p);
    }
  };
  walk(ROOT);
  assert.equal(htmlFiles.length, 18, 'All 18 HTML pages must be preserved');

  for (const f of htmlFiles) {
    const rel = path.relative(ROOT, f);
    const html = fs.readFileSync(f, 'utf8');
    // Static non-empty H1 (never Loading...)
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    assert.ok(h1 && h1[1].trim().length > 5 && !/loading/i.test(h1[1]), `Valid static H1 in ${rel}`);
    // GA4 preserved
    assert.ok(html.includes('G-F8TZXJ3XPX'), `GA4 preserved in ${rel}`);
    // Zero duplicated inline matrix blocks left behind
    assert.ok(!html.includes('data-matrix-css'), `No inline matrix CSS left in ${rel}`);
    assert.ok(!html.includes('data-matrix-ga'), `No inline matrix GA left in ${rel}`);
    // Every relative asset/script/style link resolves to a real file
    const dir = path.dirname(f);
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const clean = target.split(/[?#]/)[0];
      assert.ok(fs.existsSync(path.resolve(dir, clean)), `Broken relative link ${target} in ${rel}`);
    }
    // Pages with matrix-family-card must load app.js and keep ads
    if (html.includes('matrix-family-card')) {
      assert.ok(/src="(\.\.\/)?app\.js"/.test(html), `Shared app.js loaded in ${rel}`);
      assert.ok(html.includes('bauval.org'), `Ad slot preserved in ${rel}`);
    }
  }
});
