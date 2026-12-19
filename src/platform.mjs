// Deterministic platform core: risk fences, paper account, bot managed
// soft exits, journal, and an honest backtest. No model touches any of
// this. Code computes every number; a model only explains finished facts.
//
// Paper by default, and in this build paper is all there is. Live order
// submission stays the disabled stub in orders.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, loadJson, saveJson } from './config.mjs';
import { signalFor } from './strategy.mjs';

export const SETTINGS = {
  // Fences you set. Defaults are conservative placeholders, not advice.
  dollarFence: num(process.env.DOLLAR_FENCE, 1000),       // total paper capital at risk
  maxPositionPct: clamp(num(process.env.MAX_POSITION_PCT, 25), 1, 100),
  maxPositions: Math.max(1, Math.floor(num(process.env.MAX_POSITIONS, 4))),
  stopPct: clamp(num(process.env.STOP_PCT, 5), 0.5, 50),
  targetPct: clamp(num(process.env.TARGET_PCT, 10), 0.5, 200),
  costBps: clamp(num(process.env.COST_BPS, 10), 0, 200),  // per side, backtest and paper
  fastEma: clamp(Math.floor(num(process.env.FAST_EMA, 12)), 2, 250),
  slowEma: clamp(Math.floor(num(process.env.SLOW_EMA, 26)), 3, 500),
  exitCheckMinutes: clamp(Math.floor(num(process.env.EXIT_CHECK_MINUTES, 15)), 5, 60),
};
if (SETTINGS.fastEma >= SETTINGS.slowEma) { SETTINGS.fastEma = 12; SETTINGS.slowEma = 26; }
function num(v, d) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; }
function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

const FILE = path.join(DATA_DIR, 'paper.json');
export function loadPaper() {
  if (!fs.existsSync(FILE)) return { cash: SETTINGS.dollarFence, positions: [], journal: [], seen: {}, lastCheckAt: null, lastReads: [] };
  const p = loadJson(FILE);
  if (!p || !Array.isArray(p.positions) || !Array.isArray(p.journal)) {
    // Fail closed. A corrupt book is a stopped book, never a fresh one.
    return { corrupt: true, cash: 0, positions: [], journal: [], seen: {} };
  }
  return p;
}
function save(p) { saveJson(FILE, p); return p; }
function note(p, level, title, text) {
  p.journal.unshift({ at: new Date().toISOString(), level, title, text });
  p.journal = p.journal.slice(0, 500);
}

// Soft exits: fractional positions can't carry broker stop or limit legs,
// so the server watches quotes itself. Be honest about the tradeoff: this
// only works while the server is up and data is reachable, and a gap
// through the stop exits at the first price actually seen, not the stop.
export function checkSoftExits(p, quotes) {
  const exits = [];
  for (const pos of p.positions.filter(x => x.status === 'open')) {
    const q = quotes[pos.symbol];
    if (!Number.isFinite(q) || q <= 0) continue;   // no quote, no guess
    pos.lastExitCheckAt = new Date().toISOString();
    pos.lastExitPrice = q;
    const hit = q <= pos.stopPrice ? 'stop' : q >= pos.targetPrice ? 'target' : null;
    if (!hit) continue;
    const fill = q * (1 - SETTINGS.costBps / 10000);
    pos.status = 'closed'; pos.exitReason = hit; pos.exitPrice = +fill.toFixed(4);
    pos.closedAt = new Date().toISOString();
    pos.pnl = +((fill - pos.entryPrice) * pos.quantity).toFixed(2);
    p.cash = +(p.cash + fill * pos.quantity).toFixed(2);
    exits.push(pos);
    note(p, 'exit', `Paper ${hit} ${pos.symbol}`,
      `Soft ${hit} fired at the price seen, ${q}. Paper fill ${pos.exitPrice} after costs, P&L ${pos.pnl}.`);
  }
  return exits;
}

// Reading is separate from trading the paper book. Chat and explanations use
// this function, so asking a question can never open, close, or rewrite a
// position as a side effect.
export function readSymbols(symbols, barsBySymbol = {}, dataErrors = {}) {
  return symbols.map(symbol => {
    if (dataErrors[symbol]) return { symbol, signal: null, values: null,
      reason: 'Market data is unavailable for this symbol right now, so the platform made no signal and guessed at no price.' };
    const sig = signalFor(barsBySymbol[symbol] || [], SETTINGS);
    return { symbol, signal: sig?.direction || null,
      reason: sig?.reason || 'Not enough closed daily bars to evaluate the placeholder rule.',
      values: sig?.values || null };
  });
}

export function runCheck({ symbols, barsBySymbol, quotes = {}, killed = false, dataErrors = {}, recordRead = true }) {
  const p = loadPaper();
  if (p.corrupt) return { ok: false, error: 'paper book unreadable, failing closed' };
  const exits = checkSoftExits(p, quotes);
  const reads = readSymbols(symbols, barsBySymbol, dataErrors), opened = [];
  for (const read of reads) {
    const symbol = read.symbol;
    const sig = read.signal ? { direction: read.signal, reason: read.reason, values: read.values } : null;
    if (!sig?.direction || killed) continue;
    const key = `${symbol}:${sig.values.date}`;          // duplicate protection
    if (p.seen[key]) continue;
    if (p.positions.some(x => x.symbol === symbol && x.status === 'open')) continue;
    if (p.positions.filter(x => x.status === 'open').length >= SETTINGS.maxPositions) continue;
    const equity = p.cash + p.positions.filter(x => x.status === 'open')
      .reduce((a, x) => a + x.quantity * (quotes[x.symbol] || x.entryPrice), 0);
    const budget = Math.min(p.cash, equity * SETTINGS.maxPositionPct / 100);
    const px = quotes[symbol];
    if (!Number.isFinite(px) || px <= 0 || budget < 1) continue;
    const fill = px * (1 + SETTINGS.costBps / 10000);
    const pos = { symbol, status: 'open', enteredAt: new Date().toISOString(),
      signalDate: sig.values.date, entryPrice: +fill.toFixed(4),
      quantity: +(budget / fill).toFixed(6),
      stopPrice: +(fill * (1 - SETTINGS.stopPct / 100)).toFixed(4),
      targetPrice: +(fill * (1 + SETTINGS.targetPct / 100)).toFixed(4),
      exitMode: 'bot managed soft exits, server watches quotes', reason: sig.reason };
    p.cash = +(p.cash - budget).toFixed(2);
    p.positions.push(pos); p.seen[key] = true; opened.push(pos);
    note(p, 'entry', `Paper long ${symbol}`, `${sig.reason} Paper fill ${pos.entryPrice}, stop ${pos.stopPrice}, target ${pos.targetPrice}.`);
  }
  // The exit watcher checks only open symbols. It must not overwrite the
  // configured-symbol read the Overview page labels as the latest check.
  if (recordRead) { p.lastCheckAt = new Date().toISOString(); p.lastReads = reads; }
  save(p);
  return { ok: true, paper: true, checkedAt: new Date().toISOString(), reads, opened, exits, dataErrors,
    book: { cash: p.cash, open: p.positions.filter(x => x.status === 'open') } };
}

// Honest backtest rules, baked in rather than left as options:
// closed bars only, signal on day N fills at day N+1 open, costs both
// sides, soft stop fills at the open if the bar gapped through it, one
// position at a time, and the second half reported separately so a rule
// that only worked years ago can't hide. It also carries a testing count
// you pass in, because the twentieth rule you try needs a higher bar
// than the first.
export function backtest(bars, { testingCount = 1, settings = SETTINGS } = {}) {
  const trades = []; let pos = null;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i];
    if (pos) {
      const stopHit = bar.low <= pos.stopPrice, targetHit = bar.high >= pos.targetPrice;
      if (stopHit || targetHit) {
        // If both hit in one daily bar we don't know the order. Take the stop.
        const raw = stopHit ? Math.min(bar.open, pos.stopPrice) : Math.max(bar.open, pos.targetPrice);
        const fill = raw * (1 - settings.costBps / 10000);
        trades.push({ ...pos, exitDate: bar.date, exitPrice: +fill.toFixed(4),
          exitReason: stopHit ? 'stop' : 'target',
          returnPct: +(((fill / pos.entryPrice) - 1) * 100).toFixed(3) });
        pos = null; continue;
      }
    }
    if (!pos) {
      const sig = signalFor(bars.slice(0, i), settings);   // yesterday's close only
      if (sig?.direction === 'long') {
        const fill = bar.open * (1 + settings.costBps / 10000);
        pos = { entryDate: bar.date, entryPrice: +fill.toFixed(4),
          stopPrice: +(fill * (1 - settings.stopPct / 100)).toFixed(4),
          targetPrice: +(fill * (1 + settings.targetPct / 100)).toFixed(4) };
      }
    }
  }
  const stats = t => {
    if (!t.length) return { trades: 0 };
    const r = t.map(x => x.returnPct), wins = r.filter(x => x > 0);
    const grossW = wins.reduce((a, b) => a + b, 0), grossL = Math.abs(r.filter(x => x <= 0).reduce((a, b) => a + b, 0));
    return { trades: t.length, meanPct: +(r.reduce((a, b) => a + b, 0) / r.length).toFixed(3),
      medianPct: +[...r].sort((a, b) => a - b)[Math.floor(r.length / 2)].toFixed(3),
      winRate: +(wins.length / r.length * 100).toFixed(1),
      profitFactor: grossL ? +(grossW / grossL).toFixed(2) : null,
      worstPct: Math.min(...r) };
  };
  const mid = bars[Math.floor(bars.length / 2)]?.date;
  const years = bars.length > 1 ? (bars[bars.length - 1].t - bars[0].t) / 31557600 : 0;
  return { placeholder: true, testingCount,
    warning: 'Placeholder EMA crossover. Past results prove nothing about the future, and a small trade count proves very little about the past either.',
    tradesPerYear: years ? +(trades.length / years).toFixed(2) : null,
    all: stats(trades), firstHalf: stats(trades.filter(t => t.entryDate < mid)),
    secondHalf: stats(trades.filter(t => t.entryDate >= mid)),
    openAtEnd: pos, trades };
}
