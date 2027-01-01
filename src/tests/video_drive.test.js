import { it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { reelsFolder, safeName, saveToDrive } from '../../scripts/lib/driveFolder.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'video-drive-'));

it('finds the reels folder, and says what is missing', () => {
  const cloud = tmp();
  expect(() => reelsFolder(path.join(cloud, 'none'))).toThrow(/not set up/);
  fs.mkdirSync(path.join(cloud, 'GoogleDrive-a@b.test/My Drive'), { recursive: true });
  expect(() => reelsFolder(cloud)).toThrow(/Create it/);
  const dir = path.join(cloud, 'GoogleDrive-a@b.test/My Drive/Hyphening Reels');
  fs.mkdirSync(dir);
  expect(reelsFolder(cloud)).toBe(dir);
});

it('copies the files and waits until each has its link', async () => {
  const root = tmp(); const from = path.join(tmp(), 'x.mp4');
  fs.writeFileSync(from, 'video');
  let asked = 0;
  const find = async (id, folders, name, bytes) => (++asked < 3 ? null : { link: `https://drive.google.com/${id}/${folders[0]}/${name}/${bytes}` });
  const saved = await saveToDrive([{ from, name: 'acne-v1.mp4' }], { client: 'Dr. Divya / Skin', title: '../Acne: why?' }, { dir: root, id: 'R' }, { find, everyMs: 1 });
  expect(saved).toEqual([{ name: 'acne-v1.mp4', bytes: 5, link: 'https://drive.google.com/R/Dr. Divya Skin/acne-v1.mp4/5' }]);
  expect(fs.readFileSync(path.join(root, 'Dr. Divya Skin/Acne why/acne-v1.mp4'), 'utf8')).toBe('video');
  await expect(saveToDrive([{ from, name: 'b.mp4' }], { client: 'a', title: 'b' }, { dir: root, id: 'R' }, { find: async () => null, waitMs: 0 })).rejects.toThrow(/not finished uploading/);
});

it('keeps folder names safe', () => {
  expect(safeName('..')).toBe('Untitled');
  expect(safeName('a/b\\c')).toBe('a b c');
});
