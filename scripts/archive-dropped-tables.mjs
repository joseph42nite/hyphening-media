#!/usr/bin/env node
/**
 * Saves the artist-curation and freelancer tables as CSVs in data/archive/
 * before migration 130 drops them. Run on the server from the app folder after
 * `git pull` and before the restart that applies the migration. Read-only; a
 * table that is already gone is skipped.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';

const TABLES = [
  'artists', 'venues', 'gig_status', 'artist_message_templates', 'venue_artist_message_templates',
  'freelancers', 'freelancer_monthly_payments',
];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'data', 'archive');
const db = new Database(path.join(ROOT, 'data', 'ops_dashboard.db'), { readonly: true });

const cell = (v) => {
  if (v === null || v === undefined) return '';
  const s = Buffer.isBuffer(v) ? v.toString('base64') : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

fs.mkdirSync(outDir, { recursive: true });
for (const table of TABLES) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) {
    console.log(`skip ${table} (not found)`);
    continue;
  }
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  const rows = db.prepare(`SELECT * FROM ${table}`).all();
  const lines = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))];
  fs.writeFileSync(path.join(outDir, `${table}.csv`), lines.join('\n') + '\n');
  console.log(`saved ${table}: ${rows.length} rows`);
}
db.close();
