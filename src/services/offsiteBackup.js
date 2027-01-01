/**
 * What the Mac reports about the nightly copy on the external drive
 * (scripts/offsite_backup_worker.mjs), and the warning shown on the Today page.
 */

import db from '../../database.js';

/** Warn once the last good copy is older than this. */
export const LATE_HOURS = 48;

const row = () => db.prepare('SELECT * FROM offsite_backup WHERE id = 1').get() || {};

/** Webhook report_offsite_backup: { ok: true, file, bytes, copies } or { ok: false, error }. */
export function reportOffsiteBackup(payload = {}) {
  if (payload?.ok === true) {
    if (!payload.file) return { success: false, error: 'file is required' };
    db.prepare("UPDATE offsite_backup SET ok_at = datetime('now'), file = ?, bytes = ?, copies = ?, failed_at = NULL, error = NULL WHERE id = 1")
      .run(String(payload.file).slice(0, 200), Number(payload.bytes) || 0, Number(payload.copies) || 0);
    return { success: true, summary: `Backup recorded: ${payload.file}` };
  }
  if (!payload?.error) return { success: false, error: 'ok or error is required' };
  db.prepare("UPDATE offsite_backup SET failed_at = datetime('now'), error = ? WHERE id = 1").run(String(payload.error).slice(0, 300));
  return { success: true, summary: 'Backup failure recorded' };
}

/** null while a good copy arrived in the last LATE_HOURS, else { label, detail, when }. */
export function offsiteBackupWarning(now = new Date()) {
  const r = row();
  const hours = r.ok_at ? (now - new Date(`${r.ok_at.replace(' ', 'T')}Z`)) / 3600000 : Infinity;
  if (hours < LATE_HOURS) return null;
  return {
    label: r.ok_at ? 'The nightly backup has stopped' : 'No backup on the external drive yet',
    detail: r.error || 'Check that the Mac is on at night and the drive is plugged in',
    when: r.ok_at ? `${Math.floor(hours / 24)} days ago` : undefined,
  };
}
