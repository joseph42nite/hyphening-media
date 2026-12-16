#!/usr/bin/env node
/**
 * Online backup of the dashboard database before a deploy, to
 * data/ops_dashboard.db.bak-predeploy-<timestamp>. Run on the server from the
 * app folder; the deploy manifest's first command. Keeps the newest 10 such
 * copies (BACKUP_KEEP to change it) and removes older ones.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { pruneBackups, DEFAULT_KEEP } from './lib/pruneBackups.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ts = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const target = path.join(ROOT, 'data', `ops_dashboard.db.bak-predeploy-${ts}`);
const db = new Database(path.join(ROOT, 'data', 'ops_dashboard.db'), { readonly: true });
await db.backup(target);
db.close();
console.log(`backup ok ${path.basename(target)}`);

// Only once the new copy exists: drop all but the newest BACKUP_KEEP (default
// 10). A failure here is reported, never fatal: the backup itself succeeded.
try {
  const gone = pruneBackups(path.join(ROOT, 'data'), Number(process.env.BACKUP_KEEP) || DEFAULT_KEEP);
  if (gone.length) console.log(`removed ${gone.length} older backup(s), oldest ${gone[0]}`);
} catch (err) {
  console.warn(`could not remove older backups: ${err.message}`);
}
