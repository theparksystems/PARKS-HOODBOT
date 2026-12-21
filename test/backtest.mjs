// CSV backtester tests: synthetic fixture only, generated in this file.
// No real market data, no network, no key. The fixture is a deterministic
// pseudo random walk with trend segments, built so the placeholder EMA
// crossover actually trades. Run: npm test
import { parseBarsCsv, runCsvBacktest, tradeMetrics } from '../src/backtest.mjs';

let passed = 0;
function check(name, ok, detail = '') {
  if (!ok) { console.error('FAIL:', name, detail); process.exitCode = 1; }
  else { passed += 1; console.log('ok:', name); }
}

// Deterministic fixture: seeded LCG walk, weekday bars, three years.
function fixtureCsv(days = 780) {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const rows = ['date,open,high,low,close,volume'];
  let price = 100;
  const d = new Date(Date.UTC(2022, 0, 3));
  let made = 0;
  while (made < days) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      // Trend regime flips every ~120 bars so crossovers fire both ways.
      const regime = Math.floor(made / 120) % 2 === 0 ? 0.0018 : -0.0012;
      const drift = regime + (rnd() - 0.5) * 0.02;
      const open = price;
      const close = Math.max(5, open * (1 + drift));
      const high = Math.max(open, close) * (1 + rnd() * 0.006);
      const low = Math.min(open, close) * (1 - rnd() * 0.006);
      rows.push(`${d.toISOString().slice(0, 10)},${open.toFixed(2)},${high.toFixed(2)},${low.toFixed(2)},${close.toFixed(2)},${100000 + Math.floor(rnd() * 50000)}`);
      price = close;
      made += 1;
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return rows.join('\n');
}

const csv = fixtureCsv();
const { bars, errors } = parseBarsCsv(csv);
check('fixture parses clean', errors.length === 0 && bars.length === 780, `bars=${bars.length} errors=${errors.length}`);
check('bars sorted oldest first with t set', bars[0].date < bars[bars.length - 1].date && bars.every(b => Number.isFinite(b.t)));

const out = runCsvBacktest(bars, {});
check('placeholder trades happened', out.all.trades > 0, JSON.stringify(out.all));
check('digest has the headline numbers',
  Number.isFinite(out.all.winRate) && Number.isFinite(out.all.expectancyPct) &&
  Number.isFinite(out.all.totalReturnPct) && Number.isFinite(out.all.maxDrawdownPct) &&
  out.all.maxDrawdownPct <= 0);
check('profit factor defined or honestly null', out.all.profitFactor === null || out.all.profitFactor > 0);
check('annual split covers trade years', Object.keys(out.all.annualReturnsPct).length >= 1);
const wf = out.walkForward;
check('walk forward sides sum to the whole, never blended',
  wf.inSample.trades + wf.outOfSample.trades === out.all.trades && wf.blended === false,
  `is=${wf.inSample.trades} oos=${wf.outOfSample.trades} all=${out.all.trades}`);
check('walk forward windows are ordered', wf.inSample.to === out.splitDate && wf.outOfSample.from === out.splitDate);
check('digest text carries the required lines',
  /Trades \d+ \| win /.test(out.digest) && out.digest.includes('Annual:') &&
  out.digest.includes('WF in sample') && out.digest.includes('WF out of sample') &&
  out.digest.includes('never blended'));
check('deterministic: same input, same digest', runCsvBacktest(bars, {}).digest === out.digest);

// Explicit split date is honored.
const split = runCsvBacktest(bars, { splitDate: '2023-07-01' });
check('explicit split date honored', split.splitDate === '2023-07-01' &&
  split.walkForward.inSample.trades + split.walkForward.outOfSample.trades === split.all.trades);

// Metrics math against a hand computed set: +10% then -10% at 25% sizing.
// Equity 100 -> 102.50 -> 99.9375; total -0.0625%; maxDD -2.5%; PF 1.
const m = tradeMetrics([
  { entryDate: '2022-02-01', exitDate: '2022-03-01', returnPct: 10 },
  { entryDate: '2023-02-01', exitDate: '2023-03-01', returnPct: -10 },
]);
check('metrics math known answer', m.trades === 2 && m.winRate === 50 && m.expectancyPct === 0 &&
  m.profitFactor === 1 && m.totalReturnPct === -0.06 && m.maxDrawdownPct === -2.5 &&
  m.annualReturnsPct['2022'] === 2.5 && m.annualReturnsPct['2023'] === -2.5, JSON.stringify(m));

// Parser rejects junk plainly instead of guessing.
for (const [name, bad] of [
  ['empty csv refused', ''],
  ['missing close column refused', 'date,open,high,low\n2022-01-03,1,1,1'],
  ['too few bars refused', 'date,open,high,low,close\n2022-01-03,1,1,1,1'],
]) {
  let threw = false;
  try { parseBarsCsv(bad); } catch { threw = true; }
  check(name, threw);
}
// One bad row is reported, not fatal, and not silently dropped.
const withBad = csv.split('\n'); withBad[10] = 'not-a-date,x,x,x,x,x';
const parsed2 = parseBarsCsv(withBad.join('\n'));
check('bad row reported and skipped', parsed2.errors.length === 1 && parsed2.bars.length === 779);

console.log(`backtest suite: ${passed} checks passed`);
if (process.exitCode) console.error('backtest suite: FAILURES above');
