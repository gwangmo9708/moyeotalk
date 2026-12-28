import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAvatarStore } from '../server/avatars.js';
import { UserError } from '../server/hub.js';

const limit = 256 * 1024;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const url = (type, bytes) => 'data:image/' + type + ';base64,' + bytes.toString('base64');
const image = url('png', png);
const sized = size => Buffer.concat([png, Buffer.alloc(size - png.length)]);

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-avatars-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'avatars');
  const open = () => createAvatarStore({ dir });
  return { dir, open, store: open() };
}

test('프로필은 AI별로 저장하며 재시작해도 남고 조회 결과는 복사본이다', t => {
  const { dir, open, store } = setup(t);
  assert.deepEqual(store.all(), {});
  const expected = { claude: image, codex: url('jpeg', jpeg), 'demo_AI-2': url('webp', webp) };
  for (const [id, data] of Object.entries(expected)) assert.equal(store.save(id, data), data);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'claude.png')), png);
  store.all().claude = 'changed';
  assert.deepEqual(store.all(), expected);
  assert.deepEqual(open().all(), expected);
});

test('같은 형식으로 덮어쓰기, 다른 형식으로 교체, 반복 삭제는 다른 AI에 영향을 주지 않는다', t => {
  const { dir, open, store } = setup(t);
  store.save('codex', image);
  store.save('claude', image);
  store.save('codex', url('png', sized(100)));
  assert.equal(open().all().codex, url('png', sized(100)));
  store.save('codex', url('jpeg', jpeg));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['claude.png', 'codex.jpg']);
  store.save('codex', url('webp', webp));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['claude.png', 'codex.webp']);
  const reopened = open();
  reopened.remove('codex');
  reopened.remove('codex');
  assert.deepEqual(reopened.all(), { claude: image });
  assert.deepEqual(open().all(), { claude: image });
  assert.deepEqual(fs.readdirSync(dir), ['claude.png']);
});

test('저장과 삭제 모두 잘못된 AI ID를 거절한다', t => {
  const { store } = setup(t);
  for (const id of ['', '..', '../x', '..\\x', 'a/b', 'a.png', 'a:b', 'a\n', 'a'.repeat(41), null, 1, ['x']]) {
    assert.throws(() => store.save(id, image), UserError);
    assert.throws(() => store.remove(id), UserError);
  }
  store.save('a'.repeat(40), image);
  store.save('__proto__', image);
  assert.equal(store.all().__proto__, image);
});

test('MIME과 매직 넘버를 함께 검사하고 SVG, GIF, 가짜 WebP를 거절한다', t => {
  const { store, open } = setup(t);
  store.save('claude', image);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const bad of [
    url('jpeg', png), url('png', jpeg), url('webp', png), url('png', png.subarray(0, 7)),
    url('svg+xml', svg), url('png', svg), url('gif', Buffer.from('GIF89a')),
    url('webp', Buffer.from('RIFF1234WAVE')), url('webp', Buffer.from('FAKE1234WEBP')),
    'data:image/svg+xml,<svg/>', 'data:image/png,abc', null, { image },
  ]) assert.throws(() => store.save('claude', bad), UserError);
  assert.deepEqual(store.all(), { claude: image });
  assert.deepEqual(open().all(), store.all());
});

test('256KB까지 허용하고 인코딩 길이가 같은 초과분과 긴 입력도 거절한다', t => {
  const { store, open } = setup(t);
  const max = url('png', sized(limit));
  store.save('codex', max);
  assert.equal(open().all().codex, max);
  for (const size of [limit + 1, limit + 2, limit + 3, limit * 2]) {
    assert.throws(() => store.save('codex', url('png', sized(size))),
      error => error instanceof UserError && /너무 큽니다/.test(error.message));
  }
  assert.equal(open().all().codex, max);
});

test('깨진 base64와 잘못된 패딩을 거절하며 오류에 그림 내용을 싣지 않는다', t => {
  const { store } = setup(t);
  const prefix = 'data:image/png;base64,';
  for (const data of [prefix, image + '!!!!', image + '    ', image.slice(0, -1),
    image.replace('YII=', 'YIJ='), image + 'AAAA', image.replace('AAAANS', 'AA!!NS')]) {
    assert.throws(() => store.save('x', data), error => error instanceof UserError
      && /[가-힣]/.test(error.message) && !error.message.includes('iVBOR') && !error.message.includes('base64'));
  }
  assert.deepEqual(store.all(), {});
});

test('시작할 때 이상한 파일, 폴더, 임시 파일, 큰 파일은 무시하고 유효한 최신 사진만 쓴다', t => {
  const { dir, open } = setup(t);
  const put = (name, bytes) => fs.writeFileSync(path.join(dir, name), bytes);
  put('claude.png', png);
  put('claude.jpg', jpeg);
  fs.utimesSync(path.join(dir, 'claude.png'), 1, 1);
  put('codex.jpeg', jpeg);
  put('bad.png', jpeg);
  put('fake.webp', Buffer.from('<svg/>'));
  put('bad id.png', png);
  put('a.b.png', png);
  put('leftover.tmp', png);
  put('large.png', sized(limit + 1));
  put('vector.svg', png);
  fs.mkdirSync(path.join(dir, 'folder.png'));
  const restored = open();
  assert.deepEqual(restored.all(), { claude: url('jpeg', jpeg), codex: url('jpeg', jpeg) });
  restored.remove('claude');
  assert.deepEqual(open().all(), { codex: url('jpeg', jpeg) });
});

test('파일 교체가 실패하면 기존 사진을 유지하고 임시 파일을 남기지 않는다', t => {
  const { store, dir, open } = setup(t);
  store.save('a', image);
  fs.mkdirSync(path.join(dir, 'a.webp'));
  assert.throws(() => store.save('a', url('webp', webp)), UserError);
  assert.deepEqual(store.all(), { a: image });
  assert.deepEqual(open().all(), store.all());
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.png', 'a.webp']);
});
