// Robinhood Trading MCP connection plumbing. OAuth 2.1 + PKCE, public
// client, no dependencies. Tokens stay server side in the data directory
// (mode 0600) and never reach the browser or the logs.
//
// Scope of this file, on purpose: connect, refresh, status, and listing tool
// names. It exposes no HTTP endpoint, the server never forwards arbitrary
// tool calls, and the JSON-RPC helper below is private to this file: there
// is no exported generic MCP call surface in this release at all.
//
// The connect flow: Robinhood completes OAuth on a localhost redirect, which
// will not load from a hosted deployment. So the server registers a localhost
// redirect, you approve in your browser, copy the full address from the
// browser bar even though the page itself does not load, and paste it back
// into the owner panel. The server verifies the state value, then exchanges
// the code using the exact same redirect_uri. No local script needed, and
// your Robinhood password only ever goes to Robinhood.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, STORAGE_DURABLE, loadJson, logStage, saveJson } from './config.mjs';

const MCP_URL = 'https://agent.robinhood.com/mcp/trading';
const MCP_REG = 'https://agent.robinhood.com/oauth/trading/register';
const MCP_AUTH = 'https://robinhood.com/oauth';
const MCP_TOKEN_URL = 'https://api.robinhood.com/oauth2/token/';
const LOCAL_REDIRECT = 'http://localhost:8765/callback';
const TOKEN_FILE = path.join(DATA_DIR, '.mcp-token.json');
const PENDING_FILE = path.join(DATA_DIR, '.mcp-pending.json');
const PENDING_MS = 60 * 60 * 1000;

let tokenMem = null, tokenSource = null, lastError = null;
let toolsCache = null, toolsPromise = null, tokenPromise = null;
let statusCache = { at: 0, value: null };

function loadTokens() {
  if (tokenMem) return tokenMem;
  // Saved file first. An env refresh token is only a fallback: if env won, a
  // fresh reconnect saved to the volume would be overridden by a stale env
  // token on the next restart.
  const t = loadJson(TOKEN_FILE);
  if (t && (t.access_token || t.refresh_token)) { tokenSource = 'token file in data directory'; return t; }
  if (process.env.ROBINHOOD_MCP_REFRESH_TOKEN) {
    tokenSource = 'env refresh token';
    return { client_id: process.env.ROBINHOOD_MCP_CLIENT_ID || '',
      refresh_token: process.env.ROBINHOOD_MCP_REFRESH_TOKEN };
  }
  tokenSource = null;
  return null;
}
function saveTokens(t) { tokenMem = t; saveJson(TOKEN_FILE, t, 0o600); }

async function registerClient(redirectUri) {
  // Fresh registration on every connect attempt. A saved client_id may have
  // been registered with an older redirect_uri, and an authorize request
  // whose redirect_uri does not exactly match registration gets a generic
  // error page. Registration is cheap, stale state is not.
  const r = await fetch(MCP_REG, { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'parks-hoodbot', redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      token_endpoint_auth_method: 'none', scope: 'internal' }) });
  const d = await r.json().catch(() => ({}));
  logStage('mcp_register', { status: r.status, ok: Boolean(d.client_id) });
  if (!d.client_id) throw new Error('MCP registration failed, HTTP ' + r.status);
  return d.client_id;
}

export async function startConnect() {
  const clientId = await registerClient(LOCAL_REDIRECT);
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  saveJson(PENDING_FILE, { verifier, state, clientId, redirectUri: LOCAL_REDIRECT, at: Date.now() }, 0o600);
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId,
    redirect_uri: LOCAL_REDIRECT, scope: 'internal', state,
    code_challenge: challenge, code_challenge_method: 'S256', resource: MCP_URL });
  logStage('mcp_authorize_built', { windowMinutes: 60 });
  return { authorizeUrl: MCP_AUTH + '?' + q, windowMinutes: 60 };
}

// Accept the full localhost address, a bare query string, or just the code.
// Values go to the caller only, never to logs.
export function parsePastedRedirect(input) {
  const text = String(input || '').trim();
  if (!text) return { kind: 'empty' };
  const fromParams = (p, kind) => ({ kind, code: p.get('code') || '', state: p.get('state') || '',
    error: p.get('error') || '', error_description: p.get('error_description') || '' });
  try {
    const url = new URL(text);
    if (url.searchParams.has('code') || url.searchParams.has('error')) return fromParams(url.searchParams, 'url');
    return { kind: 'url_no_code' };
  } catch {}
  if (text.includes('code=') || text.includes('error=')) {
    return fromParams(new URLSearchParams(text.replace(/^\?/, '')), 'query');
  }
  if (/^[A-Za-z0-9._~+\/-]+={0,2}$/.test(text) && text.length >= 8) {
    return { kind: 'bare_code', code: text, state: '', error: '', error_description: '' };
  }
  return { kind: 'unrecognized' };
}

function connectError(message, status = 400) { const e = new Error(message); e.status = status; return e; }

export async function completeConnect(parsed) {
  logStage('mcp_connect_finish', { kind: parsed.kind || null, hasCode: Boolean(parsed.code),
    hasState: Boolean(parsed.state), hasError: Boolean(parsed.error) });
  if (parsed.error) {
    throw connectError('Robinhood said: ' + String(parsed.error).slice(0, 120) +
      (parsed.error_description ? '. ' + String(parsed.error_description).slice(0, 300) : ''));
  }
  if (!parsed.code) throw connectError('No approval code found in that paste. After you approve, copy the full address from the browser bar and paste the whole thing.');
  const pending = loadJson(PENDING_FILE);
  if (!pending || !pending.state || Date.now() - pending.at > PENDING_MS) {
    throw connectError('Connect window closed (60 minutes) or never started. Start the connect step again, approve, then paste the new address back.');
  }
  if (parsed.kind !== 'bare_code' && !parsed.state) {
    throw connectError('That address is missing its state check. Copy the full address from the browser bar, or paste just the code by itself.');
  }
  if (parsed.state && parsed.state !== pending.state) {
    throw connectError('That approval does not match the connect attempt this server started, so nothing was exchanged. Start again and paste the new address.');
  }
  let d, status;
  try {
    const r = await fetch(MCP_TOKEN_URL, { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(parsed.code),
        redirect_uri: pending.redirectUri || LOCAL_REDIRECT, client_id: pending.clientId,
        code_verifier: pending.verifier, resource: MCP_URL }) });
    status = r.status;
    d = await r.json().catch(() => ({}));
  } catch (e) {
    throw connectError('Could not reach Robinhood to finish connecting: ' + String(e.message || e).slice(0, 160) + '. Nothing saved.', 502);
  }
  logStage('mcp_token_exchange', { status, ok: Boolean(d.access_token) });
  if (!d.access_token) {
    throw connectError('Robinhood token exchange failed (HTTP ' + status + '). Codes expire fast, so start the connect step again.', 502);
  }
  saveTokens({ client_id: pending.clientId, redirect_uri: pending.redirectUri || LOCAL_REDIRECT,
    access_token: d.access_token, refresh_token: d.refresh_token || '',
    expires_at: Date.now() + (d.expires_in || 3600) * 1000 });
  fs.rmSync(PENDING_FILE, { force: true });
  toolsCache = null; toolsPromise = null; statusCache = { at: 0, value: null };
  const tools = await listTools().catch(() => []);
  logStage('mcp_connect_verified', { connected: tools.length > 0, tools: tools.length });
  return { connected: tools.length > 0, tools: tools.length };
}

async function accessToken() {
  // One refresh at a time, so concurrent callers cannot race two exchanges
  // on one rotating refresh token.
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const t = loadTokens();
    if (!t || (!t.access_token && !t.refresh_token)) return null;
    if (t.access_token && t.expires_at > Date.now() + 60000) return t.access_token;
    if (!t.refresh_token) return null;
    const r = await fetch(MCP_TOKEN_URL, { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token,
        client_id: t.client_id, resource: MCP_URL }) });
    const d = await r.json().catch(() => ({}));
    logStage('mcp_token_refresh', { status: r.status, ok: Boolean(d.access_token) });
    if (!d.access_token) { lastError = 'token refresh refused, HTTP ' + r.status; return null; }
    saveTokens({ client_id: t.client_id, redirect_uri: t.redirect_uri || '',
      access_token: d.access_token, refresh_token: d.refresh_token || t.refresh_token,
      expires_at: Date.now() + (d.expires_in || 3600) * 1000 });
    return d.access_token;
  })();
  try { return await tokenPromise; } finally { tokenPromise = null; }
}

// Private JSON-RPC helper, used in this file only for initialize and
// tools/list. Not exported, not reachable from any HTTP route. If you extend
// this file yourself, gate and validate everything you add.
async function mcpCall(method, params = {}) {
  const token = await accessToken();
  if (!token) return { connected: false, error: 'Robinhood MCP not connected' };
  const r = await fetch(MCP_URL, { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + token },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
  const text = await r.text();
  let d = null;
  try { d = JSON.parse(text); } catch {
    for (const line of text.split('\n')) {
      if (line.startsWith('data:')) { try { d = JSON.parse(line.slice(5)); } catch {} }
    }
  }
  if (!d) return { connected: true, status: r.status, error: 'unreadable MCP response' };
  if (d.error) return { connected: true, status: r.status, error: d.error.message || 'MCP error' };
  return { connected: true, status: r.status, result: d.result };
}

export async function listTools() {
  if (toolsCache && toolsCache.length) return toolsCache;
  if (toolsPromise) return toolsPromise;
  toolsPromise = (async () => {
    await mcpCall('initialize', { protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'parks-hoodbot', version: '1.02' } });
    const out = await mcpCall('tools/list', {});
    const tools = (out.result && out.result.tools) || [];
    // Never cache an empty or failed list: it would poison the connection
    // until restart even after a token refresh would have worked.
    if (tools.length) toolsCache = tools;
    logStage('mcp_tools_list', { connected: Boolean(out.connected), tools: tools.length });
    return tools;
  })();
  try { return await toolsPromise; } finally { toolsPromise = null; }
}

export async function mcpStatus() {
  if (statusCache.value && Date.now() - statusCache.at < 60000) return statusCache.value;
  const checkedAt = new Date().toISOString();
  let value;
  const t = loadTokens();
  if (!t || (!t.access_token && !t.refresh_token)) {
    value = { connected: false, checkedAt, reason: 'No Robinhood token on this server. ' +
      (STORAGE_DURABLE ? 'Storage is durable, so connect once and it will stick.'
        : 'Storage is ephemeral. Attach the Railway volume FIRST, then connect, or the next redeploy wipes the token.') };
  } else {
    try {
      const tools = await listTools();
      value = tools.length
        ? { connected: true, tools: tools.length, checkedAt, tokenSource }
        : { connected: false, tools: 0, checkedAt, tokenSource,
            reason: 'Token is present but Robinhood returned no tools' + (lastError ? ': ' + lastError : '') + '. It may be expired or revoked. Reconnect.' };
    } catch (e) {
      value = { connected: false, checkedAt, reason: 'MCP check failed: ' + String(e.message || e).slice(0, 160) };
    }
  }
  statusCache = { at: Date.now(), value };
  return value;
}
