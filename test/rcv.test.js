const test = require('node:test');
const assert = require('node:assert');
const { runInstantRunoff } = require('../lib/rcv');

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

test('single candidate wins', () => {
  assert.equal(runInstantRunoff(['x'], [['x']]).winner, 'x');
  assert.equal(runInstantRunoff([], []).winner, null);
});
