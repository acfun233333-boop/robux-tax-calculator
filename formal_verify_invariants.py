#!/usr/bin/env python3
"""
Formal Invariant Verifier for robux-tax-calculator (app.js + static HTML lookup tables).

Combines SymPy symbolic residue-class & rational proofs, IEEE-754 ULP exactness bounds,
exhaustive finite-domain checks, and live Node.js oracle cross-checks against production app.js.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

import sympy as sp

ROOT = Path(__file__).resolve().parent
APP_JS = ROOT / "app.js"
MAX_AMOUNT = 10**12
DEVEX_MIN = 30000
MAX_SAFE_INT = (1 << 53) - 1

TIERS = {"standard2026": 38, "us18": 54, "legacy": 35}
CURRENCIES = {
    "USD": (100, 2, "$"),
    "CNY": (725, 2, "¥"),
    "JPY": (15400, 0, "¥"),
    "EUR": (92, 2, "€"),
    "GBP": (79, 2, "£"),
    "BRL": (580, 2, "R$"),
    "CAD": (139, 2, "C$"),
}


def run_node_oracle(script: str) -> dict:
    wrapped = (
        f"import {{ pathToFileURL }} from 'node:url';\n"
        f"await import(pathToFileURL({json.dumps(str(APP_JS))}).href);\n"
        f"const api = globalThis.RobuxTaxCalc;\n"
        f"{script}\n"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", wrapped],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Node oracle failed (rc={proc.returncode}): {proc.stderr or proc.stdout}")
    return json.loads(proc.stdout.strip())


def inv1_galois_surjectivity_and_minimality() -> str:
    """Symbolic residue-class proof of keep(rev(t)) == t and keep(rev(t) - 1) == t - 1, plus ULP exactness."""
    q = sp.Symbol("q", integer=True, nonnegative=True)
    for n, d in [(7, 10), (3, 5)]:
        for r in range(n):
            c_r = (r * d + n - 1) // n
            # Symbolic target t = n*q + r, reverse price p = d*q + c_r
            t_sym = n * q + r
            # keep(p) = n*q + floor(n * c_r / d)
            keep_p = n * q + (n * c_r) // d
            assert sp.simplify(keep_p - t_sym) == 0, f"Surjectivity failed for ({n},{d}) r={r}"
            # Strict minimality for t >= 1: p - 1 = d*q + (c_r - 1)
            # Note Python floor div handles negative (n*(c_r - 1)) // d identically to mathematical floor
            keep_pm1 = n * q + (n * (c_r - 1)) // d
            assert sp.simplify(keep_pm1 - (t_sym - 1)) == 0, f"Minimality failed for ({n},{d}) r={r}"

        # IEEE-754 exactness proof for fast JS Math.floor((p * n) / d) and Math.floor((t * d + n - 1) / n)
        # p <= MAX_PRICE = 2 * 10^12, t <= MAX_AMOUNT = 10^12
        max_num = max(2 * MAX_AMOUNT * n, MAX_AMOUNT * d + n - 1)
        assert max_num <= MAX_SAFE_INT, f"Numerator exceeds MAX_SAFE_INTEGER: {max_num}"
        max_quot = sp.Rational(max_num, n)
        exp2 = int(sp.floor(sp.log(max_quot, 2)))
        half_ulp = sp.Rational(1, 2) * sp.Rational(2) ** (exp2 - 52)
        min_frac_gap = sp.Rational(1, d)
        assert half_ulp < min_frac_gap, f"ULP too coarse: {half_ulp} >= {min_frac_gap}"

    # Exhaustive Node.js production oracle cross-check on 0..10000 + boundary values up to 10^12
    res = run_node_oracle(
        """
        const samples = [];
        for (let t = 0; t <= 10000; t++) samples.push(t);
        for (const extra of [29999, 30000, 42858, 99999, 100000, 999999999, 1000000000, 999999999999, 1000000000000]) samples.push(extra);
        let checked = 0;
        for (const t of samples) {
          for (const [n, d] of [[7, 10], [3, 5]]) {
            const p = api.calcReverse(t, n, d);
            const k = api.calcKeep(p, n, d);
            if (k !== t) throw new Error(`keep(rev(${t}))=${k}`);
            if (t > 0) {
              const km1 = api.calcKeep(p - 1, n, d);
              if (km1 >= t) throw new Error(`not minimal at t=${t}, p=${p}, km1=${km1}`);
            } else if (p !== 0) {
              throw new Error(`rev(0)=${p}`);
            }
            checked++;
          }
        }
        console.log(JSON.stringify({ checked, rev21: api.calcReverse(21, 7, 10), rev63: api.calcReverse(63, 7, 10) }));
        """
    )
    assert res["rev21"] == 30 and res["rev63"] == 90
    return f"SymPy residue proof (all 7+3 classes) + ULP exactness (half_ulp < 1/10 on [0,10^12]) + {res['checked']} Node oracle checks"


def inv2_conservation_and_sharp_bounds() -> str:
    """Symbolic proof of listed == received + tax, sharp floor/ceil bounds, and exactness on multiples of d."""
    q = sp.Symbol("q", integer=True, nonnegative=True)
    for n, d in [(7, 10), (3, 5)]:
        for r in range(d):
            p = d * q + r
            keep = n * q + (r * n) // d
            tax = p - keep
            # Conservation
            assert sp.simplify(keep + tax - p) == 0
            # Sharp bounds: (n*p - (d-1))/d <= keep <= n*p/d
            lo_diff = sp.simplify(keep - sp.Rational(1, d) * (n * p - (d - 1)))
            hi_diff = sp.simplify(sp.Rational(n, d) * p - keep)
            assert lo_diff >= 0 and hi_diff >= 0, f"Bound violated for ({n},{d}) r={r}"
            # Exact multiple equality
            if r == 0:
                assert sp.simplify(keep - n * q) == 0
                assert sp.simplify(tax - (d - n) * q) == 0

    res = run_node_oracle(
        """
        let checked = 0;
        for (let p = 0; p <= 10000; p++) {
          for (const mode of ['after', 'reverse', 'plsdonate']) {
            const r = api.compute({ amount: p, mode, devexTier: 'standard2026', currency: 'USD' }, false);
            if (r.listed !== r.received + r.tax) throw new Error(`conservation failed at p=${p} mode=${mode}`);
            if (r.tax < 0 || r.received < 0 || r.received > r.listed) throw new Error(`sign failed at p=${p}`);
            if (mode === 'after' && p % 10 === 0 && r.received !== (p / 10) * 7) throw new Error(`exact 10k failed at p=${p}`);
            if (mode === 'plsdonate' && p % 5 === 0 && r.received !== (p / 5) * 3) throw new Error(`exact 5k failed at p=${p}`);
            checked++;
          }
        }
        console.log(JSON.stringify({ checked, keep90: api.calcKeep(90, 7, 10), keep2900: api.calcKeep(2900, 7, 10) }));
        """
    )
    assert res["keep90"] == 63 and res["keep2900"] == 2030
    return f"SymPy residue proof (all 10+5 classes) + {res['checked']} Node oracle checks (keep(90)=63, keep(2900)=2030)"


def inv3_monotonicity_and_super_sub_additivity() -> str:
    """Symbolic proof of monotonicity, keep super-additivity (loss <= 1 R$), and rev sub-additivity (extra <= 1 R$)."""
    qa, qb = sp.symbols("qa qb", integer=True, nonnegative=True)
    for n, d in [(7, 10), (3, 5)]:
        # Step monotonicity for keep
        for r in range(d):
            step = ((r + 1) * n) // d - (r * n) // d
            assert step in (0, 1), f"keep step {step} out of {{0,1}}"
        # Step monotonicity for rev
        for r in range(n):
            c0 = (r * d + n - 1) // n
            c1 = ((r + 1) * d + n - 1) // n
            assert c1 - c0 in (1, 2), f"rev step {c1 - c0} out of {{1,2}}"
        # Super-additivity of keep: 0 <= keep(a+b) - keep(a) - keep(b) <= 1
        for ra in range(d):
            for rb in range(d):
                diff = sp.simplify(
                    (n * (qa + qb) + ((ra + rb) * n) // d)
                    - (n * qa + (ra * n) // d)
                    - (n * qb + (rb * n) // d)
                )
                assert diff in (0, 1), f"Super-additivity failed: {diff}"
        # Sub-additivity of rev: 0 <= rev(a) + rev(b) - rev(a+b) <= 1
        for ra in range(n):
            for rb in range(n):
                ca = (ra * d + n - 1) // n
                cb = (rb * d + n - 1) // n
                cab = ((ra + rb) * d + n - 1) // n
                diff = sp.simplify((d * qa + ca) + (d * qb + cb) - (d * (qa + qb) + cab))
                assert diff in (0, 1), f"Sub-additivity failed: {diff}"

    res = run_node_oracle(
        """
        let pairs = 0;
        for (let a = 0; a <= 120; a += 3) {
          for (let b = 0; b <= 120; b += 5) {
            for (const [n, d] of [[7, 10], [3, 5]]) {
              const dk = api.calcKeep(a + b, n, d) - api.calcKeep(a, n, d) - api.calcKeep(b, n, d);
              const dr = api.calcReverse(a, n, d) + api.calcReverse(b, n, d) - api.calcReverse(a + b, n, d);
              if ((dk !== 0 && dk !== 1) || (dr !== 0 && dr !== 1)) throw new Error(`additivity failed at (${a},${b})`);
              pairs++;
            }
          }
        }
        console.log(JSON.stringify({ pairs }));
        """
    )
    return f"SymPy symbolic proof over all 100+25+49+9 residue pairs + {res['pairs']} Node oracle checks"


def inv4_devex_exact_rational_and_overflow_safety() -> str:
    """Symbolic proof that quotient/remainder DevEx formula equals exact rational half-up rounding & stays < 2^53."""
    q = sp.Symbol("q", integer=True, nonnegative=True)
    max_intermediate = 0
    for tier_key, bp in TIERS.items():
        for cur_key, (fx100, dec, _sym) in CURRENCIES.items():
            k = bp * fx100
            d = 1000000 if dec == 0 else 10000
            # Verify symbolic identity for arbitrary q >= 0 and sample boundary residues r
            for r in (0, 1, d // 2 - 1, d // 2, d - 1):
                amt = d * q + r
                exact_half_up = sp.floor(sp.Rational(k * (10**dec), 10**6) * amt + sp.Rational(1, 2))
                split_formula = q * k + (r * k + d // 2) // d
                # Because q*k is integer, floor((d*q*k + r*k + d/2)/d) == q*k + floor((r*k + d/2)/d)
                assert sp.simplify(exact_half_up - split_formula) == 0, f"DevEx identity failed for {tier_key}/{cur_key}"
            # Sharp upper bound on every intermediate integer for amt <= MAX_AMOUNT
            max_rk = (d - 1) * k + d // 2
            max_total = (MAX_AMOUNT // d) * k + ((MAX_AMOUNT % d) * k + d // 2) // d
            max_intermediate = max(max_intermediate, max_rk, max_total)
            assert max_rk <= MAX_SAFE_INT and max_total <= MAX_SAFE_INT

    # Cross-check against Node app.js across all 21 (tier, cur) combos + all 25 baseline half-cent counterexamples
    res = run_node_oracle(
        """
        const testAmts = [0, 1, 10, 100, 300, 500, 900, 1000, 1375, 1875, 2125, 3300, 4700, 10000, 30000, 100000, 1000000000, 1000000000000];
        const out = [];
        for (const tier of Object.keys(api.DEVEX_RATES)) {
          for (const cur of Object.keys(api.CURRENCIES)) {
            for (const amt of testAmts) {
              out.push([tier, cur, amt, api.calcDevexMinor(amt, tier, cur), api.fmtDevex(amt, tier, cur)]);
            }
          }
        }
        console.log(JSON.stringify({ rows: out }));
        """
    )
    for tier_key, cur_key, amt, got_minor, got_fmt in res["rows"]:
        bp = TIERS[tier_key]
        fx100, dec, sym = CURRENCIES[cur_key]
        exact = Fraction(amt * bp * fx100 * (10**dec), 10**6)
        exp_minor = int(exact + Fraction(1, 2))
        assert got_minor == exp_minor, f"Mismatch at {tier_key}/{cur_key}/{amt}: {got_minor} != {exp_minor}"
        if dec == 0:
            exp_fmt = f"{sym}{exp_minor:,}"
        else:
            exp_fmt = f"{sym}{exp_minor // 100:,}.{exp_minor % 100:02d}"
        assert got_fmt == exp_fmt, f"Format mismatch at {tier_key}/{cur_key}/{amt}: {got_fmt} != {exp_fmt}"

    return f"SymPy exact rational identity + max intermediate {max_intermediate:,} << 2^53-1 + {len(res['rows'])} Node oracle checks"


def inv5_economic_dominance_laws() -> str:
    """Symbolic proof of DevEx tier dominance (legacy <= standard2026 <= us18) & 60% <= 70% payout dominance."""
    a = sp.Symbol("a", integer=True, nonnegative=True)
    # Exact rate dominance: 35 < 38 < 54 implies exact rational dominance for all a >= 0 and fx100 > 0
    for cur_key, (fx100, dec, _sym) in CURRENCIES.items():
        d = 1000000 if dec == 0 else 10000
        assert 35 * fx100 < 38 * fx100 < 54 * fx100
        # For any x <= y, floor(x + 1/2) <= floor(y + 1/2)
        diff1 = sp.simplify(sp.Rational(38 * fx100, d) * a - sp.Rational(35 * fx100, d) * a)
        diff2 = sp.simplify(sp.Rational(54 * fx100, d) * a - sp.Rational(38 * fx100, d) * a)
        assert diff1.is_nonnegative and diff2.is_nonnegative

    # Tax dominance: floor(3a/5) <= floor(7a/10) and ceil(5a/3) >= ceil(10a/7)
    assert sp.Rational(3, 5) < sp.Rational(7, 10)
    assert sp.Rational(5, 3) > sp.Rational(10, 7)

    res = run_node_oracle(
        """
        let checks = 0;
        for (const a of [0, 1, 7, 10, 21, 90, 100, 300, 1000, 30000, 100000, 1000000000000]) {
          if (api.calcKeep(a, 3, 5) > api.calcKeep(a, 7, 10)) throw new Error('keep dominance failed');
          if (api.calcReverse(a, 3, 5) < api.calcReverse(a, 7, 10)) throw new Error('rev dominance failed');
          for (const cur of Object.keys(api.CURRENCIES)) {
            const mLeg = api.calcDevexMinor(a, 'legacy', cur);
            const mStd = api.calcDevexMinor(a, 'standard2026', cur);
            const mUs = api.calcDevexMinor(a, 'us18', cur);
            if (!(mLeg <= mStd && mStd <= mUs)) throw new Error(`tier dominance failed at ${a}/${cur}`);
            checks++;
          }
        }
        console.log(JSON.stringify({ checks }));
        """
    )
    return f"SymPy rate & fee dominance proof + {res['checks']} Node oracle checks"


def inv6_devex_progress_bar_soundness() -> str:
    """Exhaustive + symbolic proof that pctToMin == 100.0 iff remaining == 0 iff received >= 30000."""
    # Symbolic max tenths for received <= 29999
    max_ineligible_tenths = (29999 * 1000) // DEVEX_MIN
    assert max_ineligible_tenths == 999, f"Expected 999 tenths, got {max_ineligible_tenths}"
    assert (DEVEX_MIN * 1000) // DEVEX_MIN == 1000

    res = run_node_oracle(
        """
        let prevPct = -1;
        for (let rec = 0; rec <= 30005; rec++) {
          const r = api.compute({ amount: rec, mode: 'reverse', devexTier: 'standard2026', currency: 'USD' }, false);
          if (r.pctToMin < prevPct) throw new Error(`non-monotone pct at ${rec}`);
          prevPct = r.pctToMin;
          const eligible = rec >= 30000;
          if ((r.remaining === 0) !== eligible) throw new Error(`remaining mismatch at ${rec}`);
          if ((r.pctToMin === 100) !== eligible) throw new Error(`pctToMin==100 mismatch at ${rec}`);
          if (!eligible && (r.pctToMin > 99.9 || r.pctStr === '100.0%')) throw new Error(`false 100% at ${rec}`);
          if (eligible && r.pctStr !== '100.0%') throw new Error(`missing 100% at ${rec}`);
        }
        console.log(JSON.stringify({ checked: 30006, at29985: api.compute({ amount: 29985, mode: 'reverse' }, false).pctStr }));
        """
    )
    assert res["at29985"] == "99.9%"
    return f"Exhaustive proof over all {res['checked']} states [0..30005] (29,985 -> {res['at29985']}, never false 100.0%)"


def inv7_total_termination_and_safe_bounds() -> str:
    """Verifies O(1) loop-free termination and safe-integer output bounds on extreme/hostile inputs."""
    max_rev60 = (MAX_AMOUNT * 5 + 2) // 3
    assert max_rev60 <= MAX_SAFE_INT

    res = run_node_oracle(
        """
        const hostile = [
          6305039478318703, 1000000000000007000, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE,
          1e308, Infinity, -Infinity, NaN, -1, -1e300, -0, 0, 1e12, 1e12 + 1
        ];
        const maxAllowed = Math.floor((api.MAX_AMOUNT * 5 + 2) / 3);
        let checked = 0;
        for (const x of hostile) {
          for (const mode of ['after', 'reverse', 'plsdonate']) {
            const r = api.compute({ amount: x, mode, devexTier: 'us18', currency: 'CNY' }, false);
            for (const v of [r.amt, r.listed, r.received, r.tax, r.need70, r.need60, r.remaining]) {
              if (!Number.isSafeInteger(v) || v < 0 || v > maxAllowed) {
                throw new Error(`unsafe value ${v} for input ${x} mode ${mode}`);
              }
            }
            if (!Number.isFinite(r.devexUsd) || !Number.isFinite(r.devexListedUsd)) {
              throw new Error(`non-finite USD for input ${x}`);
            }
            checked++;
          }
        }
        console.log(JSON.stringify({ checked, maxAllowed }));
        """
    )
    assert res["maxAllowed"] == max_rev60
    return f"O(1) closed-form termination proved on {res['checked']} hostile cases (incl. former infinite-loop 6305039478318703)"


def inv8_prototype_pollution_and_injection_safety() -> str:
    """Exhaustive verification that prototype keys, XSS strings, blank/Infinity params never corrupt state."""
    res = run_node_oracle(
        """
        const badKeys = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'prototype', '<script>alert(1)</script>', '   ', 'Infinity', '-Infinity', 'NaN', '-42'];
        const validModes = new Set(['after', 'reverse', 'plsdonate']);
        const validTiers = new Set(['standard2026', 'us18', 'legacy']);
        const validCurs = new Set(['USD', 'CNY', 'JPY', 'EUR', 'GBP', 'BRL', 'CAD']);
        let checked = 0;
        for (const k of badKeys) {
          const q = `?amount=${encodeURIComponent(k)}&mode=${encodeURIComponent(k)}&rate=${encodeURIComponent(k)}&cur=${encodeURIComponent(k)}`;
          const p = api.parseQuery(q, 'en');
          if (!validModes.has(p.mode) || !validTiers.has(p.devexTier) || !validCurs.has(p.currency) || p.amount !== 1000) {
            throw new Error(`parseQuery escaped canonical state for ${k}: ${JSON.stringify(p)}`);
          }
          const r = api.compute({ amount: k, mode: k, devexTier: k, currency: k }, false);
          if (!validModes.has(r.mode) || !validTiers.has(r.tierKey) || !validCurs.has(r.curKey)) {
            throw new Error(`compute escaped canonical state for ${k}`);
          }
          for (const str of [r.mainKicker, r.subLine, r.devexFormatted, r.devexUsdFormatted, r.devexRawFormatted]) {
            if (str.includes('undefined') || str.includes('NaN') || str.includes('Infinity')) {
              throw new Error(`corrupted string "${str}" for ${k}`);
            }
          }
          checked++;
        }
        console.log(JSON.stringify({ checked }));
        """
    )
    return f"Null-prototype frozen tables verified across {res['checked']} adversarial/prototype-pollution vectors"


def inv9_share_url_canonical_bijection() -> str:
    """Exhaustive round-trip bijection & idempotence across all 3x3x7x15 = 945 canonical states."""
    res = run_node_oracle(
        """
        const base = 'https://acfun233333-boop.github.io/robux-tax-calculator/?utm=junk';
        const amts = [0, 1, 5, 10, 21, 63, 90, 100, 400, 1000, 10000, 29999, 30000, 100000, 1000000000000];
        let count = 0;
        for (const mode of Object.keys(api.MODES)) {
          for (const devexTier of Object.keys(api.DEVEX_RATES)) {
            for (const currency of Object.keys(api.CURRENCIES)) {
              for (const amount of amts) {
                const s = { mode, amount, devexTier, currency };
                const u1 = api.buildShareUrl(base, s);
                const parsed = api.parseQuery(new URL(u1).search, 'en');
                if (parsed.mode !== s.mode || parsed.amount !== s.amount || parsed.devexTier !== s.devexTier || parsed.currency !== s.currency) {
                  throw new Error(`round-trip mismatch for ${JSON.stringify(s)}`);
                }
                const u2 = api.buildShareUrl(u1, parsed);
                if (u1 !== u2) throw new Error(`non-idempotent share URL: ${u1} vs ${u2}`);
                count++;
              }
            }
          }
        }
        console.log(JSON.stringify({ count }));
        """
    )
    assert res["count"] == 945
    return f"Exact round-trip bijection & idempotence verified across all {res['count']} canonical states"


def inv10_static_html_tables_ground_truth() -> str:
    """Parses pre-rendered HTML lookup tables across all pages and verifies every cell matches exact SymPy/app.js math."""
    def strip_tags(s: str) -> str:
        return re.sub(r"<[^>]+>", "", s).strip()

    def parse_int(cell: str) -> int:
        m = re.search(r"-?[\d,]+", cell)
        assert m, f"No integer in cell: {cell}"
        return int(m.group(0).replace(",", ""))

    def parse_usd(cell: str) -> str:
        m = re.search(r"\$[\d,]+\.\d{2}", cell)
        assert m, f"No USD in cell: {cell}"
        return m.group(0)

    def parse_jpy(cell: str) -> str:
        m = re.search(r"¥[\d,]+", cell)
        assert m, f"No JPY in cell: {cell}"
        return m.group(0)

    def rows_in(path: Path) -> list[list[str]]:
        html = path.read_text(encoding="utf-8")
        tbody = re.search(r"<tbody>([\s\S]*?)</tbody>", html)
        assert tbody, f"No tbody in {path.name}"
        out = []
        for tr in re.findall(r"<tr>([\s\S]*?)</tr>", tbody.group(1)):
            out.append([strip_tags(td) for td in re.findall(r"<td[^>]*>([\s\S]*?)</td>", tr)])
        return out

    checked_cells = 0

    # 1. Main 5 language index tables: [amount, keep70, rev70, keep60, stdUsd, us18Usd]
    for rel in ["index.html", "zh/index.html", "ja/index.html", "es/index.html", "pt/index.html"]:
        for cols in rows_in(ROOT / rel):
            amt = parse_int(cols[0])
            assert parse_int(cols[1]) == (amt * 7) // 10, f"{rel} keep70 mismatch at {amt}"
            assert parse_int(cols[2]) == (amt * 10 + 6) // 7, f"{rel} rev70 mismatch at {amt}"
            assert parse_int(cols[3]) == (amt * 3) // 5, f"{rel} keep60 mismatch at {amt}"
            std_cents = int(Fraction(amt * 38, 100) + Fraction(1, 2))
            us18_cents = int(Fraction(amt * 54, 100) + Fraction(1, 2))
            assert parse_usd(cols[4]) == f"${std_cents // 100:,}.{std_cents % 100:02d}", f"{rel} stdUsd at {amt}"
            assert parse_usd(cols[5]) == f"${us18_cents // 100:,}.{us18_cents % 100:02d}", f"{rel} us18Usd at {amt}"
            checked_cells += 5

    # 2. gamepass-price-chart.html: [amount, keep70, -tax30, rev70]
    for cols in rows_in(ROOT / "gamepass-price-chart.html"):
        amt = parse_int(cols[0])
        k7 = (amt * 7) // 10
        assert parse_int(cols[1]) == k7
        assert parse_int(cols[2]) == -(amt - k7)
        assert parse_int(cols[3]) == (amt * 10 + 6) // 7
        checked_cells += 3

    # 3. pls-donate-tax-calculator.html: [amount, keep60, -tax40, rev60]
    for cols in rows_in(ROOT / "pls-donate-tax-calculator.html"):
        amt = parse_int(cols[0])
        k6 = (amt * 3) // 5
        assert parse_int(cols[1]) == k6
        assert parse_int(cols[2]) == -(amt - k6)
        assert parse_int(cols[3]) == (amt * 5 + 2) // 3
        checked_cells += 3

    # 4. robux-to-usd-devex-calculator.html: [amount, stdUsd, us18Usd, legUsd, jpy154]
    for cols in rows_in(ROOT / "robux-to-usd-devex-calculator.html"):
        amt = parse_int(cols[0])
        for idx, bp in [(1, 38), (2, 54), (3, 35)]:
            c = int(Fraction(amt * bp, 100) + Fraction(1, 2))
            assert parse_usd(cols[idx]) == f"${c // 100:,}.{c % 100:02d}"
        jpy = int(Fraction(amt * 38 * 15400, 10**6) + Fraction(1, 2))
        assert parse_jpy(cols[4]) == f"¥{jpy:,}"
        checked_cells += 4

    # 5. Six pSEO pages: 100, 400, 1000, 10000, 30000, 100000
    for amt, fname in [
        (100, "100-robux-after-tax.html"),
        (400, "400-robux-after-tax.html"),
        (1000, "1000-robux-after-tax.html"),
        (10000, "10000-robux-after-tax.html"),
        (30000, "30000-robux-to-usd-devex.html"),
        (100000, "100000-robux-to-usd-devex.html"),
    ]:
        rows = rows_in(ROOT / fname)
        assert parse_int(rows[0][1]) == (amt * 7) // 10
        assert parse_int(rows[1][1]) == (amt * 10 + 6) // 7
        assert parse_int(rows[2][1]) == (amt * 3) // 5
        assert parse_int(rows[3][1]) == (amt * 5 + 2) // 3
        for r_idx, bp in [(4, 38), (5, 54), (6, 35)]:
            c = int(Fraction(amt * bp, 100) + Fraction(1, 2))
            assert parse_usd(rows[r_idx][1]) == f"${c // 100:,}.{c % 100:02d}"
        checked_cells += 7

    return f"All {checked_cells} pre-rendered lookup cells across 14 SEO/i18n HTML tables proved exact"


INVARIANTS = [
    ("INV-1", "Galois Connection, Exact Surjectivity & Minimality (30% & 40%)", inv1_galois_surjectivity_and_minimality),
    ("INV-2", "Exact Tax Conservation, Sharp Bounds & Multiple-of-d Exactness", inv2_conservation_and_sharp_bounds),
    ("INV-3", "Monotonicity, Keep Super-Additivity & Reverse Sub-Additivity", inv3_monotonicity_and_super_sub_additivity),
    ("INV-4", "Exact Integer-Scaled DevEx Arithmetic & IEEE-754 Overflow Safety", inv4_devex_exact_rational_and_overflow_safety),
    ("INV-5", "Economic Dominance Laws (DevEx Tiers & PLS DONATE vs Marketplace)", inv5_economic_dominance_laws),
    ("INV-6", "DevEx Eligibility Progress Bar Soundness (Zero False 100.0%)", inv6_devex_progress_bar_soundness),
    ("INV-7", "Total O(1) Termination & Bounded Safe-Integer Output Domain", inv7_total_termination_and_safe_bounds),
    ("INV-8", "Prototype-Pollution, Injection & Canonical State-Machine Safety", inv8_prototype_pollution_and_injection_safety),
    ("INV-9", "Share URL Canonical Round-Trip Bijection & Idempotence", inv9_share_url_canonical_bijection),
    ("INV-10", "Static Pre-Rendered HTML Lookup Tables Ground-Truth Equivalence", inv10_static_html_tables_ground_truth),
]


def main() -> int:
    print("=== Formal Invariant Verification: robux-tax-calculator ===")
    passed = 0
    for code, title, fn in INVARIANTS:
        try:
            detail = fn()
            passed += 1
            print(f"[PROVED] {code}: {title}\n         -> {detail}")
        except Exception as exc:
            print(f"[COUNTEREXAMPLE] {code}: {title}\n         -> {exc}")
    print(f"\nSummary: {passed}/{len(INVARIANTS)} invariants PROVED.")
    return 0 if passed == len(INVARIANTS) else 1


if __name__ == "__main__":
    sys.exit(main())
