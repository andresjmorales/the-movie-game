const test = require('node:test');
const assert = require('node:assert');
const { runInstantRunoff, runPoints } = require('../lib/rcv');

test('outright majority wins in round one', () => {
  const r = runInstantRunoff(['a', 'b', 'c'], [['a', 'b', 'c'], ['a', 'c', 'b'], ['b', 'a', 'c']]);
  assert.equal(r.winner, 'a');
  assert.equal(r.rounds.length, 1);
});

test('eliminated votes transfer to next choice', () => {
  // first choices: a=2, b=2, c=1 -> c out, its voter prefers b -> b wins 3-2
  const ballots = [['a', 'b', 'c'], ['a', 'c', 'b'], ['b', 'a', 'c'], ['b', 'c', 'a'], ['c', 'b', 'a']];
  const r = runInstantRunoff(['a', 'b', 'c'], ballots);
  assert.equal(r.winner, 'b');
  assert.equal(r.rounds[0].eliminated, 'c');
});

test('vetoed candidates are skipped on ballots', () => {
  const r = runInstantRunoff(['b', 'c'], [['a', 'b', 'c'], ['a', 'c', 'b'], ['a', 'b', 'c']]);
  assert.equal(r.winner, 'b');
});

test('no ballots falls back to a random pick', () => {
  const r = runInstantRunoff(['a', 'b'], [], () => 0.99);
  assert.equal(r.winner, 'b');
});

test('points: a shared second choice can beat the most first places', () => {
  const ballots = [['a', 'b', 'c'], ['a', 'b', 'c'], ['a', 'b', 'c'], ['c', 'b', 'a'], ['c', 'b', 'a'], ['b', 'c', 'a']];
  const r = runPoints(['a', 'b', 'c'], ballots);
  assert.deepEqual(r, { winner: 'b', borda: { a: 12, b: 13, c: 11 }, tie: null });
  assert.equal(runInstantRunoff(['a', 'b', 'c'], ballots, () => 0).rounds[0].eliminated, 'b');
});

test('points: vetoed movies are skipped and the rest move up', () => {
  const r = runPoints(['b', 'c'], [['a', 'b', 'c'], ['b', 'a', 'c'], ['c', 'a', 'b']]);
  assert.deepEqual(r.borda, { b: 5, c: 4 });
});

test('points: ties go to first places, then a coin flip', () => {
  const tied = [['a', 'b', 'c'], ['a', 'b', 'c'], ['c', 'b', 'a'], ['b', 'c', 'a']];
  assert.deepEqual(runPoints(['a', 'b', 'c'], [...tied, ['a', 'c', 'b']]).tie, null);
  const r = runPoints(['a', 'b', 'c', 'd'], [['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'], ['c', 'b', 'd', 'a']]);
  assert.deepEqual([r.winner, r.borda.a, r.borda.b, r.tie], ['a', 9, 9, 'firsts']);
  assert.deepEqual(runPoints(['a', 'b'], [['a', 'b'], ['b', 'a']], () => 0.99), { winner: 'b', borda: { a: 3, b: 3 }, tie: 'flip' });
  assert.equal(runPoints(['a', 'b'], [], () => 0).winner, 'a');
  assert.equal(runPoints([], []).winner, null);
});

test('single candidate wins', () => {
  assert.equal(runInstantRunoff(['x'], [['x']]).winner, 'x');
  assert.equal(runInstantRunoff([], []).winner, null);
});
