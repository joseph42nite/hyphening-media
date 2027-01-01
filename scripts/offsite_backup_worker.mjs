#!/usr/bin/env node
/**
 * The nightly copy of the portal's data on the external drive.
 *
 * Takes a consistent copy of the live database plus the files that exist only on
 * the server (uploads, blog audio, blog covers), encrypts it while it arrives,
 * then opens the finished file again and checks the database inside before it
 * counts. The newest 30 are kept. The result goes to the portal, whose Today
 * page warns when no good copy has arrived for 2 days.
 *
 * The server's .env is not in the copy, on purpose: saved passwords inside the
 * database stay unreadable without the keys that live there.
 *
 * Started by the night connector only: launchd's day copy can't reach the
 * external drive (scripts/mac_connector.mjs).
 *
 *   node scripts/offsite_backup_worker.mjs --once      back up, unless today's is done
 *   node scripts/offsite_backup_worker.mjs --force     back up now
 *   node scripts/offsite_backup_worker.mjs --restore <file> <new folder>
 *
 * Env: BACKUP_DIR       default /Volumes/Mac Valhalla/Hyphening Backups
 *      BACKUP_KEY_FILE  default ~/.config/hyphening/backup.key (made on the first run)
 *      BACKUP_SSH_HOST  default hyphening;  BACKUP_REMOTE_DIR  default hyphening
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';
import { hook } from './lib/hook.mjs';

export const KEEP = 30;
export const NAME = /^hyphening-\d{8}-\d{6}\.hmbackup$/;
const MAGIC = Buffer.from('HMBAK001');
const IV = 12;
const TAG = 16;
const DB_FILE = 'offsite-backup.db'; // the database's name inside a copy
const STALL_MS = 5 * 60 * 1000;

export const settings = () => ({
  dir: process.env.BACKUP_DIR || '/Volumes/Mac Valhalla/Hyphening Backups',
  keyFile: process.env.BACKUP_KEY_FILE || path.join(os.homedir(), '.config/hyphening/backup.key'),
  host: process.env.BACKUP_SSH_HOST || 'hyphening',
  remoteDir: process.env.BACKUP_REMOTE_DIR || 'hyphening',
});

/** Names of the finished copies, oldest first. */
export const copies = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => NAME.test(f)).sort() : []);

const istDay = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/** Whether a finished copy was already made on this date in India. */
export function doneToday(dir, now = new Date()) {
  const last = copies(dir).at(-1);
  if (!last) return false;
  const [, y, m, d, H, M, S] = last.match(/(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/);
  return istDay(new Date(Date.UTC(y, m - 1, d, H, M, S))) === istDay(now);
}

/** The drive must really be mounted: a leftover /Volumes folder would fill the Mac's own disk. */
export function checkDrive(dir) {
  const m = dir.match(/^\/Volumes\/[^/]+/);
  if (!m) return;
  let there = false;
  try { there = fs.statSync(m[0]).dev !== fs.statSync('/Volumes').dev; } catch { /* not there */ }
  if (!there) throw new Error(`The external drive "${path.basename(m[0])}" is not plugged in`);
}

/** The key, made on the very first run. Never remade once copies exist: they need the old one. */
export function loadKey(keyFile, dir) {
  if (!fs.existsSync(keyFile)) {
    if (copies(dir).length) throw new Error(`The backup key is missing from ${keyFile}, and older copies need it`);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  const hex = fs.readFileSync(keyFile, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`The backup key in ${keyFile} is damaged`);
  return Buffer.from(hex, 'hex');
}

/** Runs on the server: an online copy of the database, then one tar to stdout. */
const remoteScript = (dir) => `set -e
cd ~/'${dir}'
export PATH="$(ls -d $HOME/.nvm/versions/node/v20*/bin | tail -1):$PATH"
T=data/.offsite; rm -rf "$T"; mkdir -m 700 "$T"; trap 'rm -rf "$T"' EXIT
node -e 'const D=require("better-sqlite3");const d=new D("data/ops_dashboard.db",{readonly:true});d.backup("data/.offsite/${DB_FILE}").then(()=>d.close())' >&2
P=""; for p in public/uploads public/audio public/blog-covers; do if [ -d "$p" ]; then P="$P $p"; fi; done
tar -czf - -C "$T" ${DB_FILE} -C "$PWD" $P
`;

/** Default source: that script over SSH. */
export function fromServer({ host, remoteDir }) {
  const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', host, 'bash -s'],
    { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // ssh gone: its exit code says why
  child.stdin.end(remoteScript(remoteDir));
  return child;
}

async function finished(child, what) {
  let err = '';
  child.stderr?.on('data', (d) => { err = (err + d).slice(-500); });
  const [code] = await once(child, 'close');
  if (code !== 0) throw new Error(`${what} failed: ${err.trim().split('\n').at(-1) || `exit ${code}`}`);
}

async function encryptTo(file, child, key) {
  const iv = crypto.randomBytes(IV);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const exit = finished(child, 'Copying from the server');
  exit.catch(() => {}); // awaited below
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => child.kill(), STALL_MS); };
  alive();
  try {
    await pipeline(child.stdout, async function* (src) {
      yield Buffer.concat([MAGIC, iv]);
      for await (const chunk of src) { alive(); yield cipher.update(chunk); }
      await exit; // a copy cut short never gets its closing tag
      yield cipher.final();
      yield cipher.getAuthTag();
    }, fs.createWriteStream(file, { mode: 0o600, flags: 'wx' }));
  } finally { clearTimeout(timer); child.kill(); }
}

/** Decrypt a copy into a new or empty folder. Throws if it is damaged or the key is wrong. */
export async function restore(file, outDir, key) {
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(outDir).length) throw new Error(`${outDir} is not empty`);
  const size = fs.statSync(file).size;
  const head = Buffer.alloc(MAGIC.length + IV);
  const tag = Buffer.alloc(TAG);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, head.length, 0);
    fs.readSync(fd, tag, 0, TAG, Math.max(0, size - TAG));
  } finally { fs.closeSync(fd); }
  if (size < head.length + TAG + 1 || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not a Hyphening backup');
  const open = () => {
    const d = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length));
    d.setAuthTag(tag);
    return d;
  };
  const body = () => fs.createReadStream(file, { start: head.length, end: size - TAG - 1 });
  // First pass proves the whole file is genuine, so nothing tampered with is ever unpacked.
  try {
    await pipeline(body(), open(), async (src) => { for await (const _ of src); });
  } catch { throw new Error('The copy is damaged, or this is the wrong key'); }
  const tar = spawn('tar', ['-xzf', '-', '-C', outDir], { stdio: ['pipe', 'ignore', 'pipe'] });
  const exit = finished(tar, 'Unpacking');
  exit.catch(() => {});
  await pipeline(body(), open(), tar.stdin).catch(() => {}); // tar's own error says more
  await exit;
  return path.join(outDir, DB_FILE);
}

/** Open a finished copy the way a restore would and check the database inside. */
export async function verify(file, key) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-backup-check-'));
  try {
    const db = await restore(file, tmp, key);
    // macOS's own sqlite3: better-sqlite3 only loads in the Node version it was built for, and the night connector may run another.
    const ask = (sql) => execFileSync('sqlite3', ['-bail', db, sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const state = ask('PRAGMA integrity_check;');
    if (state !== 'ok') throw new Error(`The database in the copy is damaged: ${state.slice(0, 100)}`);
    if (!Number(ask('SELECT COUNT(*) FROM crm_clients;'))) throw new Error('The database in the copy has no clients');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** Remove all but the newest `keep` finished copies. Nothing else in the folder is touched. */
export function prune(dir, keep = KEEP) {
  const old = copies(dir).slice(0, -keep);
  for (const f of old) fs.rmSync(path.join(dir, f));
  return old;
}

export async function runBackup({ force = false, now = new Date(), source = fromServer, report = (p) => hook('report_offsite_backup', p), ...over } = {}) {
  const cfg = { ...settings(), ...over };
  let part;
  let result;
  try {
    checkDrive(cfg.dir);
    if (!force && doneToday(cfg.dir, now)) return { skipped: true };
    fs.mkdirSync(cfg.dir, { recursive: true });
    const key = loadKey(cfg.keyFile, cfg.dir);
    const file = `hyphening-${stamp(now)}.hmbackup`;
    const target = path.join(cfg.dir, file);
    part = `${target}.part`;
    await encryptTo(part, source(cfg), key);
    await verify(part, key);
    fs.renameSync(part, target);
    prune(cfg.dir);
    result = { ok: true, file, bytes: fs.statSync(target).size, copies: copies(cfg.dir).length };
  } catch (err) {
    if (part) fs.rmSync(part, { force: true });
    result = { ok: false, error: err.message };
  }
  await report(result).catch((err) => console.error(`[BACKUP] could not tell the portal: ${err.message}`));
  return result;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [flag, file, out] = process.argv.slice(2);
  if (flag === '--restore') {
    if (!file || !out) { console.error('Usage: --restore <file> <new folder>'); process.exit(1); }
    const cfg = settings();
    if (!fs.existsSync(cfg.keyFile)) { console.error(`The backup key is not at ${cfg.keyFile}`); process.exit(1); }
    try { console.log(`[BACKUP] Restored. Database: ${await restore(file, out, loadKey(cfg.keyFile, cfg.dir))}`); }
    catch (err) { console.error(`[BACKUP] ${err.message}`); process.exit(1); }
  } else if (flag === '--once' || flag === '--force') {
    const r = await runBackup({ force: flag === '--force' });
    if (r.ok) console.log(`[BACKUP] Saved ${r.file} (${(r.bytes / 1e6).toFixed(1)} MB), ${r.copies} kept.`);
    else if (!r.skipped) { console.error(`[BACKUP] ${r.error}`); process.exitCode = 1; }
  } else { console.error('Use --once, --force or --restore <file> <new folder>'); process.exit(1); }
}
