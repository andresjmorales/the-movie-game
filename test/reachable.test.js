const test = require('node:test');
const assert = require('node:assert');
const { waitForDns } = require('../lib/reachable');

const fail = async () => { throw new Error('ETIMEOUT'); };

test('waits for two good lookups in a row', async () => {
  const results = [false, true, false, true, true];
  let calls = 0;
  assert.equal(await waitForDns('x.example.com', { every: 1, check: async () => results[calls++] }), true);
  assert.equal(calls, 5);
});

test('"not yet" keeps it waiting past the give-up time', async () => {
  const start = Date.now();
  const check = async () => Date.now() - start > 150;
  assert.equal(await waitForDns('x.example.com', { giveUpAfter: 50, every: 5, check }), true);
});

test('gives up when the lookup never gets an answer', async () => {
  assert.equal(await waitForDns('x.example.com', { giveUpAfter: 30, every: 5, check: fail }), false);
});

test('stops waiting when the tunnel is gone', async () => {
  let calls = 0;
  const check = async () => { calls++; return false; };
  assert.equal(await waitForDns('x.example.com', { every: 1, check, stopped: () => calls >= 3 }), false);
});
