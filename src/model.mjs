// The model slot. Language only, never math, never orders.
//
// No key required, free key recommended, paid key tolerated. Scheduled
// analysis gets a redacted packet of public market facts code already
// computed. Chat starts smaller: the question plus a compact (tools) menu,
// with no market or paper data flooded into the first prompt. If the model
// needs current facts it emits the code TOOLS; code then sends the read-only
// tool calls with the original query as context, the model picks, and code
// executes only that allowlist. Tool results may contain paper state and
// public market data because the user asked about them. They never contain
// real account identifiers, tokens, passwords, data paths, or a way to place
// an order or change a cap. That boundary matters because free tiers may use
// prompts to improve products and humans may read them.
//
// Default provider is Gemini direct from Google, free tier: Hydrogen for
// the three daily analysis calls, 3.5 Flash-Lite for chat and extras
// (500/day free reported vs 20), so chatting never starves analysis.
// Model names live in env, a retirement is a one line change. Cloudflare
// Workers AI is the backup when its credentials are set: a Gemini miss
// tries Cloudflare once, then deterministic text. With no key at
// all, deterministic sentences cover everything and the platform loses
// nothing that trades or protects.
//
// Three sessions a day, Eastern wall time so daylight saving moves them
// with the US clock: about 4am (Europe open digested), 12pm (US midday),
// 9pm (Asia). That volume sits far under any published free limit, and an
// persisted internal caps keep this program far below those reported
// numbers even if you also chat with it. Other programs sharing your key
// still count against Google's limit, which no local cap can see. Google can still change limits or have an outage;
// deterministic text covers any miss.

import path from 'node:path';
import { DATA_DIR, loadJson, saveJson } from './config.mjs';

export const SESSIONS = [
  { name: 'euro', hourET: 4, days: [1, 2, 3, 4, 5],
    emphasis: 'Overnight tone and the Europe open against yesterday closed bars. What matters at the US open.' },
  { name: 'us-midday', hourET: 12, days: [1, 2, 3, 4, 5],
    emphasis: 'Today against closed bar distances. No intraday prices are in the packet, so never invent one.' },
  { name: 'asia', hourET: 21, days: [0, 1, 2, 3, 4],
    emphasis: 'The full daily read after the US close, fresh bars and signals, plus one testable theory at most.' },
];

export function etNow(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now).map(p => [p.type, p.value]));
  const day = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
  return { day, hour: Number(parts.hour) % 24, minute: Number(parts.minute),
    date: `${parts.year}-${parts.month}-${parts.day}` };
}
// A session is due inside a 90 minute catch-up window, once per ET date.
export function dueSession(now = new Date(), attempted = {}) {
  const et = etNow(now);
  for (const s of SESSIONS) {
    const mins = (et.hour - s.hourET) * 60 + et.minute;
    if (s.days.includes(et.day) && mins >= 0 && mins < 90 && !attempted[`${s.name}:${et.date}`]) {
      return { ...s, key: `${s.name}:${et.date}` };
    }
  }
  return null;
}

const VALUE_KEYS = new Set(['close','open','high','low','volume','date','emaFast','emaSlow',
  'emaFastPrev','emaSlowPrev','fastPeriod','slowPeriod','atr','atrPct','distancePct','changePct']);
// Whitelist, not blacklist. Only these fields can travel, whatever the
// caller hands us. Poisoned input is a test case, not a hope.
export function buildPacket({ session, reads = [], headlines = [] }) {
  return {
    session: String(session?.name || 'manual'),
    emphasis: String(session?.emphasis || 'Explain the check plainly.'),
    symbols: reads.slice(0, 20).map(r => ({
      symbol: String(r.symbol || '').slice(0, 12),
      signal: r.signal === 'long' ? 'long' : null,
      reason: String(r.reason || '').slice(0, 300),
      values: r.values && typeof r.values === 'object'
        ? Object.fromEntries(Object.entries(r.values)
            .filter(([k, v]) => VALUE_KEYS.has(k) && (Number.isFinite(v) || /^\d{4}-\d{2}-\d{2}$/.test(v))))
        : null,
    })),
    headlines: headlines.slice(0, 10).map(h => String(h.title || h).slice(0, 200)),
    note: 'Placeholder EMA crossover strategy, example code with no proven edge. Closed daily bars only.',
  };
}

const RULES = `Code computed every number in the packet. Never do arithmetic the packet
hasn't done, never invent a price, reason, headline, position, balance, or order, never
recommend a trade or claim an edge, label interpretation as interpretation, and say plainly
when the packet doesn't support a claim. The strategy is a placeholder EMA crossover with no
proven edge, and this build paper trades only. Scheduled analysis packets contain no paper
book, so never claim to know current positions from one.`;

const PROMPT = packet => `You explain a trading platform check.
${RULES}
Answer as JSON: {"explanation": string, "theory": string or null}. A theory, if you offer one,
must be a combination of factors leading to a binary, testable decision. Code backtests it;
you never trade it.
Packet: ${JSON.stringify(packet)}`;

// The chat tool allowlist. This is the complete surface: six reads, no
// writes. There is deliberately no order tool, no kill-switch tool, no cap
// or fence changer, no arbitrary file or MCP call, and no way for model text
// to name a function code did not put here.
export const CHAT_TOOLS = [
  { name: 'paper_positions', menu: 'open paper positions, paper cash, queue, and kill switch',
    args: {}, description: 'Read the simulated book. This build has no order queue, so queue is always empty and the result says why.' },
  { name: 'market_state', menu: 'latest reported prices and closed-bar reads for symbols',
    args: { symbols: 'optional array of up to 4 symbols; defaults to configured symbols' },
    description: 'Read public daily market data. Signal math excludes an in-progress US session.' },
  { name: 'strategy_state', menu: 'placeholder EMA settings, last check, and current signal reads',
    args: {}, description: 'Read the example strategy state. It cannot change the strategy or its periods.' },
  { name: 'journal_recent', menu: 'recent paper entries and exits',
    args: { limit: 'optional whole number from 1 to 10' }, description: 'Read the newest paper journal entries.' },
  { name: 'backtest_record', menu: 'honest placeholder backtest summary for one symbol',
    args: { symbol: 'optional symbol; defaults to the first configured symbol',
      range: 'optional: 1y, 2y, 5y, or 10y', testingCount: 'optional whole number from 1 to 10000' },
    description: 'Run the deterministic backtest and return summary statistics, not a trade recommendation.' },
  { name: 'caps_rules', menu: 'paper fences, exit cadence, kill switch, and model call caps',
    args: {}, description: 'Read the rules code enforces. Nothing here can change them.' },
];
const MAX_TOOL_ROUNDS = 2;
const MAX_TOOLS_PER_ROUND = 3;
const TOOLS_MENU = '(tools)\n' + CHAT_TOOLS.map(t => `- ${t.name}: ${t.menu}`).join('\n');
const CHAT_RULES = `You answer one question about a paper trading platform in plain language and
without hype. Code computes every number. Never invent a price, position, journal entry,
backtest result, setting, or headline; never recommend a trade or claim an edge; label
interpretation as interpretation. The strategy is a placeholder EMA crossover with no proven
edge, and this build has no real order code. You have no memory of earlier questions.`;

const CHAT_INITIAL_PROMPT = question => `${CHAT_RULES}

The first prompt deliberately contains no current market or paper data. If the question can
be answered from the rules above, answer it. If it needs current paper state, market state,
journal entries, a backtest, strategy state, or caps, do not guess: emit the code TOOLS.
${TOOLS_MENU}

Return exactly one JSON object:
{"action":"answer","explanation":"..."} or {"action":"tools","code":"TOOLS"}
User question: ${JSON.stringify(question)}`;

const CHAT_CATALOG_PROMPT = (question, round, prior) => `${CHAT_RULES}

You emitted TOOLS. Pick only the read-only calls needed for the original query. Code will
validate names and arguments, execute at most ${MAX_TOOLS_PER_ROUND} calls in this round, and
return paper state or public market data only. There are no order, kill-switch, cap-changing,
file, or brokerage tools.
Original user query (the context for why data is needed): ${JSON.stringify(question)}
Tool round: ${round} of ${MAX_TOOL_ROUNDS}
${prior.length ? 'Results already returned: ' + JSON.stringify(prior) : 'No tool results yet.'}
Available tool calls: ${JSON.stringify(CHAT_TOOLS.map(({name,args,description})=>({name,args,description})))}
Return exactly: {"action":"call","tools":[{"name":"paper_positions","args":{}}]}`;

const CHAT_RESULTS_PROMPT = (question, round, results) => `${CHAT_RULES}

Answer the original query from the code-computed tool results. Restate numbers as code gave
them and do not do new arithmetic. Say plainly when a tool failed or the results do not support
a claim. ${round < MAX_TOOL_ROUNDS
  ? 'If one more read is truly necessary, you may emit {"action":"tools","code":"TOOLS"} instead of answering.'
  : 'The tool-round cap is reached, so answer now from what code returned.'}
Original user query: ${JSON.stringify(question)}
Tool round completed: ${round} of ${MAX_TOOL_ROUNDS}
Tool results: ${JSON.stringify(results)}
Return exactly one JSON object: {"action":"answer","explanation":"..."}${round < MAX_TOOL_ROUNDS ? ' or {"action":"tools","code":"TOOLS"}' : ''}`;

export function deterministicText(packet) {
  const lines = packet.symbols.map(s => `${s.symbol}: ${s.reason}`);
  return { provider: 'none', theory: null,
    explanation: lines.join(' ') || 'No symbols are configured yet, so there is no market check to explain. Add RESEARCH_SYMBOLS to your .env file and restart, or use the Market and Backtest tabs with any symbol you type.' };
}

// The no-key chat is code, and it says so. It answers the questions a first
// run actually produces from facts the server already holds, instead of
// dressing a keyword router up as an AI. Anything outside that list gets the
// current market read plus an honest statement of the limit.
export function deterministicChat(question, packet, local = {}) {
  const q = String(question || '').toLowerCase();
  const has = (...words) => words.some(w => new RegExp('(^|[^a-z])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(q));
  const read = deterministicText(packet).explanation;
  let answer;
  if (has('hold', 'position', 'book', 'cash', 'own', 'portfolio', 'journal')) {
    answer = local.book || 'The paper book is on the Overview tab.';
  } else if (has('sell', 'exit', 'stop', 'target', 'close a')) {
    answer = `${local.exits || ''} Exits are soft: while the server is running it checks the latest reported price on a schedule and closes the paper position when a stop or target is reached. It is not a streaming broker order, and a gap through a stop exits at the first price actually seen.`.trim();
  } else if (has('proven', 'edge', 'profit', 'make money', 'good strategy', 'backtest', 'win rate')) {
    answer = 'No. The included EMA crossover is placeholder example code with no proven edge, and nobody behind this platform claims it makes money. Run it on the Backtest tab with a symbol you choose: the test charges costs on both sides, fills signals at the next open, counts a bar that hits both exits as the stop, and shows the second half separately. Even a pretty result there would prove nothing about the future.';
  } else if (has('real money', 'live', 'order', 'broker', 'robinhood', 'buy for real', 'actual trade')) {
    answer = 'This build cannot place a real order. Paper is not a mode you can switch off here: src/orders.mjs is a disabled stub, and DRY_RUN=false does not change that. The optional Robinhood connection only proves the connection plumbing and lists tool names. Building live orders would be your own deliberate project, on your own account and risk.';
  } else if (has('api key', 'gemini', 'model', 'ai ', 'chatgpt', 'key')) {
    answer = 'No key is required. Code does the data, math, fences, paper fills, exits, and backtest; a model only explains finished facts. For the free option, create a key in Google AI Studio, put GEMINI_API_KEY in your .env file, and restart. The README has the exact steps. Chat starts with your question and a compact read-only tools menu. If the model asks for current facts, code may return paper state or public market data, never real account identifiers or tokens, so do not paste secrets into chat.';
  } else if (has('set up', 'setup', 'start', 'first', 'symbol', 'configure', 'env')) {
    answer = 'The short path is: copy .env.example to .env, set a long OWNER_PASSWORD, set RESEARCH_SYMBOLS to symbols you choose, run npm start, then use Run paper check on Overview. Market and Backtest work with any symbol you type even before you configure symbols. A Gemini key and a Robinhood connection are both optional.';
  } else if (has('fence', 'risk', 'size', 'kill', 'limit', 'safe')) {
    answer = `${local.fences || ''} The fences are code, not promises: a paper dollar fence, a maximum share per position, a maximum number of open positions, duplicate-signal protection, and a kill switch that stops new entries while exit checks keep running. A corrupt paper book fails closed instead of quietly starting over.`.trim();
  } else if (has('strategy', 'ema', 'crossover', 'signal', 'replace', 'my own rules')) {
    answer = `The signal is a plain EMA crossover in src/strategy.mjs, included so the platform runs end to end. It has no proven edge and will whipsaw in sideways markets. Replace that one file with your own rules and keep the signalFor interface documented at the top. Current read: ${read}`;
  } else if (has('data', 'price', 'quote', 'yahoo', 'delayed', 'bar')) {
    answer = 'Daily bars come from an unofficial public endpoint that needs no key. It can delay, change, or rate limit without notice, so the platform caches briefly, refuses to guess when a symbol fails, and leaves the provider in one function you can swap. Signal math excludes an in-progress US session; exit checks may use the latest price the endpoint reports.';
  } else if (has('what is this', 'what does', 'platform', 'how does it work', 'architecture')) {
    answer = 'Code decides and a model, if you add one, only explains. The server pulls daily bars, computes every number, applies the placeholder rule or yours, sizes paper positions inside fences, watches soft exits, and journals what happened. No proprietary strategy is included, no real order can be placed, and nothing phones home.';
  } else {
    answer = `I can answer from computed facts about the paper book, exits, fences, setup, the model key, live orders, and whether the placeholder is proven. That question is outside what code can verify here, so I won't invent an answer. Current market read: ${read}`;
  }
  return { provider: 'none', explanation: answer, theory: null };
}

// Persisted call caps and cooldowns. A restart must not reset the budget, a
// retired model must not be retried on every click, and a rate limit must
// never become a retry storm. The file holds timestamps and plain reasons
// only: no keys, no prompts, no questions.
const USAGE_FILE = path.join(DATA_DIR, 'model-usage.json');
const CAPS = { analysis: 12, chat: 100 };
const MINUTE_CAP = 8;
function loadUsage() {
  const u = loadJson(USAGE_FILE, {});
  const now = Date.now();
  const clean = a => Array.isArray(a) ? a.filter(t => Number.isFinite(t) && now - t < 24 * 3600000) : [];
  return { analysis: clean(u?.analysis), chat: clean(u?.chat),
    cooldowns: u?.cooldowns && typeof u.cooldowns === 'object' ? u.cooldowns : {} };
}
function saveUsage(u) { try { saveJson(USAGE_FILE, u); } catch {} }
function underCap(lane) {
  const u = loadUsage(), now = Date.now();
  return u[lane].length < CAPS[lane] &&
    [...u.analysis, ...u.chat].filter(t => now - t < 60000).length < MINUTE_CAP;
}
function recordCall(lane) { const u = loadUsage(); u[lane].push(Date.now()); saveUsage(u); }
function cooling(key) {
  const c = loadUsage().cooldowns[key];
  return c && c.until > Date.now() ? c : null;
}
function startCooldown(key, error) {
  const u = loadUsage();
  u.cooldowns[key] = { until: Date.now() + (error.cooldownMs || 10 * 60000),
    reason: String(error.message || error).slice(0, 300) };
  saveUsage(u);
}
export const _resetCalls = () => saveUsage({ analysis: [], chat: [], cooldowns: {} });

export const modelNames = env => ({
  analysis: env.GEMINI_ANALYSIS_MODEL || env.GEMINI_MODEL || 'gemini-4-hydrogen',
  chat: env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite' });

export function modelStatus(env = process.env) {
  const u = loadUsage(), now = Date.now();
  return {
    provider: String(env.MODEL_PROVIDER || 'gemini').toLowerCase(),
    geminiKeySet: Boolean(env.GEMINI_API_KEY),
    cloudflareSet: Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN),
    keySet: Boolean(env.GEMINI_API_KEY || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)),
    models: modelNames(env),
    cloudflareModel: env.CLOUDFLARE_MODEL || '@cf/google/gemma-4-26b-a4b-it',
    caps24h: CAPS, minuteCap: MINUTE_CAP, chatTools: CHAT_TOOLS.map(t=>t.name), maxToolRounds: MAX_TOOL_ROUNDS, maxToolsPerRound: MAX_TOOLS_PER_ROUND,
    used24h: { analysis: u.analysis.length, chat: u.chat.length },
    cooldowns: Object.entries(u.cooldowns)
      .filter(([, c]) => c.until > now)
      .map(([lane, c]) => ({ lane, until: new Date(c.until).toISOString(), reason: c.reason })),
    sessionsET: SESSIONS.map(x => `${x.name} ${x.hourET}:00`),
  };
}

// Turn provider failures into the one sentence a stranger needs, including
// the exact setting to change when a model disappears. Provider response
// bodies are never echoed: they can contain request details and they are
// rarely clearer than this.
function providerError(provider, status, lane, env) {
  const modelVar = provider === 'gemini'
    ? (lane === 'chat' ? 'GEMINI_CHAT_MODEL' : 'GEMINI_ANALYSIS_MODEL') : 'CLOUDFLARE_MODEL';
  const name = provider === 'gemini' ? 'Gemini' : 'Cloudflare';
  let message, cooldownMs = 10 * 60000;
  if (status === 404 || status === 400) {
    message = `${name} rejected the configured model or request shape (HTTP ${status}). The model may have been retired or renamed; set ${modelVar} to a model your account can use and restart. The platform will use deterministic text meanwhile.`;
    cooldownMs = 6 * 3600000;
  } else if (status === 401 || status === 403) {
    message = `${name} rejected the credentials (HTTP ${status}). Check the key in your .env file or host variables, then restart. Deterministic text is covering the platform meanwhile.`;
    cooldownMs = 6 * 3600000;
  } else if (status === 429) {
    message = `${name} rate limited this key (HTTP 429). The platform has paused that lane for an hour instead of retrying, and deterministic text is covering it.`;
    cooldownMs = 3600000;
  } else if (status >= 500) {
    message = `${name} had a server error (HTTP ${status}). The platform paused that lane briefly and used deterministic text.`;
  } else {
    message = `${name} returned HTTP ${status}. The platform paused that lane briefly and used deterministic text.`;
  }
  return Object.assign(new Error(message), { cooldownMs });
}
function transportError(provider, e) {
  if (e?.cooldownMs) return e;
  const name = provider === 'gemini' ? 'Gemini' : 'Cloudflare';
  const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
  return Object.assign(new Error(timedOut
    ? `${name} did not answer in time. The platform paused that lane briefly and used deterministic text.`
    : `The platform could not reach ${name}, or the answer was not usable JSON. It paused that lane briefly and used deterministic text.`),
  { cooldownMs: 10 * 60000 });
}

async function runModel(packet, { fetchFn, env, lane, question, local, executeTool }) {
  const fallback = () => question ? deterministicChat(question, packet, local) : deterministicText(packet);
  const provider = String(env.MODEL_PROVIDER || 'gemini').toLowerCase();
  const configured = provider === 'cloudflare'
    ? Boolean(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    : Boolean(env.GEMINI_API_KEY || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN));
  if (!configured) return { ...fallback(), lane, toolRounds: 0, toolsUsed: [],
    note: 'No model key is set, so code answered from computed facts. Everything that trades the paper book, protects it, or backtests it works the same without a key.' };
  const capNote = `The platform's own ${lane} cap is reached (${CAPS[lane]} provider calls in 24 hours, ${MINUTE_CAP} a minute across lanes), so code answered instead. The cap is persisted and a restart does not reset it.`;
  if (!underCap(lane)) return { ...fallback(), lane, toolRounds: 0, toolsUsed: [], note: capNote };
  const order = provider === 'cloudflare' ? ['cloudflare'] : ['gemini', 'cloudflare'];
  let lastError = null;
  for (const name of order) {
    if (name === 'gemini' && !env.GEMINI_API_KEY) continue;
    if (name === 'cloudflare' && !(env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)) continue;
    const key = `${name}:${lane}`, paused = cooling(key);
    if (paused) { lastError = paused.reason; continue; }
    try {
      const out = question
        ? await chatWithTools(name, question, { fetchFn, env, lane, executeTool })
        : { ...parseAnswer((await callProvider(name, PROMPT(packet), { fetchFn, env, lane })).text, name),
            model: providerModel(name, env, lane), lane };
      return lastError ? { ...out, note: 'backup after Gemini miss: ' + lastError } : out;
    } catch (e) {
      if (e?.capReached) return { ...fallback(), lane, toolRounds: 0, toolsUsed: [], note: capNote };
      if (e?.protocolFallback) return { ...fallback(), lane, toolRounds: 0, toolsUsed: [], note: e.message };
      const err = transportError(name, e);
      startCooldown(key, err);
      lastError = err.message;
    }
  }
  return { ...fallback(), lane, toolRounds: 0, toolsUsed: [],
    note: lastError || 'No configured model lane was available, so code answered.' };
}

export async function explain(packet, { fetchFn = fetch, env = process.env, lane = 'analysis' } = {}) {
  return runModel(packet, { fetchFn, env, lane: lane === 'chat' ? 'chat' : 'analysis' });
}

// Chat uses the tools menu instead of flooding every prompt with the book,
// charts, journal, and backtest. `packet` and `local` remain the deterministic
// fallback if no model is configured or a provider misses; neither is put in
// the initial model prompt. The executor is supplied by the server and can
// only read paper state or public market data.
export async function answerChat(packet, question, { fetchFn = fetch, env = process.env, local = {}, executeTool } = {}) {
  const out = await runModel(packet, { fetchFn, env, lane: 'chat', question, local, executeTool });
  const q = String(question || '').toLowerCase();
  const account = ['hold','position','book','cash','own','portfolio','sell','exit','stop','target']
    .some(w => new RegExp('(^|[^a-z])' + w).test(q));
  // If a model answered an account question without reading the book, attach
  // code's line as a check. When it did use the tool, do not duplicate it.
  return out.provider !== 'none' && account && local.book && !out.toolsUsed?.includes('paper_positions')
    ? { ...out, localFacts: local.book } : out;
}

function parseJson(text) {
  const j = JSON.parse(String(text).replace(/^```json\s*|```$/g, '').trim());
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('malformed model answer');
  return j;
}
function parseAnswer(text, provider) {
  const j = typeof text === 'string' ? parseJson(text) : text;
  if (typeof j.explanation !== 'string' || !j.explanation.trim()) throw new Error('malformed model answer');
  return { provider, explanation: j.explanation.slice(0, 4000),
    theory: typeof j.theory === 'string' && j.theory.trim() ? j.theory.slice(0, 1000) : null };
}
const wantsTools = j => j.action === 'tools' || j.code === 'TOOLS';
function cleanToolCalls(j) {
  const raw = Array.isArray(j.tools) ? j.tools : Array.isArray(j.tool_calls) ? j.tool_calls : [];
  const allowed = new Map(CHAT_TOOLS.map(t => [t.name, Object.keys(t.args)]));
  const seen = new Set(), calls = [];
  for (const item of raw) {
    const name = String(item?.name || '');
    if (!allowed.has(name)) continue;
    const source = item.args && typeof item.args === 'object' && !Array.isArray(item.args) ? item.args : {};
    const args = Object.fromEntries(Object.entries(source).filter(([k]) => allowed.get(name).includes(k)));
    const key = name + ':' + JSON.stringify(args);
    if (seen.has(key)) continue;
    seen.add(key); calls.push({ name, args });
    if (calls.length >= MAX_TOOLS_PER_ROUND) break;
  }
  return calls;
}
async function chatWithTools(provider, question, { fetchFn, env, lane, executeTool }) {
  const model = providerModel(provider, env, lane);
  let callsMade = 0;
  const ask = async prompt => {
    const out = await callProvider(provider, prompt, { fetchFn, env, lane });
    callsMade += out.attempts;
    return parseJson(out.text);
  };
  let next = await ask(CHAT_INITIAL_PROMPT(question));
  if (!wantsTools(next)) return { ...parseAnswer(next, provider), model, lane, toolRounds: 0, toolsUsed: [], modelCalls: callsMade };
  if (typeof executeTool !== 'function') {
    throw Object.assign(new Error('The model asked for current facts, but no read-only tool executor was available, so code answered.'), { protocolFallback: true });
  }
  const allResults = [], toolsUsed = [];
  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const picked = await ask(CHAT_CATALOG_PROMPT(question, round, allResults));
    const calls = cleanToolCalls(picked);
    if (!calls.length) {
      throw Object.assign(new Error('The model asked for tools but did not pick a valid read-only call, so code answered instead of guessing.'), { protocolFallback: true });
    }
    const results = [];
    for (const call of calls) {
      toolsUsed.push(call.name);
      try { results.push({ tool: call.name, args: call.args, result: await executeTool(call.name, call.args) }); }
      catch (e) { results.push({ tool: call.name, args: call.args,
        error: String(e.message || 'tool unavailable').slice(0, 240) }); }
    }
    allResults.push(...results);
    next = await ask(CHAT_RESULTS_PROMPT(question, round, allResults));
    if (!wantsTools(next) || round === MAX_TOOL_ROUNDS) {
      if (wantsTools(next)) {
        throw Object.assign(new Error('The model still wanted more data after two read-only tool rounds, so code answered from computed facts.'), { protocolFallback: true });
      }
      return { ...parseAnswer(next, provider), model, lane, toolRounds: round,
        toolsUsed: [...new Set(toolsUsed)], modelCalls: callsMade };
    }
  }
}

function providerModel(provider, env, lane) {
  return provider === 'gemini' ? modelNames(env)[lane]
    : env.CLOUDFLARE_MODEL || '@cf/google/gemma-4-26b-a4b-it';
}
async function callProvider(provider, prompt, { fetchFn, env, lane }) {
  return provider === 'gemini'
    ? gemini(prompt, fetchFn, env, lane) : cloudflare(prompt, fetchFn, env, lane);
}
function beforeCall(lane) {
  if (!underCap(lane)) throw Object.assign(new Error('model cap reached'), { capReached: true });
  recordCall(lane);
}
async function gemini(prompt, fetchFn, env, lane) {
  const model = modelNames(env)[lane];
  for (let attempt = 1; attempt <= 2; attempt++) {
    beforeCall(lane);
    const r = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { method: 'POST', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3 } }) });
    if (r.status >= 500 && attempt === 1 && underCap(lane)) continue; // 429 and 4xx never retry
    if (!r.ok) throw providerError('gemini', r.status, lane, env);
    const j = await r.json();
    const text = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
    if (!text.trim()) throw new Error('malformed model answer');
    return { text, attempts: attempt };
  }
}
async function cloudflare(prompt, fetchFn, env, lane) {
  beforeCall(lane);
  const model = providerModel('cloudflare', env, lane);
  const r = await fetchFn(
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/run/${model}`,
    { method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.CLOUDFLARE_API_TOKEN },
      body: JSON.stringify({ messages: [{ role: 'user', content: prompt }] }) });
  if (!r.ok) throw providerError('cloudflare', r.status, lane, env);
  const j = await r.json();
  const text = j.result?.response ?? j.result?.choices?.[0]?.message?.content ?? '';
  if (!String(text).trim()) throw new Error('malformed model answer');
  return { text, attempts: 1 };
}
