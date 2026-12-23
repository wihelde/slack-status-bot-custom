const { test } = require('node:test');
const assert = require('node:assert/strict');
const { roundtrip } = require('./roundtrip.cjs');

const original = { text: 'Lunch', emoji: 'avocado', duration: 'Don’t clear' };
const tests = [{ text: 'First track', emoji: 'pizza' }, { text: 'Second track', emoji: 'broccoli' }];

function workspace({ changeDuringReadback = false, initial = original } = {}) {
  let value = initial;
  const writes = [];
  return {
    current: () => value,
    writes,
    async operate(operation, status, expected) {
      if (operation === 'read') {
        if (changeDuringReadback && writes.length === 1) value = { ...original, text: 'Manual focus' };
        return { kind: 'ok', status: value };
      }
      if (operation === 'check-emoji') return { kind: 'ok' };
      assert.deepEqual(expected, value);
      value = { ...value, ...(operation === 'clear' ? { text: '', emoji: '' } : status) };
      writes.push(value);
      return { kind: 'ok' };
    },
  };
}

test('verifies simulated tracks, clearing and restoration of the previous profile', async () => {
  const fixture = workspace();
  assert.deepEqual(await roundtrip(fixture.operate, tests), { kind: 'ok', verifiedUpdates: 2 });
  assert.deepEqual(fixture.writes.map(value => value.text), ['First track', 'Second track', '', 'Lunch']);
  assert.deepEqual(fixture.current(), original);
});

test('does not restore over a manual status chosen between profile updates', async () => {
  const fixture = workspace({ changeDuringReadback: true });
  const result = await roundtrip(fixture.operate, tests);
  assert.equal(result.kind, 'status-changed-elsewhere');
  assert.equal(result.verifiedUpdates, 0);
  assert.equal(result.observed.matchesOriginalText, false);
  assert.deepEqual(fixture.writes.map(value => value.text), ['First track']);
  assert.equal(fixture.current().text, 'Manual focus');
});
