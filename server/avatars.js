import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './hub.js';

const MAX_BYTES = 256 * 1024;
const ID = /^[\w-]{1,40}$/;
const EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'];
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');
const TOO_LARGE = '그림이 너무 큽니다. 256KB 이하의 그림을 골라 주세요.';
const BAD_IMAGE = '그림 데이터를 읽을 수 없습니다. 다른 그림을 골라 주세요.';
const BAD_FORMAT = 'PNG, JPG, WebP 그림만 쓸 수 있습니다.';

function checkId(id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new UserError('AI 이름을 확인해 주세요.');
}

// Use the same byte checks for uploads and files found at startup.
function asDataUrl(ext, bytes) {
  if (bytes.length > MAX_BYTES) throw new UserError(TOO_LARGE);
  const type = ext === 'jpg' ? 'jpeg' : ext;
  const valid = (type === 'png' && bytes.subarray(0, 8).equals(PNG))
    || (type === 'jpeg' && bytes.subarray(0, 3).equals(JPEG))
    || (type === 'webp' && bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF'
      && bytes.toString('latin1', 8, 12) === 'WEBP');
  if (!valid) throw new UserError(BAD_FORMAT);
  return 'data:image/' + type + ';base64,' + bytes.toString('base64');
}

function decode(image) {
  if (typeof image !== 'string') throw new UserError(BAD_IMAGE);
  const header = /^data:image\/(png|jpeg|webp);base64,/.exec(image);
  if (!header) throw new UserError(BAD_FORMAT);
  const size = image.length - header[0].length;
  const padding = image.endsWith('==') ? 2 : image.endsWith('=') ? 1 : 0;
  if (size / 4 * 3 - padding > MAX_BYTES) throw new UserError(TOO_LARGE);
  if (!size || size % 4) throw new UserError(BAD_IMAGE);
  const bytes = Buffer.from(image.slice(header[0].length), 'base64');
  const ext = header[1] === 'jpeg' ? 'jpg' : header[1];
  // Node's decoder tolerates whitespace, invalid characters and noncanonical padding.
  if (asDataUrl(ext, bytes) !== image) throw new UserError(BAD_IMAGE);
  return { ext, bytes };
}

function writeAtomically(dir, name, bytes) {
  const temp = path.join(dir, randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, path.join(dir, name));
  } catch (error) {
    fs.unlinkSync(temp);
    throw error;
  }
}

export function createAvatarStore({ dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const images = new Map();
  const modified = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const [id, ext, extra] = entry.name.split('.');
    if (extra !== undefined || !ID.test(id) || !EXTENSIONS.includes(ext)) continue;
    try {
      const file = path.join(dir, entry.name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_BYTES || modified.get(id) > stat.mtimeMs) continue;
      // A crash between rename and cleanup can leave two formats. Prefer the newest valid one.
      images.set(id, asDataUrl(ext, fs.readFileSync(file)));
      modified.set(id, stat.mtimeMs);
    } catch { /* An unreadable or invalid file must not prevent the app from starting. */ }
  }

  function removeFiles(id, keep) {
    for (const ext of EXTENSIONS) {
      if (ext === keep) continue;
      const file = path.join(dir, id + '.' + ext);
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) fs.unlinkSync(file);
    }
  }

  return {
    all: () => Object.fromEntries(images),
    save(id, image) {
      checkId(id);
      const { ext, bytes } = decode(image);
      try {
        writeAtomically(dir, id + '.' + ext, bytes);
        images.set(id, image);
        removeFiles(id, ext);
        return image;
      } catch {
        throw new UserError('프로필 사진을 저장하지 못했습니다. 폴더 권한과 남은 공간을 확인해 주세요.');
      }
    },
    remove(id) {
      checkId(id);
      try {
        removeFiles(id);
        images.delete(id);
      } catch {
        throw new UserError('프로필 사진을 지우지 못했습니다. 폴더 권한을 확인해 주세요.');
      }
    },
  };
}
