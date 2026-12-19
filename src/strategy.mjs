// PLACEHOLDER STRATEGY. Read this before you touch anything.
//
// This is a plain EMA crossover, the trading equivalent of "hello world."
// It is here so the platform has something to run end to end: data in,
// signal out, paper fill, soft exits, journal entry, backtest. It is not
// a recommendation, it has no proven edge, and nobody behind this
// platform claims it makes money. EMA crossovers whipsaw badly in
// sideways markets. Expect that.
//
// Your strategy replaces this file. Keep the interface:
//
//   signalFor(bars, settings) -> { direction: 'long'|null, reason, values } | null
//
// bars are closed daily bars only, oldest first, causal: the last bar is
// the most recent close and nothing after it exists yet.

export function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let out = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const series = Array(period - 1).fill(null).concat(out);
  for (let i = period; i < values.length; i++) {
    out = values[i] * k + out * (1 - k);
    series.push(out);
  }
  return series;
}

// PLACEHOLDER: fast EMA crossing above slow EMA on the last closed bar.
export function signalFor(bars, settings = {}) {
  const fast = settings.fastEma ?? 12;
  const slow = settings.slowEma ?? 26;
  if (!Array.isArray(bars) || bars.length < slow + 2) return null;
  const closes = bars.map(b => b.close);
  const f = ema(closes, fast), s = ema(closes, slow);
  const i = bars.length - 1;
  if (f[i] == null || s[i] == null || f[i - 1] == null || s[i - 1] == null) return null;
  const values = { close: closes[i], date: bars[i].date,
    emaFast: +f[i].toFixed(4), emaSlow: +s[i].toFixed(4),
    emaFastPrev: +f[i - 1].toFixed(4), emaSlowPrev: +s[i - 1].toFixed(4),
    fastPeriod: fast, slowPeriod: slow };
  if (f[i - 1] <= s[i - 1] && f[i] > s[i]) {
    return { direction: 'long', values,
      reason: `Placeholder EMA crossover: EMA${fast} crossed above EMA${slow} on the ${bars[i].date} close. This is example code with no proven edge.` };
  }
  return { direction: null, values, reason: 'No placeholder crossover on the last closed bar.' };
}

export const STRATEGY_LABEL =
  'Placeholder EMA crossover (example code, not a recommendation, no proven edge)';
