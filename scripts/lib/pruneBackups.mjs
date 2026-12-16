/**
 * Keep only the newest pre-deploy database backups.
 *
 * Every deploy makes a ~20 MB copy (scripts/backup-db.mjs). Nothing removed
 * them, and by 16 Dec 2026 119 copies (1.5 GB) had filled the server's disk to
 * 95%. Only files named exactly like a pre-deploy backup are touched; the live
 * database and hand-made backups are never matched.
 */

import fs from 'fs';
import path from 'path';

export const PREDEPLOY = /^ops_dashboard\.db\.bak-predeploy-\d{8}-\d{6}$/;
export const DEFAULT_KEEP = 10;

/**
 * Delete all but the `keep` newest pre-deploy backups in `dir`. The timestamp
 * in the name sorts oldest first, so the newest are at the end.
 * Returns the names deleted.
 */
export function pruneBackups(dir, keep = DEFAULT_KEEP) {
  const n = Number.isInteger(keep) && keep >= 1 ? keep : DEFAULT_KEEP;
  const backups = fs.readdirSync(dir).filter(f => PREDEPLOY.test(f)).sort();
  const old = backups.slice(0, Math.max(0, backups.length - n));
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return old;
}
