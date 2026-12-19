// Generic market data research plumbing. Raw daily bars in, raw daily bars
// out. No indicators, no opinions, no decisions: any interpretation is code
// you write yourself in src/strategy.mjs.
//
// Default source is Yahoo Finance's public chart endpoint, which needs no
// key. It is unofficial and can change or rate limit without notice, so
// check the provider's terms for your use and swap in a data provider you
// have an agreement with if you need reliability. The shape to return is
// documented below, so swapping providers is one function.
//
// Bar shape: { t, date, open, high, low, close, volume }
//   t is unix seconds, date is YYYY-MM-DD (UTC).
import { cleanSymbol, logStage } from './config.mjs';

export { cleanSymbol };

const RANGES = new Set(['1mo', '3mo', '6mo', '1y', '2y', '5y', '10y', 'max']);
const cache = new Map();

export function cleanRange(raw) {
  const r = String(raw || '1y');
  return RANGES.has(r) ? r : null;
}

export async function fetchDailyCandles(symbol, range = '1y') {
  const sym = cleanSymbol(symbol);
  const rng = cleanRange(range);
  if (!sym) { const e = new Error('invalid symbol'); e.status = 400; throw e; }
  if (!rng) { const e = new Error('invalid range, use one of: ' + [...RANGES].join(', ')); e.status = 400; throw e; }

  const key = sym + ':' + rng;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.bars;

  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(sym) + '?range=' + rng + '&interval=1d';
  // Retry transient failures only (network error, timeout, HTTP 5xx). A 4xx
  // answer is final, so a rate limit or bad symbol never gets hammered.
  let j = null;
  for (let attempt = 1; attempt <= 3 && !j; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000),
        headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) { const e = new Error(sym + ' candles HTTP ' + r.status); e.status = r.status; throw e; }
      j = await r.json();
    } catch (e) {
      const transient = !e.status || e.status >= 500;
      if (!transient || attempt === 3) { e.status = e.status && e.status < 500 ? e.status : 502; throw e; }
      logStage('candle_retry', { symbol: sym, attempt });
      await new Promise(res => setTimeout(res, attempt * 900));
    }
  }
  const result = j.chart && j.chart.result && j.chart.result[0];
  const q = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
  if (!result || !q || !Array.isArray(result.timestamp)) {
    const e = new Error(sym + ' candles unreadable'); e.status = 502; throw e;
  }
  const bars = result.timestamp
    .map((t, i) => ({ t, date: new Date(t * 1000).toISOString().slice(0, 10),
      open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] || 0 }))
    .filter(b => b.close > 0 && b.high > 0 && b.low > 0)
    .sort((a, b) => a.t - b.t);
  cache.set(key, { at: Date.now(), bars });
  logStage('candles_fetched', { symbol: sym, range: rng, bars: bars.length });
  return bars;
}

// The strategy and backtest must not treat an in-progress US session as a
// closed daily bar. Before 4:15pm Eastern, today's bar is left out of signal
// math; the Market page can still show the raw series, and soft-exit checks
// can still use the latest reported price. This is a US-equity assumption,
// stated in the README rather than hidden in code.
export function closedDailyBars(bars, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now).map(x => [x.type, x.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const minutes = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return minutes < 16 * 60 + 15 ? bars.filter(b => b.date < today) : bars.filter(b => b.date <= today);
}
