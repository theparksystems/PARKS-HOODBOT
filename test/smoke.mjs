// Smoke test: boots the real server with dummy env on a throwaway data
// directory and checks the safety defaults. No network calls to Robinhood
// or any market data provider: status with no token answers locally, and
// the empty strategy fetches nothing.
// Run: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 18765;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtt-test-'));
let passed = 0;
function check(name, ok, detail = '') {
  if (!ok) { console.error('FAIL:', name, detail); process.exitCode = 1; }
  else { passed += 1; console.log('ok:', name); }
}

const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), OWNER_PASSWORD: 'dummy-test-password',
    DATA_DIR: dataDir, DRY_RUN: '', RESEARCH_SYMBOLS: '',
    GEMINI_API_KEY: '', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '', ROBINHOOD_MCP_REFRESH_TOKEN: '', ROBINHOOD_MCP_CLIENT_ID: '' },
  stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', d => { logs += d; });
child.stderr.on('data', d => { logs += d; });

const base = 'http://127.0.0.1:' + PORT;
async function req(method, p, body, cookie, extraHeaders = {}) {
  const r = await fetch(base + p, { method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
}

try {
  for (let i = 0; i < 50; i++) {
    try { if ((await req('GET', '/healthz')).status === 200) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  check('healthz 200', (await req('GET', '/healthz')).body.ok === true);
  check('status locked without login', (await req('GET', '/api/status')).status === 401);
  check('run locked without login', (await req('POST', '/api/run', {})).status === 401);
  check('research locked without login', (await req('GET', '/api/research/symbols')).status === 401);
  check('mcp tools locked without login', (await req('GET', '/api/mcp/tools')).status === 401);
  check('chat locked without login', (await req('POST', '/api/chat', { question: 'hello' })).status === 401);
  check('wrong password refused', (await req('POST', '/api/login', { password: 'nope' })).status === 401);

  const login = await req('POST', '/api/login', { password: 'dummy-test-password' });
  const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
  check('login ok with HttpOnly cookie', login.status === 200 &&
    /HttpOnly/.test(login.headers.get('set-cookie') || '') &&
    /SameSite=Strict/.test(login.headers.get('set-cookie') || ''));

  const status = await req('GET', '/api/status', undefined, cookie);
  check('dry run is the default', status.body.dryRun === true, JSON.stringify(status.body));
  check('no symbols shipped', Array.isArray(status.body.researchSymbols) && status.body.researchSymbols.length === 0);
  check('mcp disconnected with no token', status.body.mcp.connected === false);
  check('storage reports data dir', status.body.storage.durable === true);

  const run = await req('POST', '/api/run', {}, cookie);
  check('run with no symbols is a plain 400, nothing traded', run.status === 400);
  check('placeholder label is in status', /Placeholder/.test(status.body.strategy));
  check('status is honest about no key and paper only', status.body.paperOnly === true && status.body.model.keySet === false && status.body.version === '1.03');
  const chat = await req('POST', '/api/chat', { question: 'Is the placeholder strategy proven?' }, cookie);
  check('no-key, no-symbol chat still answers honestly', chat.status === 200 && chat.body.provider === 'none' && /no proven edge/.test(chat.body.answer), JSON.stringify(chat.body));
  check('chat refuses an empty question', (await req('POST', '/api/chat', { question: '  ' }, cookie)).status === 400);
  check('explain with no symbols gives setup, not a crash', (await req('POST', '/api/explain', {}, cookie)).body.code === 'symbols_required');
  const page = await (await fetch(base + '/')).text();
  check('owner page has five tabs and impossible-to-miss labels',
    ['Overview','Talk','Market','Backtest','Controls'].every(x => page.includes('>'+x+'<')) &&
    /Paper only\. Placeholder strategy\./.test(page) && /No key still works/.test(page));

  check('kill switch on', (await req('POST', '/api/kill', { killed: true }, cookie)).body.killed === true);
  check('journal starts empty', (await req('GET', '/api/journal', undefined, cookie)).body.positions.length === 0);
  check('kill state persisted', JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')).killed === true);
  check('kill switch off', (await req('POST', '/api/kill', { killed: false }, cookie)).body.killed === false);
  check('kill refuses a non-boolean and changes nothing',
    (await req('POST', '/api/kill', { killed: 'false' }, cookie)).status === 400 &&
    (await req('GET', '/api/status', undefined, cookie)).body.killed === false);
  check('null JSON body is a 400, not a 500',
    (await req('POST', '/api/kill', null, cookie)).status === 400 &&
    (await req('POST', '/api/mcp/paste', null, cookie)).status === 400 &&
    (await req('POST', '/api/login', null)).status === 400);

  check('invalid symbol rejected before any fetch',
    (await req('GET', '/api/research/candles?symbol=' + encodeURIComponent('../etc'), undefined, cookie)).status === 400);
  check('unknown route 404', (await req('GET', '/api/nope', undefined, cookie)).status === 404);
  check('no arbitrary tool call route', (await req('POST', '/api/mcp/call', {}, cookie)).status === 404);
  check('password never logged', !logs.includes('dummy-test-password'));

  // Missing password is a setup answer, not a dead login box.
  const setupChild = spawn(process.execPath, ['server.mjs'], { cwd: ROOT,
    env: { ...process.env, PORT: '18766', OWNER_PASSWORD: '', DATA_DIR: dataDir + '-setup', RESEARCH_SYMBOLS: '' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let setup = null;
    for (let i = 0; i < 50 && !setup; i++) {
      try {
        const r = await fetch('http://127.0.0.1:18766/api/login', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x' }) });
        setup = { status: r.status, body: await r.json() };
      } catch { await new Promise(r => setTimeout(r, 100)); }
    }
    check('missing password names the exact setup fix', setup?.status === 503 && setup.body.code === 'setup_required' && /\.env\.example/.test(setup.body.error), JSON.stringify(setup));
  } finally { setupChild.kill(); }

  // Login rate limit: 5 bad tries, then 429. Rotating fake forwarded
  // addresses must not dodge it off Railway.
  let last = 0;
  for (let i = 0; i < 6; i++) {
    last = (await req('POST', '/api/login', { password: 'bad' + i }, undefined,
      { 'x-forwarded-for': '10.0.0.' + i })).status;
  }
  check('login rate limit kicks in, forwarded rotation does not dodge it', last === 429, 'last=' + last);

  // Config parsing, in a child so env is read fresh: junk symbols dropped,
  // duplicates removed, DRY_RUN false in any case turns dry run off and
  // anything else keeps it on.
  const { execFileSync } = await import('node:child_process');
  const cfg = execFileSync(process.execPath,
    ['--input-type=module', '-e',
     "const c = await import('./src/config.mjs');" +
     'console.log(JSON.stringify({ dry: c.DRY_RUN, syms: c.RESEARCH_SYMBOLS }));'],
    { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir, DRY_RUN: ' FALSE ',
        RESEARCH_SYMBOLS: ' abc, ABC, ../etc, a b, toolongsymbol123, BRK.B ' } }).toString();
  const parsed = JSON.parse(cfg.trim().split('\n').pop());
  check('research symbols cleaned and deduped',
    JSON.stringify(parsed.syms) === JSON.stringify(['ABC', 'BRK.B']), cfg);
  check('DRY_RUN false in any case with spaces turns dry run off', parsed.dry === false, cfg);

  console.log(passed + ' checks passed');
} finally {
  child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
