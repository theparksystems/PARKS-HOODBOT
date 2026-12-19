// Shared configuration and durable storage.
//
// One data directory holds all server state: the MCP token file, the pending
// OAuth handshake, and the kill switch state. On Railway the container disk
// is wiped on every redeploy, so attach a volume (mount path /data is the
// usual choice). Railway then sets RAILWAY_VOLUME_MOUNT_PATH at runtime and
// this file picks it up automatically. DATA_DIR overrides everything, which
// is handy for local runs and tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const APP_NAME = 'PARKS HOODBOT';
export const APP_VERSION = '1.02';

// A tiny .env reader keeps the first run to "copy .env.example, fill in two
// lines, npm start" on every operating system, with no dependency to install
// or keep patched. Real environment variables always win, including empty
// ones set deliberately by a host or a test. This intentionally supports
// only simple KEY=value lines; it never runs shell code or expands values.
function loadDotEnv() {
  let text;
  try { text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8'); } catch { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || Object.prototype.hasOwnProperty.call(process.env, m[1])) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[m[1]] = value;
  }
}
loadDotEnv();
export const DATA_DIR =
  process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(ROOT, '.data');
export const STORAGE_DURABLE = Boolean(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH);

// Dry run unless explicitly turned off with the value false (any case,
// surrounding spaces ignored). Anything else, including typos, stays dry.
// Note: turning it off still places no orders in this release, because live
// order submission is a disabled stub. See src/orders.mjs.
export const DRY_RUN = String(process.env.DRY_RUN ?? 'true').trim().toLowerCase() !== 'false';

// One symbol rule for the whole platform, shared by config and research.
export function cleanSymbol(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return /^[A-Z][A-Z0-9.\-]{0,11}$/.test(s) ? s : null;
}

// Symbols YOU choose for the research API, comma separated. Empty by default:
// this release ships with no watchlist and no opinion about any symbol.
// Entries that are not valid symbols are dropped and duplicates removed, so
// a typo in the variable cannot hand junk to your strategy context.
export const RESEARCH_SYMBOLS = [...new Set(
  String(process.env.RESEARCH_SYMBOLS || '').split(',').map(cleanSymbol).filter(Boolean),
)];

fs.mkdirSync(DATA_DIR, { recursive: true });

export function storageView() {
  return {
    durable: STORAGE_DURABLE,
    dataDir: DATA_DIR,
    source: process.env.DATA_DIR ? 'DATA_DIR'
      : process.env.RAILWAY_VOLUME_MOUNT_PATH ? 'Railway volume'
      : 'ephemeral local disk',
    note: STORAGE_DURABLE
      ? 'State survives redeploys.'
      : 'Local disk. State survives ordinary restarts here, but a hosted redeploy may wipe it. On Railway, attach a volume before you rely on the paper book or connect Robinhood.', 
  };
}

// Stage logging for host logs. Never pass tokens, codes, passwords, or
// account identifiers into this function.
export function logStage(stage, fields = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), stage, ...fields }));
}

// Atomic JSON save: write a temp file, then rename over the target, so a
// crash mid-write cannot leave a half-written state file.
export function saveJson(file, value, mode = 0o600) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
  fs.renameSync(tmp, file);
}
export function loadJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Kill switch state, persisted so a redeploy cannot quietly re-enable a bot
// you stopped. Fails closed: an unreadable state file counts as killed.
const STATE_FILE = path.join(DATA_DIR, 'state.json');
export function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { killed: false, updatedAt: null };
  const s = loadJson(STATE_FILE);
  if (!s || typeof s.killed !== 'boolean') return { killed: true, updatedAt: null, note: 'state file unreadable, failing closed' };
  return s;
}
export function saveState(patch) {
  const next = { ...loadState(), ...patch, updatedAt: new Date().toISOString() };
  delete next.note;
  saveJson(STATE_FILE, next);
  return next;
}
