/**
 * Read-only Google Drive for the video worker, with the same Google service
 * account the SEO tools use. It sees folders shared with that account's address
 * or shared as "anyone with the link". It can't change or delete anything.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

const KEY_FILE = process.env.VIDEO_DRIVE_KEY || path.join(os.homedir(), '.config/claude-seo/service-account.json');
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const API = 'https://www.googleapis.com/drive/v3/files';

let cached = null;
async function token() {
  if (cached && Date.now() < cached.until) return cached.token;
  const key = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const assertion = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url')}`;
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  const json = await res.json().catch(() => ({}));
  if (!json.access_token) throw new Error(`Google sign-in failed (HTTP ${res.status}): ${json.error_description || json.error || 'no token'}`);
  cached = { token: json.access_token, until: Date.now() + 50 * 60_000 };
  return cached.token;
}

const get = async (url, headers = {}) => fetch(url, { headers: { authorization: `Bearer ${await token()}`, ...headers } });

/** The address folders are shared with. */
export const accountEmail = () => JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')).client_email;

async function search(q) {
  const res = await get(`${API}?${new URLSearchParams({ q: `${q} and trashed = false`, pageSize: '50', orderBy: 'createdTime desc', fields: 'files(id,name,size,webViewLink)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' })}`);
  if (!res.ok) throw new Error(`Google Drive answered HTTP ${res.status}`);
  return (await res.json()).files || [];
}
const quoted = (s) => `'${String(s).replace(/[\\']/g, '\\$&')}'`;

/** Whether the account can open this folder. */
export async function canOpen(id) {
  const res = await get(`${API}/${id}?fields=id&supportsAllDrives=true`);
  if (res.ok) return true;
  if ([403, 404].includes(res.status)) return false;
  throw new Error(`Google Drive answered HTTP ${res.status}`);
}

/** The file at folderId/<folders>/<name>, once it has arrived whole: { id, link }, or null. */
export async function findFile(folderId, folders, name, bytes) {
  let parents = [folderId];
  for (const f of folders) {
    const next = [];
    for (const p of parents) next.push(...(await search(`'${p}' in parents and name = ${quoted(f)} and mimeType = '${FOLDER}'`)).map((x) => x.id));
    parents = next;
  }
  for (const p of parents) {
    const f = (await search(`'${p}' in parents and name = ${quoted(name)}`)).find((x) => Number(x.size) === bytes);
    if (f) return { id: f.id, link: f.webViewLink };
  }
  return null;
}

/** The file or folder id in a Drive link, or null. */
export function driveId(link) {
  const m = /\/(?:folders|d)\/([-\w]{20,})/.exec(link || '') || /[?&]id=([-\w]{20,})/.exec(link || '');
  return m ? m[1] : null;
}

async function info(id) {
  const res = await get(`${API}/${id}?fields=id,name,mimeType,size,shortcutDetails&supportsAllDrives=true`);
  if (res.status === 404) {
    throw new Error(`Google Drive won't open that link. Share the folder with ${accountEmail()} (Viewer), or set it to "Anyone with the link".`);
  }
  if (!res.ok) throw new Error(`Google Drive answered HTTP ${res.status}`);
  return res.json();
}

/** Every video behind a link: the clip itself, or the clips in a folder and its subfolders. */
export async function listVideos(link, maxDepth = 4) {
  const id = driveId(link);
  if (!id) throw new Error('That is not a Google Drive link');
  const found = new Map();
  const visit = async (file, depth) => {
    if (file.mimeType === SHORTCUT) return depth > 0 ? visit(await info(file.shortcutDetails.targetId), depth - 1) : null;
    if (file.mimeType?.startsWith('video/') || /\.(mp4|mov|mxf|m4v)$/i.test(file.name)) { found.set(file.id, { id: file.id, name: file.name, size: Number(file.size) || 0 }); return null; }
    if (file.mimeType !== FOLDER || depth <= 0) return null;
    let pageToken = '';
    do {
      const res = await get(`${API}?${new URLSearchParams({
        q: `'${file.id}' in parents and trashed = false`, pageSize: '200', orderBy: 'name',
        fields: 'nextPageToken,files(id,name,mimeType,size,shortcutDetails)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}),
      })}`);
      if (!res.ok) throw new Error(`Google Drive answered HTTP ${res.status}`);
      const page = await res.json();
      for (const f of page.files) await visit(f, depth - 1);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return null;
  };
  await visit(await info(id), maxDepth);
  return [...found.values()];
}

/** Download one file to `dest`, carrying on from a part already there. */
export async function download(file, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size === file.size) return;
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    try {
      if (have < file.size || !have) {
        const res = await get(`${API}/${file.id}?alt=media&supportsAllDrives=true`, have ? { range: `bytes=${have}-` } : {});
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part, { flags: res.status === 206 ? 'a' : 'w' }));
      }
      const size = fs.statSync(part).size;
      if (file.size && size !== file.size) throw new Error(`got ${size} of ${file.size} bytes`);
      fs.renameSync(part, dest);
      return;
    } catch (err) {
      if (attempt >= 4) throw new Error(`Could not download ${file.name} from Google Drive: ${err.message}`);
      await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
}
