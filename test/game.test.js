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

// Everyone who can vote ranks the current movies in the order they were pitched.
function voteAll(g, vetoes = {}) {
  const owner = g.currentOwner();
  for (const p of g.eligibleVoters()) g.castBallot(p.id, owner.movies.map((m) => m.key), vetoes[p.id] || []);
}
function finishVoting(g) {
  while (g.state.phase === 'voting') { voteAll(g); g.nextRound(); }
}

test('removing someone whose round is done does not skip anyone', () => {
  const { g, a, b, c } = setup();
  voteAll(g); g.nextRound();
  assert.equal(g.currentOwner().id, b.id);
  g.castBallot(c.id, ['b2', 'b1'], []);
  g.removePlayer(a.id);
  assert.equal(g.currentOwner().id, b.id);
  assert.deepEqual(Object.keys(g.state.voting.ballots), [c.id]);
});

test('removing the person being voted on moves on and refunds vetoes', () => {
  const { g, a, b, c } = setup();
  g.castBallot(b.id, ['a1', 'a2'], ['a1']);
  g.removePlayer(a.id);
  assert.equal(g.currentOwner().id, b.id);
  assert.deepEqual(g.state.voting.ballots, {});
  assert.equal(g.state.players[b.id].vetoesLeft, 1);
  g.removePlayer(b.id);
  assert.equal(g.currentOwner().id, c.id);
});

test('removing the last person in the last round ends the voting', () => {
  const { g, c } = setup();
  voteAll(g); g.nextRound(); voteAll(g); g.nextRound();
  g.removePlayer(c.id);
  assert.equal(g.state.phase, 'results');
  assert.equal(g.view({ host: true }).winners.length, 2);
  g.reopenRound(); // Ben's round, with the votes that were in
  assert.equal(Object.keys(g.state.voting.ballots).length, 1);
});

test('removing everyone during voting goes back to the lobby', () => {
  const { g, a, b, c } = setup();
  for (const p of [a, b, c]) g.removePlayer(p.id);
  assert.equal(g.state.phase, 'lobby');
});

test('reordering mid-vote only moves rounds that have not started', () => {
  const { g, a, b, c } = setup();
  g.castBallot(b.id, ['a2', 'a1'], []);
  g.movePlayer(a.id, 1);
  assert.equal(g.currentOwner().id, a.id);
  g.movePlayer(c.id, -1); g.movePlayer(c.id, -1);
  assert.deepEqual(g.state.voting.owners, [a.id, c.id, b.id]);
  g.reveal();
  assert.equal(g.state.results[a.id].winner, 'a2');
});

test('the showcase stays on a real slide when players change', () => {
  const { g, a, b, c } = setup();
  g.startShowcase();
  g.gotoSlide(4); // Ben's first movie
  g.removePlayer(a.id);
  let v = g.view({}).showcase;
  assert.deepEqual(v.slides[v.slide], { type: 'movie', playerId: b.id, index: 0 });
  g.movePlayer(c.id, -1);
  v = g.view({}).showcase;
  assert.deepEqual(v.slides[v.slide], { type: 'movie', playerId: b.id, index: 0 });
  g.gotoSlide(99);
  g.removePlayer(c.id);
  v = g.view({}).showcase;
  assert.equal(v.slides[v.slide].type, 'end');
});

test('removing someone during the big reveal does not spoil the next winner', () => {
  const { g, a, b } = setup({ revealMode: 'end' });
  finishVoting(g);
  g.revealStep(1);
  g.removePlayer(a.id);
  assert.deepEqual(g.view({}).winners, []);
  g.revealStep(1);
  assert.deepEqual(g.view({}).winners.map((w) => w.ownerId), [b.id]);
});

test('a removed player cannot come up in the finale', () => {
  const { g, a, b, c } = setup();
  finishVoting(g);
  g.startFinale();
  g.generateOrders(3);
  g.chooseOrder(0);
  g.spin(() => 0);
  assert.equal(g.state.finale.current, a.id);
  g.removePlayer(a.id);
  const f = g.state.finale;
  assert.equal(f.current, null);
  assert.deepEqual(f.remaining, [b.id, c.id]);
  assert.ok(!f.chosenOrder.includes(a.id));
  g.spin(() => 0);
  assert.equal(f.current, b.id);
});

test('watched movies survive a trip back to the lineup, and can be un-watched', () => {
  const { g, a } = setup();
  finishVoting(g);
  g.startFinale();
  g.spin(() => 0); g.markWatched();
  g.setPhase('results'); g.startFinale();
  assert.deepEqual(g.state.finale.watched, [a.id]);
  assert.equal(g.state.finale.remaining.length, 2);
  g.unwatch(a.id);
  assert.equal(g.state.finale.remaining.length, 3);
  g.startVoting();
  assert.deepEqual(g.state.finale.watched, []);
});

test('phones only see the spin result once the TV has shown it', () => {
  const { g, a } = setup();
  finishVoting(g);
  g.startFinale();
  g.spin(() => 0);
  assert.equal(g.view({ host: true }).finale.current, a.id);
  let f = g.view({ playerId: a.id }).finale;
  assert.equal(f.current, null);
  assert.equal(f.spinning, true);
  g.spinShown(g.state.finale.spinId - 1); // a stale message changes nothing
  assert.equal(g.view({}).finale.current, null);
  g.spinShown(g.state.finale.spinId);
  f = g.view({ playerId: a.id }).finale;
  assert.equal(f.current, a.id);
  assert.equal(f.spinning, false);
});

test('reopening a round keeps the votes and hides the winner again', () => {
  const { g, a, b, c } = setup();
  g.castBallot(b.id, ['a1', 'a2'], ['a1']);
  g.reveal();
  g.reopenRound();
  assert.deepEqual(g.view({}).results, {});
  g.castBallot(c.id, ['a1', 'a2'], []);
  g.castBallot(b.id, ['a1', 'a2'], []); // takes the veto back
  assert.equal(g.state.players[b.id].vetoesLeft, 1);
  g.reveal();
  assert.equal(g.state.results[a.id].winner, 'a1');

  // One round later, and with a vote already in for the next round.
  g.nextRound();
  g.castBallot(c.id, ['b2', 'b1'], []);
  g.reopenRound();
  assert.equal(g.currentOwner().id, a.id);
  assert.equal(Object.keys(g.state.voting.ballots).length, 2);
  g.nextRound();
  assert.deepEqual(Object.keys(g.state.voting.ballots), [c.id]);
  assert.throws(() => { g.reopenRound(); g.reopenRound(); }, /first round/);
});

test('the last round can be reopened from the lineup', () => {
  const { g, c } = setup();
  finishVoting(g);
  g.reopenRound();
  assert.equal(g.state.phase, 'voting');
  assert.equal(g.currentOwner().id, c.id);
  g.nextRound();
  assert.equal(g.winners().length, 3);
});

function sharedWin() {
  const g = new Game();
  g.updateSettings({ moviesPerPerson: 1 });
  g.openLobby();
  const [a, b, c] = ['Ann', 'Ben', 'Cat'].map((n) => g.join(n));
  g.setMovies(a.id, [{ key: 'tmdb:808', imdbId: 'tt0126029', title: 'Shrek' }]);
  g.setMovies(b.id, [movie('b1')]);
  g.setMovies(c.id, [{ key: 'imdb:tt0126029', imdbId: 'tt0126029', title: 'Shrek' }]);
  g.startShowcase(); g.startVoting(); finishVoting(g); g.startFinale();
  return { g, a, b, c };
}

test('the same movie winning twice is in the lineup once', () => {
  const { g, a, b, c } = sharedWin();
  assert.deepEqual(g.view({}).winners.map((w) => w.owners), [[a.id, c.id], [b.id]]);
  assert.deepEqual(g.state.finale.remaining, [a.id, b.id]);
  g.spin(() => 0); g.markWatched();
  g.removePlayer(a.id); // still Cat's pick, and still watched
  assert.deepEqual(g.state.finale.watched, [c.id]);
  g.setPhase('results'); g.startFinale();
  assert.deepEqual(g.state.finale.watched, [c.id]);
  assert.deepEqual(g.state.finale.remaining, [b.id]);
});

test('playing again keeps the people but not the picks', () => {
  const { g, a } = setup();
  finishVoting(g);
  const { id } = g.state;
  const { token } = g.state.players[a.id];
  g.newGame({ keepPlayers: true });
  assert.notEqual(g.state.id, id);
  assert.equal(g.state.phase, 'lobby');
  assert.deepEqual(g.playerList().map((p) => [p.name, p.submitted, p.movies.length, p.vetoesLeft]), [['Ann', false, 0, 1], ['Ben', false, 0, 1], ['Cat', false, 0, 1]]);
  assert.equal(g.playerByToken(token).id, a.id);
  g.newGame();
  assert.equal(g.playerList().length, 0);
});

test('movies per person locks once someone has locked in picks', () => {
  const g = new Game();
  g.openLobby();
  const a = g.join('Ann');
  g.updateSettings({ moviesPerPerson: 1 });
  g.setMovies(a.id, [movie('x')]);
  assert.throws(() => g.updateSettings({ moviesPerPerson: 2 }), /locked/);
  g.setPhase('setup');
  assert.throws(() => g.updateSettings({ moviesPerPerson: 2 }), /locked/);
});

test('views never include player tokens or old ballots, and the TV does not show veto counts', () => {
  const { g, a, b } = setup({ anonymousVetoes: true });
  g.castBallot(b.id, ['a1', 'a2'], ['a1']);
  g.nextRound();
  for (const viewer of [{}, { host: true }, { playerId: a.id }]) {
    const text = JSON.stringify(g.view(viewer));
    for (const p of g.playerList()) assert.ok(!text.includes(p.token));
    assert.ok(!text.includes('"past"'));
  }
  assert.deepEqual(g.view({ host: true }).players.map((p) => p.vetoesLeft), [null, null, null]);
});

test('older saves mid-vote and mid-finale still load', () => {
  const { g, b } = setup();
  voteAll(g); g.nextRound();
  const old = JSON.parse(JSON.stringify(g.state));
  delete old.voting.owners; delete old.voting.past;
  for (const p of Object.values(old.players)) delete p.token;
  const g2 = new Game(old);
  assert.equal(g2.currentOwner().id, b.id);
  assert.ok(g2.playerList().every((p) => p.token));

  const fin = sharedWin();
  const oldFinale = JSON.parse(JSON.stringify(fin.g.state));
  delete oldFinale.finale.movies;
  oldFinale.finale.remaining = [fin.a.id, fin.b.id, fin.c.id]; // before shared wins were merged
  assert.deepEqual(new Game(oldFinale).state.finale.remaining, [fin.a.id, fin.b.id]);
});
