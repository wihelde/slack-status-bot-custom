const identical = (a, b) => a.text === b.text && a.emoji === b.emoji;
const empty = { text: '', emoji: '' };
const hasNoExpiration = value => /^don[’']t clear$/i.test(value);

/** Test with unique status text and restore only a status written by this run. */
async function roundtrip(operate, testStatuses) {
  const initial = await operate('read');
  if (initial.kind !== 'ok') return initial;
  const original = initial.status;
  if (!identical(original, empty)) {
    if (!hasNoExpiration(original.duration) || !original.text || !/^[a-z0-9_+-]+$/.test(original.emoji)) {
      return { kind: 'original-status-not-safely-restorable' };
    }
  }
  for (const emoji of new Set([original.emoji, ...testStatuses.map(status => status.emoji)].filter(Boolean))) {
    const check = await operate('check-emoji', { emoji }, original);
    if (check.kind !== 'ok') return { ...check, stage: check.stage ?? 'preflight-emoji' };
  }

  const attempted = [];
  let current = original;
  let verifiedUpdates = 0;
  let failure;
  const describe = status => ({
    textEmpty: status.text === '',
    emojiEmpty: status.emoji === '',
    matchesTestText: testStatuses.some(value => value.text === status.text),
    matchesTestEmoji: testStatuses.some(value => value.emoji === status.emoji),
    matchesOriginalText: original.text === status.text,
    matchesOriginalEmoji: original.emoji === status.emoji,
    duration: !status.duration ? 'empty' : hasNoExpiration(status.duration) ? 'no-expiration' : 'other',
  });
  try {
    for (const target of [...testStatuses, empty]) {
      attempted.push(target);
      const result = await operate(identical(target, empty) ? 'clear' : 'set', target, current);
      if (result.kind !== 'ok') { failure = result; break; }
      const readback = await operate('read');
      if (readback.kind !== 'ok') { failure = readback; break; }
      if (!identical(readback.status, target)) { failure = { kind: 'readback-mismatch', observed: describe(readback.status) }; break; }
      current = readback.status;
      if (!identical(target, empty)) verifiedUpdates++;
    }
  } catch {
    failure = { kind: 'operation-interrupted' };
  }

  try {
    const latest = await operate('read');
    if (latest.kind !== 'ok') return { kind: 'restoration-unverified', cause: latest.kind };
    if (identical(latest.status, original) && (identical(original, empty) || hasNoExpiration(latest.status.duration))) {
      return failure ?? { kind: 'ok', verifiedUpdates };
    }
    if (!attempted.some(target => identical(latest.status, target))) return { kind: 'status-changed-elsewhere', verifiedUpdates, observed: describe(latest.status) };
    const restored = await operate(identical(original, empty) ? 'clear' : 'set', original, latest.status);
    if (restored.kind !== 'ok') return { kind: 'restoration-unverified', cause: restored.kind, stage: restored.stage };
    const readback = await operate('read');
    if (readback.kind !== 'ok' || !identical(readback.status, original) || (!identical(original, empty) && !hasNoExpiration(readback.status.duration))) {
      return { kind: 'restoration-unverified' };
    }
    return failure ?? { kind: 'ok', verifiedUpdates };
  } catch {
    return { kind: 'restoration-unverified', cause: 'operation-interrupted' };
  }
}

module.exports = { roundtrip };
