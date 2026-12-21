// PARKS HOODBOT server (paper only, placeholder strategy).
// Zero dependencies, Node 20+.
//
// Code pulls daily bars, computes every number, applies the placeholder EMA
// rule or yours, sizes paper positions inside fences, watches soft exits,
// and journals what happened. An optional model explains a redacted packet
// of public market facts. Chat starts with a compact read-only tools menu
// and receives only the paper or public facts it asks code for. It never trades.
// No code path in this repository can place a real order. Not financial
// advice. You are responsible for anything you build on top of it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { APP_NAME, APP_VERSION, DRY_RUN, RESEARCH_SYMBOLS, ROOT, cleanSymbol, loadState, logStage, saveState, storageView } from './src/config.mjs';
import { completeConnect, listTools, mcpStatus, parsePastedRedirect, startConnect } from './src/mcp.mjs';
import { closedDailyBars, fetchDailyCandles } from './src/research.mjs';
import { STRATEGY_LABEL } from './src/strategy.mjs';
import { SETTINGS, backtest, loadPaper, readSymbols, runCheck } from './src/platform.mjs';
import { MAX_CSV_BYTES, parseBarsCsv, runCsvBacktest } from './src/backtest.mjs';
import { answerChat, buildPacket, dueSession, explain, modelStatus } from './src/model.mjs';

const PORT = Number(process.env.PORT || 3000);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  console.error('PORT must be a whole number between 0 and 65535, got: ' + process.env.PORT);
  process.exit(1);
}
const SESSION_MS = 12 * 60 * 60 * 1000;
const sessions = new Map();       // token -> expiresAt
const loginAttempts = new Map();  // ip -> { count, firstAt }

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}
function readBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) reject(Object.assign(new Error('body too large'), { status: 413 })); else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      let value;
      try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return reject(Object.assign(new Error('invalid JSON'), { status: 400 })); }
      // Every route here reads fields off an object. A null, array, or scalar
      // body is a client error, not a 500.
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return reject(Object.assign(new Error('JSON object body required'), { status: 400 }));
      }
      resolve(value);
    });
    req.on('error', reject);
  });
}
function authed(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)owner_session=([a-f0-9]{48})/);
  if (!m) return false;
  const exp = sessions.get(m[1]);
  if (!exp || exp < Date.now()) { sessions.delete(m[1]); return false; }
  return true;
}
function guard(req, res) {
  if (authed(req)) return true;
  json(res, 401, { error: 'owner login required' });
  return false;
}
function passwordMatches(given, expected) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}
// Rate limit key. x-forwarded-for is client supplied text unless a proxy we
// trust rewrites it, so trusting its first entry lets anyone rotate fake
// addresses and never hit the login limit. On Railway (which sets the
// RAILWAY_* variables itself) the edge proxy appends the real address, so
// the LAST entry is the one to key on. Anywhere else, key on the socket.
const ON_RAILWAY = Boolean(process.env.RAILWAY_ENVIRONMENT_NAME ||
  process.env.RAILWAY_SERVICE_ID || process.env.RAILWAY_PROJECT_ID);
function clientIp(req) {
  if (ON_RAILWAY) {
    const parts = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

// One symbol failing must not take the whole check down with it. Signal math
// gets closed bars only; the latest reported price is kept separately for
// paper fills and soft exits, and a failed symbol gets no guessed price.
async function loadMarket(symbols, range = '1y') {
  const barsBySymbol = {}, quotes = {}, dataErrors = {}, rawBySymbol = {};
  await Promise.all(symbols.map(async sym => {
    try {
      const raw = await fetchDailyCandles(sym, range);
      rawBySymbol[sym] = raw;
      barsBySymbol[sym] = closedDailyBars(raw);
      if (raw.length) quotes[sym] = raw[raw.length - 1].close;
      if (!raw.length) dataErrors[sym] = 'no daily bars returned';
    } catch (e) {
      barsBySymbol[sym] = [];
      dataErrors[sym] = String(e.message || 'market data unavailable').slice(0, 160);
    }
  }));
  return { barsBySymbol, quotes, dataErrors, rawBySymbol };
}
function money(n) { return Number.isFinite(n) ? '$' + Number(n).toFixed(2) : 'unknown'; }
function localFacts() {
  const p = loadPaper(), state = loadState();
  const open = p.positions.filter(x => x.status === 'open');
  const closed = p.positions.filter(x => x.status === 'closed');
  const book = p.corrupt
    ? 'The paper book file is unreadable, so the platform has failed closed. It will not trade the paper account or quietly start a fresh book. Restore or move the paper.json file in your data directory while the server is stopped.'
    : open.length
      ? `Your paper book holds ${open.map(x => `${x.symbol}, entered ${money(x.entryPrice)}, stop ${money(x.stopPrice)}, target ${money(x.targetPrice)}`).join('; ')}. Paper cash is ${money(p.cash)}. ${closed.length} paper position${closed.length === 1 ? '' : 's'} closed so far. The kill switch is ${state.killed ? 'on, so no new entries will open' : 'off'}.`
      : `Your paper book holds nothing right now. Paper cash is ${money(p.cash)}, and ${closed.length} paper position${closed.length === 1 ? '' : 's'} closed so far. The kill switch is ${state.killed ? 'on, so no new entries will open' : 'off'}.`;
  return { book,
    exits: open.length ? open.map(x => `${x.symbol} closes on paper at or below ${money(x.stopPrice)} or at or above ${money(x.targetPrice)}.`).join(' ') : 'Nothing is open, so no exit is armed right now.',
    fences: `Current fences: ${money(SETTINGS.dollarFence)} paper capital, at most ${SETTINGS.maxPositionPct}% in one position, at most ${SETTINGS.maxPositions} open positions, ${SETTINGS.stopPct}% stop, ${SETTINGS.targetPct}% target, and ${SETTINGS.costBps} bps of cost on each side.` };
}
function saveReport(session, answer, packet) {
  const state = loadState();
  const report = { at: new Date().toISOString(), session: session?.name || 'manual',
    provider: answer.provider, model: answer.model || null, explanation: answer.explanation,
    theory: answer.theory || null, note: answer.note || null, symbols: packet.symbols };
  saveState({ reports: [report, ...(Array.isArray(state.reports) ? state.reports : [])].slice(0, 30) });
  return report;
}
function paperSummary() {
  const p = loadPaper();
  return { corrupt: Boolean(p.corrupt), cash: p.cash,
    open: p.positions.filter(x => x.status === 'open'),
    closedCount: p.positions.filter(x => x.status === 'closed').length,
    journalCount: p.journal.length, lastCheckAt: p.lastCheckAt || null,
    lastReads: p.lastReads || [] };
}


// Read-only chat tools. The model can ask for current paper state or public
// market data, but code owns this allowlist and every result shape. There is
// no order, kill-switch, cap-changing, file, environment, or MCP tool here.
// Results are rebuilt field by field, so a future field in the paper book or
// status object cannot leak into a prompt by accident.
function cleanText(value, max = 400) {
  return String(value ?? '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted]')
    .replace(/\b(Bearer|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password)\b\s*[:=]?\s*\S+/gi, '$1 [redacted]')
    .replace(/\b(AIza|sk-|ghp_|github_pat_)[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]')
    .slice(0, max);
}
const finiteOrNull = v => Number.isFinite(v) ? v : null;
function toolPosition(x) {
  return { symbol: cleanText(x.symbol, 12), status: x.status === 'open' ? 'open' : 'closed',
    enteredAt: cleanText(x.enteredAt, 40), signalDate: cleanText(x.signalDate, 20),
    entryPrice: finiteOrNull(x.entryPrice), quantity: finiteOrNull(x.quantity),
    stopPrice: finiteOrNull(x.stopPrice), targetPrice: finiteOrNull(x.targetPrice),
    lastExitCheckAt: x.lastExitCheckAt ? cleanText(x.lastExitCheckAt, 40) : null,
    lastExitPrice: finiteOrNull(x.lastExitPrice), reason: cleanText(x.reason, 400) };
}
function makeChatToolExecutor(initialMarket) {
  const cache = new Map();
  const remember = (symbols, market) => symbols.forEach(sym => cache.set(sym, {
    bars: market.barsBySymbol[sym] || [], quote: market.quotes[sym] ?? null,
    error: market.dataErrors[sym] || null, raw: market.rawBySymbol?.[sym] || [] }));
  remember(RESEARCH_SYMBOLS, initialMarket);
  async function marketFor(symbols) {
    const missing = symbols.filter(sym => !cache.has(sym));
    if (missing.length) remember(missing, await loadMarket(missing));
    const barsBySymbol = {}, dataErrors = {};
    for (const sym of symbols) {
      barsBySymbol[sym] = cache.get(sym).bars;
      if (cache.get(sym).error) dataErrors[sym] = cache.get(sym).error;
    }
    return { reads: readSymbols(symbols, barsBySymbol, dataErrors), dataErrors };
  }
  return async function executeChatTool(name, args = {}) {
    if (name === 'paper_positions') {
      const p = loadPaper(), state = loadState();
      return { paperOnly: true, corrupt: Boolean(p.corrupt), cash: finiteOrNull(p.cash),
        open: p.positions.filter(x => x.status === 'open').slice(0, 20).map(toolPosition),
        queue: [], queueNote: 'This build has no order queue. A signal either opens a paper position inside the fences during a check or it does not.',
        closedCount: p.positions.filter(x => x.status === 'closed').length,
        killed: state.killed, lastCheckAt: p.lastCheckAt || null };
    }
    if (name === 'market_state') {
      const requested = Array.isArray(args.symbols) ? args.symbols : [];
      const symbols = [...new Set((requested.length ? requested : RESEARCH_SYMBOLS)
        .map(cleanSymbol).filter(Boolean))].slice(0, 4);
      if (!symbols.length) return { symbols: [], note: 'No valid or configured symbols. Market and Backtest accept a symbol the user types.' };
      const { reads, dataErrors } = await marketFor(symbols);
      return { source: 'unofficial public daily endpoint; latest price may be delayed',
        symbols: buildPacket({ session: { name: 'chat-tool' }, reads }).symbols.map((x, i) => ({
          ...x, latestReportedPrice: finiteOrNull(cache.get(symbols[i]).quote),
          latestBarDate: cache.get(symbols[i]).raw.at(-1)?.date || null,
          dataError: dataErrors[symbols[i]] ? cleanText(dataErrors[symbols[i]], 160) : null })) };
    }
    if (name === 'strategy_state') {
      const { reads } = RESEARCH_SYMBOLS.length ? await marketFor(RESEARCH_SYMBOLS.slice(0, 20)) : { reads: [] };
      return { strategy: STRATEGY_LABEL, placeholder: true, provenEdge: false,
        fastEma: SETTINGS.fastEma, slowEma: SETTINGS.slowEma,
        configuredSymbols: RESEARCH_SYMBOLS, lastCheckAt: loadPaper().lastCheckAt || null,
        reads: buildPacket({ session: { name: 'chat-tool' }, reads }).symbols };
    }
    if (name === 'journal_recent') {
      const limit = Math.min(10, Math.max(1, Math.floor(Number(args.limit)) || 5));
      return { entries: loadPaper().journal.slice(0, limit).map(x => ({
        at: cleanText(x.at, 40), level: cleanText(x.level, 30),
        title: cleanText(x.title, 160), text: cleanText(x.text, 500) })) };
    }
    if (name === 'backtest_record') {
      const sym = cleanSymbol(args.symbol) || RESEARCH_SYMBOLS[0];
      if (!sym) return { error: 'No symbol was supplied and none is configured.' };
      const range = ['1y','2y','5y','10y'].includes(args.range) ? args.range : '5y';
      const testingCount = Math.min(10000, Math.max(1, Math.floor(Number(args.testingCount)) || 1));
      const bars = closedDailyBars(await fetchDailyCandles(sym, range));
      const d = backtest(bars, { testingCount });
      return { symbol: sym, range, strategy: STRATEGY_LABEL, bars: bars.length,
        from: bars[0]?.date || null, to: bars[bars.length - 1]?.date || null,
        testingCount, tradesPerYear: d.tradesPerYear, all: d.all,
        firstHalf: d.firstHalf, secondHalf: d.secondHalf,
        openAtEnd: d.openAtEnd ? { entryDate: d.openAtEnd.entryDate,
          entryPrice: d.openAtEnd.entryPrice, stopPrice: d.openAtEnd.stopPrice,
          targetPrice: d.openAtEnd.targetPrice } : null,
        warning: d.warning };
    }
    if (name === 'caps_rules') {
      const m = modelStatus();
      return { paperOnly: true, realOrders: 'absent; src/orders.mjs is a disabled stub',
        killed: loadState().killed, fences: SETTINGS,
        model: { provider: m.provider, keySet: m.keySet, models: m.models,
          caps24h: m.caps24h, minuteCap: m.minuteCap, used24h: m.used24h,
          chatTools: m.chatTools, maxToolRounds: m.maxToolRounds,
          maxToolsPerRound: m.maxToolsPerRound, cooldowns: m.cooldowns },
        rules: ['Closed daily bars fire signals.', 'The kill switch blocks entries while exit checks continue.',
          'Chat tools are read only. No tool can place an order or change a cap.'] };
    }
    throw new Error('unknown read-only tool');
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = req.method + ' ' + url.pathname;
  try {
    if (route === 'GET /healthz') return json(res, 200, { ok: true, app: APP_NAME, version: APP_VERSION, paperOnly: true });

    if (route === 'GET /') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" });
      return res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8'));
    }

    if (route === 'POST /api/login') {
      const expected = process.env.OWNER_PASSWORD;
      if (!expected) return json(res, 503, { error: 'OWNER_PASSWORD is not set yet. Copy .env.example to .env, set a long OWNER_PASSWORD, and restart the server.', code: 'setup_required' });
      const ip = clientIp(req);
      const now = Date.now();
      if (loginAttempts.size > 1000) {
        for (const [k, v] of loginAttempts) if (now - v.firstAt >= 15 * 60000) loginAttempts.delete(k);
      }
      const rec = loginAttempts.get(ip);
      if (rec && now - rec.firstAt < 15 * 60000 && rec.count >= 5) {
        return json(res, 429, { error: 'too many login attempts, wait 15 minutes' });
      }
      const body = await readBody(req);
      if (!passwordMatches(body.password, expected)) {
        if (!rec || now - rec.firstAt >= 15 * 60000) loginAttempts.set(ip, { count: 1, firstAt: now });
        else rec.count += 1;
        logStage('login_refused', {});
        return json(res, 401, { error: 'wrong password' });
      }
      loginAttempts.delete(ip);
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, now + SESSION_MS);
      const https = req.headers['x-forwarded-proto'] === 'https';
      res.setHeader('Set-Cookie',
        `owner_session=${token}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${SESSION_MS / 1000}` +
        (https ? '; Secure' : ''));
      logStage('login_ok', {});
      return json(res, 200, { ok: true });
    }

    if (route === 'POST /api/logout') {
      const m = String(req.headers.cookie || '').match(/owner_session=([a-f0-9]{48})/);
      if (m) sessions.delete(m[1]);
      res.setHeader('Set-Cookie', 'owner_session=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0');
      return json(res, 200, { ok: true });
    }

    // Everything below is owner only.
    if (url.pathname.startsWith('/api/') && !guard(req, res)) return;

    if (route === 'GET /api/status') {
      const state = loadState();
      const model = modelStatus();
      return json(res, 200, {
        app: APP_NAME, version: APP_VERSION, serverTime: new Date().toISOString(),
        dryRun: DRY_RUN, killed: state.killed,
        strategy: STRATEGY_LABEL, paperOnly: true, settings: SETTINGS, model,
        orders: 'disabled stub, no real order code in this release',
        researchSymbols: RESEARCH_SYMBOLS,
        setup: { symbolsConfigured: RESEARCH_SYMBOLS.length > 0,
          modelKeySet: model.keySet, storageDurable: storageView().durable,
          passwordLooksShort: String(process.env.OWNER_PASSWORD || '').length < 12 },
        paper: paperSummary(),
        latestReport: Array.isArray(state.reports) ? state.reports[0] || null : null,
        storage: storageView(),
        mcp: await mcpStatus(),
      });
    }

    if (route === 'POST /api/kill') {
      const body = await readBody(req);
      if (typeof body.killed !== 'boolean') {
        return json(res, 400, { error: 'send { "killed": true } or { "killed": false }' });
      }
      const state = saveState({ killed: body.killed });
      logStage('kill_switch', { killed: state.killed });
      return json(res, 200, { ok: true, killed: state.killed });
    }

    if (route === 'GET /api/research/candles') {
      const symbol = url.searchParams.get('symbol') || '';
      const range = url.searchParams.get('range') || '1y';
      const bars = await fetchDailyCandles(symbol, range);
      return json(res, 200, { symbol: symbol.toUpperCase(), range, bars, closedBars: closedDailyBars(bars).length, asOf: bars[bars.length - 1]?.date || null, note: 'Daily bars from an unofficial public endpoint. The last US session may still be in progress; signal math excludes it until after 4:15pm Eastern.' });
    }

    if (route === 'GET /api/research/symbols') {
      return json(res, 200, { symbols: RESEARCH_SYMBOLS,
        note: RESEARCH_SYMBOLS.length ? 'Set by you in RESEARCH_SYMBOLS.' : 'Empty. Set RESEARCH_SYMBOLS to symbols you choose.' });
    }

    if (route === 'POST /api/mcp/connect') {
      const out = await startConnect();
      return json(res, 200, { ok: true, ...out,
        instructions: 'Open the link, sign in to Robinhood, and approve. The browser will then try a localhost page that will not load. That is expected. Copy the full address from the browser bar, come back here, paste it in the box, and finish connecting.' });
    }

    if (route === 'POST /api/mcp/paste') {
      const body = await readBody(req);
      const parsed = parsePastedRedirect(body.input ?? body.url ?? body.code ?? '');
      const out = await completeConnect(parsed);
      return json(res, 200, { ok: true, ...out,
        message: out.connected ? 'Robinhood MCP connected. Tools: ' + out.tools
          : 'Tokens saved but the tools list is empty. Check status again in a minute.' });
    }

    if (route === 'GET /api/mcp/tools') {
      const tools = await listTools().catch(() => []);
      // Names only. Inspect schemas server side in your own code if you build
      // on this; the browser never gets a tool calling surface.
      return json(res, 200, { connected: tools.length > 0, tools: tools.map(t => t.name) });
    }

    if (route === 'POST /api/run') {
      const state = loadState();
      if (!RESEARCH_SYMBOLS.length) return json(res, 400, { error: 'No symbols are configured yet. Add RESEARCH_SYMBOLS to your .env file, restart, then run the check. Market and Backtest work with any symbol you type in the meantime.', code: 'symbols_required' });
      const market = await loadMarket(RESEARCH_SYMBOLS);
      // Paper only. The kill switch stops new entries; soft exits still run.
      const out = runCheck({ symbols: RESEARCH_SYMBOLS, ...market, killed: state.killed });
      logStage('paper_run', { killed: state.killed, opened: out.opened?.length || 0,
        exits: out.exits?.length || 0, dataErrors: Object.keys(market.dataErrors).length });
      return json(res, out.ok ? 200 : 409, { ...out, strategy: STRATEGY_LABEL, killed: state.killed,
        note: 'Paper account. Nothing was sent to a broker, and the placeholder strategy has no proven edge.' });
    }

    if (route === 'GET /api/journal') {
      const p = loadPaper();
      const state = loadState();
      return json(res, 200, { corrupt: Boolean(p.corrupt), cash: p.cash, positions: p.positions,
        journal: p.journal.slice(0, 100), lastCheckAt: p.lastCheckAt || null, lastReads: p.lastReads || [],
        reports: Array.isArray(state.reports) ? state.reports : [] });
    }

    if (route === 'GET /api/backtest') {
      const sym = url.searchParams.get('symbol') || RESEARCH_SYMBOLS[0] || '';
      if (!sym) return json(res, 400, { error: 'Type a symbol to backtest, or configure RESEARCH_SYMBOLS first.' });
      const raw = await fetchDailyCandles(sym, url.searchParams.get('range') || '5y');
      const bars = closedDailyBars(raw);
      const count = Math.min(10000, Math.max(1, Math.floor(Number(url.searchParams.get('testingCount')) || 1)));
      return json(res, 200, { symbol: sym.toUpperCase(), strategy: STRATEGY_LABEL,
        bars: bars.length, from: bars[0]?.date || null, to: bars[bars.length - 1]?.date || null,
        settings: SETTINGS, ...backtest(bars, { testingCount: count }) });
    }

    if (route === 'POST /api/backtest/csv') {
      // Bring your own data: the browser sends the CSV text it read from
      // the file the owner picked. The engine crunches it here, nobody
      // reads the lines, and the file is never written to disk.
      const body = await readBody(req, MAX_CSV_BYTES + 65536);
      if (typeof body.csv !== 'string' || !body.csv.trim()) {
        return json(res, 400, { error: 'Send { "csv": "<file text>" } with a header row: date, open, high, low, close.' });
      }
      const { bars, errors } = parseBarsCsv(body.csv);
      const count = Math.min(10000, Math.max(1, Math.floor(Number(body.testingCount) || 1)));
      const out = runCsvBacktest(bars, { splitDate: body.splitDate || null, testingCount: count });
      logStage('csv_backtest', { bars: bars.length, trades: out.all.trades, rowErrors: errors.length });
      return json(res, 200, { symbol: String(body.symbol || '').toUpperCase() || null,
        source: 'owner imported CSV, not stored', rowErrors: errors.slice(0, 20), ...out });
    }

    if (route === 'POST /api/explain') {
      if (!RESEARCH_SYMBOLS.length) return json(res, 400, { error: 'No symbols are configured yet, so there is no market check to explain. Add RESEARCH_SYMBOLS to your .env file and restart, or ask the chat how setup works.', code: 'symbols_required' });
      const market = await loadMarket(RESEARCH_SYMBOLS);
      const reads = readSymbols(RESEARCH_SYMBOLS, market.barsBySymbol, market.dataErrors);
      const packet = buildPacket({ session: { name: 'manual' }, reads });
      const answer = await explain(packet, { lane: 'chat' });
      const report = saveReport({ name: 'manual' }, answer, packet);
      return json(res, 200, { packet, report, dataErrors: market.dataErrors, ...answer });
    }

    if (route === 'POST /api/chat') {
      const body = await readBody(req);
      const question = String(body.question || '').trim();
      if (!question) return json(res, 400, { error: 'Type a question first.' });
      if (question.length > 1000) return json(res, 400, { error: 'Keep the question under 1,000 characters. Do not paste keys, passwords, or account details into chat.' });
      const market = RESEARCH_SYMBOLS.length
        ? await loadMarket(RESEARCH_SYMBOLS)
        : { barsBySymbol: {}, quotes: {}, dataErrors: {} };
      const reads = readSymbols(RESEARCH_SYMBOLS, market.barsBySymbol, market.dataErrors);
      const packet = buildPacket({ session: { name: 'chat', emphasis: 'Answer one user question from closed daily bars.' }, reads });
      const answer = await answerChat(packet, question, { local: localFacts(), executeTool: makeChatToolExecutor(market) });
      logStage('chat_answered', { provider: answer.provider, symbols: RESEARCH_SYMBOLS.length, toolRounds: answer.toolRounds || 0, toolsUsed: answer.toolsUsed || [] });
      return json(res, 200, { ...answer, answer: answer.explanation, packetSymbols: packet.symbols,
        dataErrors: market.dataErrors, computedAt: new Date().toISOString(),
        privacy: 'Chat starts with your question and a compact read-only tools menu. Code may return paper state or public market data the model asks for, never real account identifiers, tokens, passwords, or data paths.' });
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    logStage('request_failed', { route, status: e.status || 500, error: String(e.message || e).slice(0, 200) });
    return json(res, e.status || 500, { error: String(e.message || 'request failed') });
  }
});

// Three model sessions a day. A session marks itself attempted before the
// call, so a crash or a rate limit never becomes a retry storm. The report
// is saved whether a model answered or deterministic text covered it, so
// the Overview page always has the latest read.
let sessionRunning = false;
setInterval(async () => {
  if (sessionRunning) return;
  sessionRunning = true;
  try {
    if (!RESEARCH_SYMBOLS.length) return;
    const state = loadState();
    const s = dueSession(new Date(), state.modelAttempted || {});
    if (!s) return;
    saveState({ modelAttempted: { ...(state.modelAttempted || {}), [s.key]: true } });
    const market = await loadMarket(RESEARCH_SYMBOLS);
    const out = runCheck({ symbols: RESEARCH_SYMBOLS, ...market, killed: state.killed });
    const packet = buildPacket({ session: s, reads: out.reads || [] });
    const ans = await explain(packet);
    saveReport(s, ans, packet);
    logStage('model_session', { session: s.name, provider: ans.provider, theory: Boolean(ans.theory) });
  } catch (e) { logStage('model_session_failed', { error: String(e.message || e).slice(0,160) }); }
  finally { sessionRunning = false; }
}, 10 * 60000).unref?.();

// Soft exits need a watcher, not a hope that someone clicks a button. While
// paper positions are open, the server refreshes only those symbols on a
// bounded schedule and closes paper positions at the first reported price
// that reaches a level. Entries stay off in this loop, data failures close
// nothing, and overlapping runs are refused.
let exitCheckRunning = false;
async function scheduledExitCheck() {
  if (exitCheckRunning) return;
  const open = loadPaper().positions.filter(x => x.status === 'open');
  if (!open.length) return;
  exitCheckRunning = true;
  try {
    const symbols = [...new Set(open.map(x => x.symbol))];
    const market = await loadMarket(symbols);
    const out = runCheck({ symbols, ...market, killed: true, recordRead: false });
    if (out.exits?.length) logStage('paper_soft_exits', { exits: out.exits.length });
  } catch (e) { logStage('exit_check_failed', { error: String(e.message || e).slice(0,160) }); }
  finally { exitCheckRunning = false; }
}
setInterval(scheduledExitCheck, SETTINGS.exitCheckMinutes * 60000).unref?.();

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.listen(PORT, '0.0.0.0', () => logStage('listening', { port: PORT, dryRun: DRY_RUN, durable: storageView().durable }));
