const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError } = require('../lib/game');

const movie = (key) => ({ key, title: key, poster: null });

function setup(settings = {}) {
  const g = new Game();
  g.updateSettings({ moviesPerPerson: 2, ...settings });
  g.openLobby();
  const a = g.join('Ann');
  const b = g.join('Ben');
  const c = g.join('Cat');
  g.setMovies(a.id, [movie('a1'), movie('a2')]);
  g.setMovies(b.id, [movie('b1'), movie('b2')]);
  g.setMovies(c.id, [movie('c1'), movie('c2')]);
  g.startShowcase();
  g.startVoting();
  return { g, a, b, c };
}

test('owners sit out their own round unless self-voting is on', () => {
  const { g, a, b } = setup();
  assert.throws(() => g.castBallot(a.id, ['a1', 'a2'], []), GameError);
  g.castBallot(b.id, ['a2', 'a1'], []);

  const on = setup({ allowSelfVote: true });
  on.g.castBallot(on.a.id, ['a1', 'a2'], []);
  assert.equal(Object.keys(on.g.state.voting.ballots).length, 1);
});

test('a veto beats the vote count', () => {
  const { g, b, c } = setup();
  g.castBallot(b.id, ['a1', 'a2'], []);
  g.castBallot(c.id, ['a1', 'a2'], ['a1']);
  g.reveal();
  assert.equal(g.state.results[g.state.order[0]].winner, 'a2');
});

test('veto budget is per game, and re-voting refunds vetoes', () => {
  const { g, b, c } = setup({ vetoesPerPerson: 1 });
  g.castBallot(b.id, ['a1', 'a2'], ['a1']);
  assert.equal(g.state.players[b.id].vetoesLeft, 0);
  assert.throws(() => g.castBallot(b.id, ['a1', 'a2'], ['a1', 'a2']), /veto/);
  g.castBallot(b.id, ['a1', 'a2'], []); // changed mind
  assert.equal(g.state.players[b.id].vetoesLeft, 1);
  g.castBallot(b.id, ['a1', 'a2'], ['a2']);
  g.castBallot(c.id, ['a1', 'a2'], []);
  g.nextRound();
  // Round 2 (Ben's movies): Ben sits out, Ann + Cat vote; Ben has no vetoes left for later.
  assert.equal(g.currentOwner().id, b.id);
  assert.equal(g.state.players[b.id].vetoesLeft, 0);
});

test('when everything is vetoed, the least-vetoed movie survives', () => {
  const { g, b, c } = setup({ vetoesPerPerson: 2 });
  g.castBallot(b.id, ['a1', 'a2'], ['a1', 'a2']);
  g.castBallot(c.id, ['a2', 'a1'], ['a1']);
  g.reveal();
  const r = g.state.results[g.state.order[0]];
  assert.equal(r.winner, 'a2');
  assert.equal(r.vetoOverload, true);
});

test('anonymous vetoes hide who vetoed, and others\' veto counts', () => {
  const { g, b, c } = setup({ anonymousVetoes: true });
  g.castBallot(b.id, ['a1', 'a2'], ['a1']);
  g.castBallot(c.id, ['a1', 'a2'], []);
  g.reveal();
  const view = g.view({ playerId: c.id });
  const res = view.results[g.state.order[0]];
  assert.deepEqual(res.vetoed[0].by, []);
  assert.equal(res.vetoed[0].count, 1);
  assert.equal(view.players.find((p) => p.id === b.id).vetoesLeft, null);

  g.updateSettings({ anonymousVetoes: false });
  assert.deepEqual(g.view({}).results[g.state.order[0]].vetoed[0].by, [b.id]);
});

test('picks stay hidden from other players until the showcase', () => {
  const g = new Game();
  g.updateSettings({ moviesPerPerson: 1 });
  g.openLobby();
  const a = g.join('Ann');
  const b = g.join('Ben');
  g.setMovies(a.id, [movie('x')]);
  assert.equal(g.view({ playerId: b.id }).players[0].movies.length, 0);
  assert.equal(g.view({ playerId: a.id }).players[0].movies.length, 1);
  g.startShowcase();
  assert.equal(g.view({ playerId: b.id }).players[0].movies.length, 1);
});

test('full run to the finale: spin, watch everything', () => {
  const { g, b, c, a } = setup();
  for (let round = 0; round < 3; round++) {
    const owner = g.currentOwner();
    for (const p of [a, b, c]) if (p.id !== owner.id) g.castBallot(p.id, owner.movies.map((m) => m.key), []);
    g.nextRound();
  }
  assert.equal(g.state.phase, 'results');
  assert.equal(g.winners().length, 3);
  g.startFinale();
  g.generateOrders(3);
  assert.equal(new Set(g.state.finale.orders.map((o) => o.join())).size, 3);
  for (let i = 0; i < 3; i++) { g.spin(); g.markWatched(); }
  assert.equal(g.state.finale.remaining.length, 0);
  assert.throws(() => g.spin(), GameError);
});

test('duplicate names are rejected', () => {
  const g = new Game();
  g.openLobby();
  g.join('Ann');
  assert.throws(() => g.join('ann'), /taken/);
});

test('"reveal at the end" hides every result until the big reveal', () => {
  const { g, a, b, c } = setup({ revealMode: 'end' });
  for (let round = 0; round < 3; round++) {
    const owner = g.currentOwner();
    for (const p of [a, b, c]) if (p.id !== owner.id) g.castBallot(p.id, owner.movies.map((m) => m.key), []);
    g.nextRound();
    if (round < 2) assert.deepEqual(g.view({ host: true }).results, {});
  }
  assert.equal(g.state.phase, 'results');
  let v = g.view({ host: true });
  assert.equal(v.reveal.step, -1);
  assert.equal(v.winners.length, 0);
  g.revealStep(1);
  v = g.view({ playerId: b.id });
  assert.deepEqual(Object.keys(v.results), [a.id]);
  assert.equal(v.winners.length, 1);
  g.revealStep(1); g.revealStep(1); g.revealStep(1); g.revealStep(1);
  assert.equal(g.state.reveal.step, 3);
  assert.equal(g.view({}).winners.length, 3);
  g.startFinale();
  assert.equal(g.view({}).finale.remaining.length, 3);
});

test('"reveal each" goes straight to the lineup', () => {
  const { g, a, b, c } = setup();
  for (let round = 0; round < 3; round++) {
    const owner = g.currentOwner();
    for (const p of [a, b, c]) if (p.id !== owner.id) g.castBallot(p.id, owner.movies.map((m) => m.key), []);
    g.reveal();
    assert.ok(g.view({}).results[owner.id]);
    g.nextRound();
  }
  assert.equal(g.view({}).winners.length, 3);
});

test('older saves load with new defaults filled in', () => {
  const { g } = setup();
  const old = JSON.parse(JSON.stringify(g.state));
  delete old.reveal;
  delete old.settings.revealMode;
  const g2 = new Game(old);
  assert.equal(g2.state.settings.revealMode, 'each');
  assert.equal(g2.state.players[g.state.order[0]].name, 'Ann');
});
