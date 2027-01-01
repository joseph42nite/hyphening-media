/**
 * Finished videos go to Google Drive through Drive for desktop: the worker copies
 * them into its folder on this Mac, the app uploads them, and the read-only
 * service account (drive.mjs) finds the link once the whole file has arrived.
 * Nothing in Drive is ever deleted or shared from here.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { run } from './proc.mjs';
import { findFile, canOpen, accountEmail } from './drive.mjs';

export const REELS = process.env.VIDEO_DRIVE_FOLDER || 'Hyphening Reels';
const CLOUD = path.join(os.homedir(), 'Library/CloudStorage');

/** A name that works as a folder on the Mac and in Drive. */
export const safeName = (s) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).trim() || 'Untitled';

/** Where the reels folder is on this Mac. Throws in plain words when Drive isn't set up. */
export function reelsFolder(cloud = CLOUD) {
  if (process.env.VIDEO_DRIVE_DIR) return process.env.VIDEO_DRIVE_DIR;
  try {
    const accounts = fs.existsSync(cloud) ? fs.readdirSync(cloud).filter((d) => d.startsWith('GoogleDrive')) : [];
    if (!accounts.length) throw new Error('Google Drive for desktop is not set up on the Mac. Install it and sign in.');
    for (const a of accounts) {
      const dir = path.join(cloud, a, 'My Drive', REELS);
      if (fs.existsSync(dir)) return dir;
      fs.readdirSync(path.join(cloud, a)); // existsSync hides a refusal by macOS; this one throws
    }
  } catch (err) {
    if (['EPERM', 'EACCES'].includes(err.code)) throw new Error('macOS does not let the video worker open Google Drive on the Mac. Allow it in System Settings > Privacy & Security > Files & Folders.');
    throw err;
  }
  throw new Error(`There is no "${REELS}" folder in My Drive yet. Create it.`);
}

/** Everything in place to save a video? { dir, id } of the reels folder; throws in plain words when not. */
export async function checkDrive() {
  const dir = reelsFolder();
  // Drive for desktop writes each folder's Drive id on it. Searching by name misses some kinds of sharing.
  const id = (await run('/usr/bin/xattr', ['-p', 'com.google.drivefs.item-id#S', dir])).out.trim();
  if (!/^[-\w]{20,}$/.test(id)) throw new Error(`"${REELS}" has not reached Google Drive yet. Check that Drive is running on the Mac.`);
  if (!await canOpen(id)) throw new Error(`Share the "${REELS}" folder in Google Drive with ${accountEmail()} as Viewer, so its links can be found.`);
  return { dir, id };
}

/** Copy files into <reels>/<client>/<title>/ and wait for their links: [{ from, name }] -> [{ name, bytes, link }]. */
export async function saveToDrive(files, { client, title }, reels, { find = findFile, waitMs = 45 * 60_000, everyMs = 15_000 } = {}) {
  const folders = [safeName(client), safeName(title)];
  const dir = path.join(reels.dir, ...folders);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const dest = path.join(dir, f.name);
    f.bytes = fs.statSync(f.from).size;
    if (!fs.existsSync(dest) || fs.statSync(dest).size !== f.bytes) fs.copyFileSync(f.from, dest);
  }
  const until = Date.now() + waitMs;
  const out = [];
  for (const { name, bytes } of files) {
    for (;;) {
      const found = await find(reels.id, folders, name, bytes);
      if (found) { out.push({ name, bytes, link: found.link }); break; }
      if (Date.now() >= until) throw new Error(`${name} is saved on the Mac but has not finished uploading to Google Drive. Check that Drive is running there, then press Export again.`);
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }
  return out;
}
