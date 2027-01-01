import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import db from '../../database.js';
import { reportOffsiteBackup, offsiteBackupWarning } from '../services/offsiteBackup.js';
import { todayFor, sectionsFor } from '../services/today.js';
import { runBackup, restore, loadKey, copies, prune, doneToday, checkDrive } from '../../scripts/offsite_backup_worker.mjs';

const SECRET_TEXT = 'Client-name-that-must-not-be-readable';
let root; let cfg; let reports;

/** A stand-in for the server: the same tar the SSH script makes. */
function makeSource({ clients = 1 } = {}) {
  const src = fs.mkdtempSync(path.join(root, 'src-'));
  const d = new Database(path.join(src, 'offsite-backup.db'));
  d.exec('CREATE TABLE crm_clients (id INTEGER PRIMARY KEY, name TEXT)');
  for (let i = 0; i < clients; i++) d.prepare('INSERT INTO crm_clients (name) VALUES (?)').run(SECRET_TEXT);
  d.close();
  fs.mkdirSync(path.join(src, 'public/uploads'), { recursive: true });
  fs.writeFileSync(path.join(src, 'public/uploads/a.txt'), 'photo');
  return () => spawn('tar', ['-czf', '-', '-C', src, 'offsite-backup.db', 'public'], { stdio: ['ignore', 'pipe', 'pipe'] });
}
const run = (over = {}) => runBackup({ ...cfg, source: makeSource(), report: async (r) => { reports.push(r); }, ...over });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'offsite-test-'));
  cfg = { dir: path.join(root, 'drive'), keyFile: path.join(root, 'keys/backup.key') };
  reports = [];
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the backup worker', () => {
  it('saves an encrypted copy that restores to the same data', async () => {
    const r = await run();
    expect(r).toMatchObject({ ok: true, copies: 1 });
    expect(reports).toEqual([r]);
    const file = path.join(cfg.dir, r.file);
    expect(fs.readFileSync(file).includes(SECRET_TEXT)).toBe(false);
    expect(fs.statSync(cfg.keyFile).mode & 0o777).toBe(0o600);
    const out = path.join(root, 'out');
    const restored = new Database(await restore(file, out, loadKey(cfg.keyFile, cfg.dir)));
    expect(restored.prepare('SELECT name FROM crm_clients').get().name).toBe(SECRET_TEXT);
    restored.close();
    expect(fs.readFileSync(path.join(out, 'public/uploads/a.txt'), 'utf8')).toBe('photo');
  });

  it('refuses a changed file and a wrong key, unpacking nothing', async () => {
    const { file } = await run();
    const full = path.join(cfg.dir, file);
    const key = loadKey(cfg.keyFile, cfg.dir);
    await expect(restore(full, path.join(root, 'o1'), Buffer.alloc(32))).rejects.toThrow(/damaged, or this is the wrong key/);
    const bytes = fs.readFileSync(full); bytes[bytes.length >> 1] ^= 1; fs.writeFileSync(full, bytes);
    await expect(restore(full, path.join(root, 'o2'), key)).rejects.toThrow(/damaged/);
    expect(fs.readdirSync(path.join(root, 'o2'))).toEqual([]);
  });

  it('never keeps a copy that was cut short or has no clients, and leaves older copies alone', async () => {
    await run({ now: new Date('2027-01-01T20:00:00Z') });
    const cut = () => spawn('bash', ['-c', 'head -c 5000 /dev/urandom; echo "Connection closed" >&2; exit 255'], { stdio: ['ignore', 'pipe', 'pipe'] });
    expect(await run({ force: true, source: cut })).toEqual({ ok: false, error: 'Copying from the server failed: Connection closed' });
    expect(await run({ force: true, source: makeSource({ clients: 0 }) })).toMatchObject({ ok: false, error: expect.stringMatching(/no clients/) });
    expect(fs.readdirSync(cfg.dir)).toEqual(['hyphening-20270101-200000.hmbackup']);
  });

  it('runs once per day in India', async () => {
    await run({ now: new Date('2027-01-01T19:30:00Z') }); // 01:00 on the 2nd
    expect(doneToday(cfg.dir, new Date('2027-01-02T18:00:00Z'))).toBe(true);
    expect(await run({ now: new Date('2027-01-01T19:40:00Z') })).toEqual({ skipped: true });
    expect(doneToday(cfg.dir, new Date('2027-01-02T19:30:00Z'))).toBe(false);
    expect(reports).toHaveLength(1);
  });

  it('keeps the newest 30 and touches nothing else', () => {
    fs.mkdirSync(cfg.dir);
    for (let d = 1; d <= 31; d++) fs.writeFileSync(path.join(cfg.dir, `hyphening-202701${String(d).padStart(2, '0')}-193000.hmbackup`), 'x');
    fs.writeFileSync(path.join(cfg.dir, 'holiday photo.jpg'), 'x');
    expect(prune(cfg.dir)).toEqual(['hyphening-20270101-193000.hmbackup']);
    expect(copies(cfg.dir)).toHaveLength(30);
    expect(fs.existsSync(path.join(cfg.dir, 'holiday photo.jpg'))).toBe(true);
    expect(prune(cfg.dir)).toEqual([]);
  });

  it('reports a drive that is not plugged in, and makes no folder for it', async () => {
    const dir = '/Volumes/No Such Drive 42/Backups';
    expect(() => checkDrive(dir)).toThrow(/not plugged in/);
    expect(await run({ dir })).toEqual({ ok: false, error: 'The external drive "No Such Drive 42" is not plugged in' });
    expect(reports).toHaveLength(1);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('does not make a new key while older copies need the lost one', async () => {
    await run();
    fs.rmSync(cfg.keyFile);
    expect(await run({ force: true })).toMatchObject({ ok: false, error: expect.stringMatching(/key is missing/) });
    expect(fs.existsSync(cfg.keyFile)).toBe(false);
  });
});

describe('the Today warning', () => {
  beforeAll(() => db.exec('BEGIN'));
  afterAll(() => db.exec('ROLLBACK'));
  const card = (role) => todayFor({ id: 1, role }).sections.find((s) => s.key === 'offsite_backup');

  it('warns admins until a good copy arrives, then again after 2 days', () => {
    db.prepare('UPDATE offsite_backup SET ok_at = NULL, error = NULL').run();
    expect(card('admin')).toMatchObject({ count: 1, items: [{ label: 'No backup on the external drive yet' }] });
    expect(reportOffsiteBackup({ ok: true, file: 'a.hmbackup', bytes: 5, copies: 1 }).success).toBe(true);
    expect(card('admin').count).toBe(0);
    reportOffsiteBackup({ ok: false, error: 'The drive is not plugged in' });
    expect(card('admin').count).toBe(0); // one bad night is not a warning yet
    expect(offsiteBackupWarning(new Date(Date.now() + 49 * 3600000))).toEqual({ label: 'The nightly backup has stopped', detail: 'The drive is not plugged in', when: '2 days ago' });
    expect(reportOffsiteBackup({}).success).toBe(false);
  });

  it('is for admins only', () => {
    for (const role of ['ops_social_media_manager', 'ops_video_editor', 'api_readonly']) expect(sectionsFor(role)).not.toContain('offsite_backup');
  });
});
