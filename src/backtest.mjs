// CSV backtester: bring your own data, get an honest digest.
//
// The design is borrowed from a simple rule: the engine crunches, nobody
// reads the lines. You import a CSV of your own daily bars, pick the one
// built in strategy (the placeholder EMA crossover in strategy.mjs,
// labeled placeholder everywhere it appears), and this module computes
// every number deterministically and hands back a one screen digest:
// trades, win rate, expectancy, profit factor, total return, max
// drawdown, an annual split, and a walk forward split with in sample
// and out of sample reported separately and never blended.
//
// No market data ships with this product. There is no bundled CSV, no
// sample bars, and no network fetch in this module. Your file stays in
// the request that carried it; nothing here writes it to disk.
//
// Trade rules are the platform's existing honest ones, reused from
// platform.mjs, not reinvented: closed bars only, a signal on one close
// fills at the next open, costs on both sides, a gap through the stop
// fills at the open, a bar that hits both exits counts as the stop, one
// position at a time. Walk forward here means: the same frozen rules run
// over the whole file once, trades are assigned to in sample or out of
// sample by their entry date against the split date, and each side gets
// its own metrics. Nothing is refit at the split. The EMA warmup uses
// bars before the split, which is stated rather than hidden.
import { backtest, SETTINGS } from './platform.mjs';
import { STRATEGY_LABEL } from './strategy.mjs';

export const MAX_CSV_BYTES = 10 * 1024 * 1024;
export const SIZE_PCT = 25;   // digest equity curve sizing, stated on the digest

const REQUIRED = ['date', 'open', 'high', 'low', 'close'];

// Parse a CSV of daily bars. Header row required, names case insensitive:
// date, open, high, low, close, and volume if you have it. Dates may be
// YYYY-MM-DD or any string Date.parse understands. Rows may be in any
// order; they come back sorted oldest first, duplicate dates keep the
// last row. Bad rows are collected as errors, never silently dropped.
export function parseBarsCsv(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw Object.assign(new Error('The CSV is empty. Choose a file with a header row and one row per day.'), { status: 400 });
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
    throw Object.assign(new Error('That CSV is over the 10 MB import limit.'), { status: 413 });
  }
  const lines = text.split(/\r?\n/).filter(l => l.trim().length);
  const header = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/^"|"$/g, ''));
  const col = {};
  for (const name of REQUIRED) {
    col[name] = header.indexOf(name);
    if (col[name] < 0) {
      throw Object.assign(new Error(`The CSV needs a "${name}" column. Found: ${header.join(', ') || '(nothing)'}.`), { status: 400 });
    }
  }
  col.volume = header.indexOf('volume');
  const byDate = new Map();
  const errors = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(',').map(c => c.trim().replace(/^"|"$/g, ''));
    const rawDate = cells[col.date];
    const t = Date.parse(rawDate);
    const o = Number(cells[col.open]), h = Number(cells[col.high]),
          l = Number(cells[col.low]), c = Number(cells[col.close]);
    const v = col.volume >= 0 && cells[col.volume] !== '' ? Number(cells[col.volume]) : null;
    if (!rawDate || !Number.isFinite(t) || ![o, h, l, c].every(Number.isFinite) ||
        o <= 0 || h <= 0 || l <= 0 || c <= 0 || (v !== null && !Number.isFinite(v))) {
      errors.push(`line ${i + 1}: could not read that row as a daily bar`);
      continue;
    }
    const date = new Date(t).toISOString().slice(0, 10);
    byDate.set(date, { date, t: Math.floor(t / 1000), open: o, high: h, low: l, close: c,
      volume: v ?? 0 });
  }
  const bars = [...byDate.values()].sort((a, b) => a.t - b.t);
  if (bars.length < 30) {
    throw Object.assign(new Error(`Only ${bars.length} readable daily bars. The placeholder needs at least 30 to warm up its slow EMA, and a backtest wants far more than that to mean anything.`), { status: 400 });
  }
  return { bars, errors };
}

// Metrics over a set of closed trades, computed on an equity curve that
// risks SIZE_PCT of the running balance per trade. Deterministic: same
// trades in, same numbers out, every time.
export function tradeMetrics(trades) {
  if (!trades.length) {
    return { trades: 0, winRate: null, expectancyPct: null, profitFactor: null,
      totalReturnPct: 0, maxDrawdownPct: 0, annualReturnsPct: {} };
  }
  const r = trades.map(x => x.returnPct);
  const wins = r.filter(x => x > 0), losses = r.filter(x => x <= 0);
  const grossW = wins.reduce((a, b) => a + b, 0);
  const grossL = Math.abs(losses.reduce((a, b) => a + b, 0));
  let equity = 100, peak = 100, maxDD = 0;
  const yearEnd = {};
  for (const t of trades) {
    equity *= 1 + (SIZE_PCT / 100) * (t.returnPct / 100);
    peak = Math.max(peak, equity);
    maxDD = Math.min(maxDD, (equity / peak - 1) * 100);
    yearEnd[t.exitDate.slice(0, 4)] = equity;
  }
  const annual = {};
  let prev = 100;
  for (const y of Object.keys(yearEnd).sort()) {
    annual[y] = +((yearEnd[y] / prev - 1) * 100).toFixed(2);
    prev = yearEnd[y];
  }
  return { trades: trades.length,
    winRate: +(wins.length / r.length * 100).toFixed(1),
    expectancyPct: +(r.reduce((a, b) => a + b, 0) / r.length).toFixed(3),
    profitFactor: grossL ? +(grossW / grossL).toFixed(2) : null,
    totalReturnPct: +((equity / 100 - 1) * 100).toFixed(2),
    maxDrawdownPct: +maxDD.toFixed(2),
    annualReturnsPct: annual };
}

// Run the placeholder over imported bars and build the digest.
// splitDate defaults to the midpoint bar's date. In sample and out of
// sample are reported side by side and never averaged together.
export function runCsvBacktest(bars, { splitDate = null, testingCount = 1, settings = SETTINGS } = {}) {
  const mid = bars[Math.floor(bars.length / 2)].date;
  const split = splitDate && /^\d{4}-\d{2}-\d{2}$/.test(splitDate) ? splitDate : mid;
  const raw = backtest(bars, { testingCount, settings });
  const trades = raw.trades;
  const isTrades = trades.filter(t => t.entryDate < split);
  const oosTrades = trades.filter(t => t.entryDate >= split);
  const all = tradeMetrics(trades);
  const result = {
    strategy: STRATEGY_LABEL,
    placeholder: true,
    paperOnly: true,
    bars: bars.length,
    from: bars[0].date,
    to: bars[bars.length - 1].date,
    splitDate: split,
    sizePct: SIZE_PCT,
    costBpsPerSide: settings.costBps,
    stopPct: settings.stopPct,
    targetPct: settings.targetPct,
    testingCount,
    warning: 'Placeholder EMA crossover on your own imported data. Past results prove nothing about the future, and a small trade count proves very little about the past either.',
    all,
    walkForward: {
      inSample: { from: bars[0].date, to: split, ...tradeMetrics(isTrades) },
      outOfSample: { from: split, to: bars[bars.length - 1].date, ...tradeMetrics(oosTrades) },
      blended: false,
      note: 'Same frozen rules, no refitting at the split. Trades are assigned by entry date; the EMA warmup uses bars before the split. The two sides are never averaged together.',
    },
    trades,
    openAtEnd: raw.openAtEnd,
  };
  result.digest = digestText(result);
  return result;
}

const fmt = (x, nd = 2) => x === null || x === undefined ? 'n/a' : (x >= 0 ? '+' : '') + Number(x).toFixed(nd);

// The one screen summary, in the same spirit as a run digest anywhere
// else in PARKS tooling: the headline numbers, the annual split, and
// the walk forward lines. Nothing else competes with them.
export function digestText(r) {
  const m = r.all;
  const annual = Object.entries(m.annualReturnsPct)
    .map(([y, v]) => `${y} ${fmt(v)}%`).join(', ') || 'none';
  const wf = (label, w) =>
    `WF ${label} ${w.from}..${w.to}: ${w.trades} trades, win ${w.winRate ?? 'n/a'}%, ` +
    `exp ${fmt(w.expectancyPct, 3)}%/trade, PF ${w.profitFactor ?? 'n/a'}, ` +
    `total ${fmt(w.totalReturnPct)}%, maxDD ${fmt(w.maxDrawdownPct)}%`;
  return [
    `# CSV backtest: ${r.strategy}`,
    `Window ${r.from} to ${r.to} | ${r.bars} daily bars (your import) | sizing ${r.sizePct}% | cost ${r.costBpsPerSide} bps/side | stop ${r.stopPct}% target ${r.targetPct}%`,
    `Trades ${m.trades} | win ${m.winRate ?? 'n/a'}% | exp ${fmt(m.expectancyPct, 3)}%/trade | PF ${m.profitFactor ?? 'n/a'} | total ${fmt(m.totalReturnPct)}% | maxDD ${fmt(m.maxDrawdownPct)}%`,
    `Annual: ${annual}`,
    wf('in sample', r.walkForward.inSample),
    wf('out of sample', r.walkForward.outOfSample),
    'In sample and out of sample are reported separately and never blended.',
    r.warning,
  ].join('\n');
}
