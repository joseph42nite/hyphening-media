import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pruneBackups, PREDEPLOY } from '../../scripts/lib/pruneBackups.mjs';

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-backups-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const touch = (name) => fs.writeFileSync(path.join(dir, name), 'x');
const backup = (day, time = '120000') => `ops_dashboard.db.bak-predeploy-202612${String(day).padStart(2, '0')}-${time}`;
const left = () => fs.readdirSync(dir).sort();

describe('pruneBackups', () => {
  it('keeps the newest ten and removes the rest, oldest first', () => {
    for (let d = 1; d <= 14; d++) touch(backup(d));
    const gone = pruneBackups(dir);
    expect(gone).toEqual([1, 2, 3, 4].map(d => backup(d)));
    expect(left()).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map(d => backup(d)));
  });

  it('orders by the time in the name, including several on one day', () => {
    touch(backup(16, '111704'));
    touch(backup(16, '061817'));
    touch(backup(15, '235959'));
    expect(pruneBackups(dir, 2)).toEqual([backup(15, '235959')]);
    expect(left()).toEqual([backup(16, '061817'), backup(16, '111704')]);
  });

  it('never touches the live database or hand-made backups', () => {
    const others = ['ops_dashboard.db', 'ops_dashboard.db-wal', 'backup-2026-07-29.db',
      'backup-pre-qbot-20261016102231.db', 'ops_dashboard.db.bak-predeploy-20261216-111704.partial'];
    others.forEach(touch);
    for (let d = 1; d <= 3; d++) touch(backup(d));
    pruneBackups(dir, 1);
    expect(left()).toEqual([...others, backup(3)].sort());
    expect(others.some(f => PREDEPLOY.test(f))).toBe(false);
  });

  it('does nothing when there are ten or fewer', () => {
    for (let d = 1; d <= 10; d++) touch(backup(d));
    expect(pruneBackups(dir)).toEqual([]);
    expect(left().length).toBe(10);
  });

  it('falls back to ten for a nonsense keep count, so it never deletes them all', () => {
    for (let d = 1; d <= 12; d++) touch(backup(d));
    expect(pruneBackups(dir, 0).length).toBe(2);
    expect(left().length).toBe(10);
  });
});
