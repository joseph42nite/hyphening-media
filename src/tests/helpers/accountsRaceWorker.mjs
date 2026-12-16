/**
 * One "person" in the accounts race tests (accounts_race.test.js): opens its
 * own connection to the shared test database, waits at the starting line with
 * the others, then runs one accounts function at the same moment as them.
 */
import { workerData, parentPort } from 'worker_threads';
import Database from 'better-sqlite3';

const { dbPath, modulePath, fn, args, barrier } = workerData;
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 10000');
db.pragma('foreign_keys = ON');

const mod = await import(modulePath);
const flag = new Int32Array(barrier);
Atomics.add(flag, 1, 1);      // ready
Atomics.wait(flag, 0, 0);     // wait for "go"

try {
  const result = mod[fn](db, ...args);
  parentPort.postMessage({ ok: true, result: JSON.parse(JSON.stringify(result)) });
} catch (err) {
  parentPort.postMessage({ ok: false, error: err.message, status: err.status ?? null });
} finally {
  db.close();
}
