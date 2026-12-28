import assert from 'node:assert/strict';
import test from 'node:test';
import { HELP } from '../web/help.js';

const kinds = ['p', 'note', 'group', 'steps', 'say', 'terms', 'list'];

function text(value, at) {
  assert.equal(typeof value, 'string', at + ' must be a string');
  assert.ok(value.length, at + ' is empty');
  assert.equal(value, value.trim(), at + ' has leading or trailing whitespace');
}

function array(value, at) {
  assert.ok(Array.isArray(value) && value.length > 0, at + ' must be a nonempty array');
}

function pairs(value, at) {
  array(value, at);
  for (const [i, pair] of value.entries()) {
    assert.ok(Array.isArray(pair) && pair.length === 2, at + '[' + i + '] must be a pair');
    text(pair[0], at + '[' + i + '][0]');
    text(pair[1], at + '[' + i + '][1]');
  }
}

test('사용 안내의 제목, 소개, 목차 링크와 섹션 구성이 유효하다', () => {
  text(HELP.title, 'HELP.title');
  text(HELP.lead, 'HELP.lead');
  array(HELP.sections, 'HELP.sections');
  const ids = new Set();
  for (const [i, section] of HELP.sections.entries()) {
    const at = 'HELP.sections[' + i + ']';
    text(section.id, at + '.id');
    assert.match(section.id, /^[a-z-]+$/, at + '.id');
    assert.ok(!ids.has(section.id), 'duplicate section id: ' + section.id);
    ids.add(section.id);
    text(section.title, at + '.title');
    array(section.blocks, at + '.blocks');
  }
});

test('사용 안내의 각 블록에는 종류에 맞는 글, 목록, 항목 쌍이 있다', () => {
  for (const section of HELP.sections) {
    for (const [i, block] of section.blocks.entries()) {
      const at = section.id + '.blocks[' + i + ']';
      assert.ok(block && typeof block === 'object' && !Array.isArray(block), at);
      const found = kinds.filter(kind => Object.hasOwn(block, kind));
      assert.equal(found.length, 1, at + ' must have exactly one block type');
      const [kind] = found;
      const field = at + '.' + kind;
      const value = block[kind];
      if (kind === 'p' || kind === 'note') {
        text(value, field);
      } else if (kind === 'group') {
        text(value, field);
        assert.ok(['yes', 'some', 'no'].includes(block.mark), at + '.mark');
        // The "not supported" group has no condition to display.
        if (block.mark !== 'no' || block.when !== '') text(block.when, at + '.when');
        pairs(block.items, at + '.items');
      } else if (kind === 'terms') {
        pairs(value, field);
      } else {
        if (kind === 'say' && Object.hasOwn(block, 'label')) text(block.label, at + '.label');
        array(value, field);
        for (const [j, line] of value.entries()) text(line, field + '[' + j + ']');
      }
    }
  }
});
