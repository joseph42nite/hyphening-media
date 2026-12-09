/**
 * Set a new password for an existing dashboard login.
 *
 * Usage (from the app folder, e.g. /home/ubuntu/hyphening):
 *   node scripts/set-password.mjs <email>
 *
 * Asks for the new password twice with the typing hidden, so it never lands
 * in shell history, the process list or logs. Stores a bcrypt hash (cost 12,
 * same as scripts/seed.js), which is what the login route checks against.
 * Uses DB_PATH if set, otherwise ./data/ops_dashboard.db.
 */

import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import readline from 'readline';
import { Writable } from 'stream';

const MIN_LENGTH = 8;

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

/** Read the next line without echoing it. Works for a terminal and for piped input. */
async function askHidden(lines, mutable, prompt) {
  process.stdout.write(prompt);
  mutable.muted = true;
  const { value, done } = await lines.next();
  mutable.muted = false;
  process.stdout.write('\n');
  if (done) fail('no password given; nothing changed');
  return value;
}

async function main() {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email) fail('give the login email, e.g. node scripts/set-password.mjs cinematographer@hyphening.com');

  const dbPath = process.env.DB_PATH || './data/ops_dashboard.db';
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');

  const user = db.prepare('SELECT id, email, name, role, is_active FROM users WHERE lower(email) = ?').get(email);
  if (!user) fail(`no user with email ${email} in ${dbPath}`);

  console.log(`Changing the password for ${user.name} <${user.email}> (role: ${user.role}${user.is_active ? '' : ', INACTIVE'})`);

  const mutable = new Writable({
    write(chunk, encoding, callback) {
      if (!this.muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  mutable.muted = false;
  const rl = readline.createInterface({ input: process.stdin, output: mutable, terminal: process.stdin.isTTY });

  const lines = rl[Symbol.asyncIterator]();
  const first = await askHidden(lines, mutable, 'New password: ');
  const second = await askHidden(lines, mutable, 'Repeat it: ');
  rl.close();

  if (first.length < MIN_LENGTH) fail(`password must be at least ${MIN_LENGTH} characters; nothing changed`);
  if (first !== second) fail('the two passwords do not match; nothing changed');

  const hash = bcrypt.hashSync(first, 12);
  const result = db
    .prepare('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(hash, user.id);

  if (result.changes !== 1) fail('the update did not apply; nothing changed');
  console.log(`Password changed for ${user.email}. It works on the next login; no restart needed.`);
}

main().catch((err) => fail(err.message));
