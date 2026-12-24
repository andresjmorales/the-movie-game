// Game state + rules. Pure-ish: the server wires sockets to these methods and
// persists `state` to disk after each change.

const crypto = require('crypto');
const { runInstantRunoff } = require('./rcv');

const COLORS = ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#c77dff', '#ff9f45', '#2ec4b6', '#f15bb5', '#9bf6ff', '#e9c46a', '#a0c4ff', '#ffadad'];
const EMOJIS = ['🍿', '🎬', '🎞️', '🍫', '🥤', '🎟️', '📽️', '🌭', '🍕', '🦖', '🚀', '👻', '🧙', '🦸', '🐙', '🤠'];

const DEFAULT_SETTINGS = {
  moviesPerPerson: 3,
  vetoesPerPerson: 1,
  anonymousVetoes: true,
  allowSelfVote: false,
  finaleMode: 'wheel', // wheel | slots | cards | orders
  revealMode: 'each', // each: winner shown after every vote · end: all revealed at the end
  region: 'US',
  tmdbKey: '',
};

const PHASES = ['setup', 'lobby', 'submit', 'showcase', 'voting', 'results', 'finale'];

function newFinale() {
  return {
    remaining: [],
    watched: [],
    current: null,
    shown: false, // has the TV finished its animation? Phones don't see `current` until then.
    spinId: 0,
    orders: [],
    chosenOrder: null,
    movies: {}, // ownerId -> movie key, to notice when a winner changed
  };
}

const newToken = () => crypto.randomBytes(12).toString('hex');

const sameMovie = (a, b) => a.key === b.key || Boolean(a.imdbId && a.imdbId === b.imdbId);

function newState(settings = {}) {
  return {
    id: crypto.randomUUID(),
    phase: 'setup',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: {},
    order: [],
    showcase: { slide: 0 },
    // owners: whose movies each round is about, fixed when voting starts.
    // past: ballots from finished rounds, so a round can be reopened. Never sent to clients.
    voting: { round: 0, owners: [], ballots: {}, past: {}, revealed: false },
    results: {}, // ownerId -> { winner, vetoed: [{movieKey, by:[ids]}], rounds, voters }
    finale: newFinale(),
    reveal: { step: 0 }, // results phase with revealMode "end": -1 = intro, 0..n-1 = each person, n = lineup
    updatedAt: Date.now(),
  };
}

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

class Game {
  constructor(state) {
    this.load(state || newState());
  }

  // Accepts a saved game, filling in anything an older save didn't have.
  load(state) {
    const fresh = newState();
    this.state = {
      ...fresh,
      ...state,
      settings: { ...DEFAULT_SETTINGS, ...state.settings },
      showcase: { ...fresh.showcase, ...state.showcase },
      voting: { ...fresh.voting, ...state.voting },
      finale: { ...fresh.finale, ...state.finale },
      reveal: { step: Number.MAX_SAFE_INTEGER, ...state.reveal },
      results: state.results || {},
    };
    for (const p of Object.values(this.s.players)) p.token ||= newToken();
    if (!state.voting?.owners) this.s.voting.owners = this.contestants().map((p) => p.id);
    // Tidies a lineup saved before shared wins were merged into one entry.
    if (this.s.phase === 'finale' && this.winners().length) {
      this.startFinale();
      this.s.updatedAt = state.updatedAt || this.s.updatedAt;
    }
  }

  get s() { return this.state; }

  touch() { this.s.updatedAt = Date.now(); }

  playerList() {
    return this.s.order.map((id) => this.s.players[id]).filter(Boolean);
  }

  // ----- host actions -----

  moviesLocked() {
    return !['setup', 'lobby'].includes(this.s.phase) || this.playerList().some((p) => p.submitted);
  }

  updateSettings(patch) {
    const st = this.s.settings;
    const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v))));
    if ('moviesPerPerson' in patch) {
      if (this.moviesLocked()) fail('Movies per person is locked once someone has locked in their picks.');
      st.moviesPerPerson = num(patch.moviesPerPerson, 1, 5);
    }
    if ('vetoesPerPerson' in patch) {
      const v = num(patch.vetoesPerPerson, 0, 5);
      const delta = v - st.vetoesPerPerson;
      st.vetoesPerPerson = v;
      for (const p of Object.values(this.s.players)) p.vetoesLeft = Math.max(0, p.vetoesLeft + delta);
    }
    for (const k of ['anonymousVetoes', 'allowSelfVote']) if (k in patch) st[k] = Boolean(patch[k]);
    if ('finaleMode' in patch && ['wheel', 'slots', 'cards', 'orders'].includes(patch.finaleMode)) st.finaleMode = patch.finaleMode;
    if ('revealMode' in patch && ['each', 'end'].includes(patch.revealMode)) st.revealMode = patch.revealMode;
    if ('region' in patch) st.region = String(patch.region).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'US';
    if ('tmdbKey' in patch) st.tmdbKey = String(patch.tmdbKey).trim().slice(0, 400);
    this.touch();
  }

  openLobby() {
    this.s.phase = 'lobby';
    this.touch();
  }

  startSubmissions() {
    if (this.playerList().length < 1) fail('Need at least one player.');
    this.s.phase = 'submit';
    this.touch();
  }

  startShowcase() {
    const players = this.playerList().filter((p) => p.submitted);
    if (!players.length) fail('Nobody has submitted movies yet.');
    // Players who never submitted sit out (they can still vote).
    this.s.phase = 'showcase';
    this.s.showcase.slide = 0;
    this.touch();
  }

  showcaseSlides() {
    const slides = [];
    for (const p of this.playerList()) {
      if (!p.submitted) continue;
      slides.push({ type: 'intro', playerId: p.id });
      p.movies.forEach((m, i) => slides.push({ type: 'movie', playerId: p.id, index: i }));
    }
    slides.push({ type: 'end' });
    return slides;
  }

  navShowcase(dir, byPlayerId = null) {
    if (this.s.phase !== 'showcase') return;
    const slides = this.showcaseSlides();
    if (byPlayerId) {
      // A presenter can only advance through their own slides.
      const cur = slides[this.s.showcase.slide];
      if (!cur || cur.playerId !== byPlayerId) fail('Not your turn to present.');
    }
    this.s.showcase.slide = Math.max(0, Math.min(slides.length - 1, this.s.showcase.slide + (dir > 0 ? 1 : -1)));
    this.touch();
  }

  gotoSlide(i) {
    const n = this.showcaseSlides().length;
    this.s.showcase.slide = Math.max(0, Math.min(n - 1, Number(i) || 0));
    this.touch();
  }

  contestants() {
    return this.playerList().filter((p) => p.submitted && p.movies.length);
  }

  // The people whose movies are being voted on, in round order.
  votingOwners() {
    return this.s.voting.owners.map((id) => this.s.players[id]).filter(Boolean);
  }

  startVoting() {
    if (!this.contestants().length) fail('No movies to vote on.');
    this.s.phase = 'voting';
    this.s.voting = { ...newState().voting, owners: this.contestants().map((p) => p.id) };
    this.s.results = {};
    this.s.finale = newFinale();
    for (const p of Object.values(this.s.players)) p.vetoesLeft = this.s.settings.vetoesPerPerson;
    this.touch();
  }

  currentOwner() {
    return this.votingOwners()[this.s.voting.round] || null;
  }

  eligibleVoters(owner = this.currentOwner()) {
    if (!owner) return [];
    return this.playerList().filter((p) => this.s.settings.allowSelfVote || p.id !== owner.id);
  }

  reveal(rng = Math.random) {
    if (this.s.phase !== 'voting' || this.s.voting.revealed) return;
    const owner = this.currentOwner();
    if (!owner) return;
    const candidates = owner.movies.map((m) => m.key);
    const ballots = Object.entries(this.s.voting.ballots);

    const vetoBy = Object.fromEntries(candidates.map((k) => [k, []]));
    for (const [voterId, b] of ballots) for (const k of b.vetoes) if (vetoBy[k]) vetoBy[k].push(voterId);

    let alive = candidates.filter((k) => vetoBy[k].length === 0);
    let vetoOverload = false;
    if (!alive.length) {
      // Everything got vetoed: the least-vetoed movie(s) survive.
      vetoOverload = true;
      const min = Math.min(...candidates.map((k) => vetoBy[k].length));
      alive = candidates.filter((k) => vetoBy[k].length === min);
    }

    const rankings = ballots.map(([, b]) => b.ranking);
    const rcv = runInstantRunoff(alive, rankings, rng);
    this.s.results[owner.id] = {
      winner: rcv.winner,
      rounds: rcv.rounds,
      borda: rcv.borda,
      vetoed: candidates.filter((k) => vetoBy[k].length).map((k) => ({ movieKey: k, by: vetoBy[k], overruled: alive.includes(k) })),
      vetoOverload,
      voterCount: ballots.length,
    };
    this.s.voting.revealed = true;
    this.touch();
  }

  nextRound() {
    if (this.s.phase !== 'voting') return;
    if (!this.s.voting.revealed) this.reveal();
    if (this.s.voting.round + 1 >= this.votingOwners().length) this.finishVoting();
    else this.enterRound(this.s.voting.round + 1);
    this.touch();
  }

  // Moves to another round, putting this one's ballots aside.
  enterRound(round) {
    const v = this.s.voting;
    const owner = this.currentOwner();
    if (owner) v.past[owner.id] = v.ballots;
    v.round = round;
    v.ballots = v.past[this.currentOwner().id] || {};
    v.revealed = false;
  }

  finishVoting() {
    this.s.phase = 'results';
    // "Reveal at the end" starts on an intro card; otherwise go straight to the lineup.
    this.s.reveal = { step: this.s.settings.revealMode === 'end' ? -1 : this.votingOwners().length };
  }

  // Undo for "revealed too early": reopens the round that was just decided.
  // Votes already in are kept; people can change them, and latecomers can vote.
  reopenRound() {
    const v = this.s.voting;
    if (!['voting', 'results'].includes(this.s.phase) || !this.currentOwner()) fail('There is no vote to reopen.');
    if (this.s.phase === 'voting' && !v.revealed) {
      if (v.round === 0) fail('This is the first round.');
      this.enterRound(v.round - 1);
    }
    this.s.phase = 'voting';
    v.revealed = false;
    delete this.s.results[this.currentOwner().id];
    this.touch();
  }

  revealStep(dir) {
    if (this.s.phase !== 'results') return;
    const n = this.votingOwners().length;
    this.s.reveal.step = Math.max(-1, Math.min(n, this.s.reveal.step + (dir > 0 ? 1 : -1)));
    this.touch();
  }

  // Whose voting results the shared screen (and phones) may show right now.
  visibleResults() {
    const s = this.s;
    if (s.settings.revealMode !== 'end' || s.phase === 'finale') return new Set(Object.keys(s.results));
    if (s.phase !== 'results') return new Set();
    return new Set(s.voting.owners.slice(0, s.reveal.step + 1));
  }

  // One entry per winning movie. If the same movie won for two people, they share it.
  winners(visible = null) {
    const out = [];
    for (const p of this.votingOwners()) {
      if (visible && !visible.has(p.id)) continue;
      const movie = p.movies.find((m) => m.key === this.s.results[p.id]?.winner);
      if (!movie) continue;
      const shared = out.find((w) => sameMovie(w.movie, movie));
      if (shared) shared.owners.push(p.id);
      else out.push({ ownerId: p.id, owners: [p.id], movie });
    }
    return out;
  }

  // Coming back here from another screen keeps what's been watched.
  startFinale() {
    const winners = this.winners();
    if (!winners.length) fail('No winning movies yet.');
    const f = this.s.finale;
    const movies = Object.fromEntries(winners.map((w) => [w.ownerId, w.movie.key]));
    const kept = (id) => movies[id] && (!f.movies[id] || f.movies[id] === movies[id]);
    const known = new Set([...f.watched, ...f.remaining].filter(kept));
    f.watched = f.watched.filter(kept);
    f.remaining = Object.keys(movies).filter((id) => !f.watched.includes(id));
    if (!f.remaining.includes(f.current) || !known.has(f.current)) f.current = null;
    if (f.orders.length && !(f.orders[0].every(kept) && f.remaining.every((id) => known.has(id)))) {
      f.orders = [];
      f.chosenOrder = null;
    }
    f.movies = movies;
    this.s.phase = 'finale';
    this.touch();
  }

  // Server decides the result; clients just animate towards it.
  spin(rng = Math.random) {
    const f = this.s.finale;
    if (this.s.phase !== 'finale') fail('Not in the finale.');
    if (f.current) fail('Finish (or skip) the current movie first.');
    if (!f.remaining.length) fail('Everything has been watched!');
    f.current = f.remaining[Math.floor(rng() * f.remaining.length)];
    f.shown = false;
    f.spinId += 1;
    this.touch();
  }

  // The TV finished its animation, so phones may show the result too.
  spinShown(spinId) {
    const f = this.s.finale;
    if (f.current && f.spinId === spinId) f.shown = true;
    this.touch();
  }

  markWatched() {
    const f = this.s.finale;
    if (!f.current) return;
    f.watched.push(f.current);
    f.remaining = f.remaining.filter((id) => id !== f.current);
    f.current = null;
    this.touch();
  }

  unwatch(ownerId) {
    const f = this.s.finale;
    if (!f.watched.includes(ownerId)) return;
    f.watched = f.watched.filter((id) => id !== ownerId);
    f.remaining.push(ownerId);
    this.touch();
  }

  putBack() {
    this.s.finale.current = null;
    this.touch();
  }

  generateOrders(count = 3, rng = Math.random) {
    const f = this.s.finale;
    const seen = new Set();
    f.orders = [];
    let possible = 1;
    for (let i = 2; i <= f.remaining.length; i++) possible *= i;
    count = Math.min(count, possible);
    for (let tries = 0; f.orders.length < count && tries < 200; tries++) {
      const o = shuffle(f.remaining, rng);
      const sig = o.join(',');
      if (seen.has(sig)) continue;
      seen.add(sig);
      f.orders.push(o);
    }
    f.chosenOrder = null;
    this.touch();
  }

  chooseOrder(i) {
    const f = this.s.finale;
    if (!f.orders[i]) fail('No such order.');
    f.chosenOrder = f.orders[i];
    this.touch();
  }

  // Watch the next one from a chosen order.
  playNextInOrder() {
    const f = this.s.finale;
    if (!f.chosenOrder || f.current) return;
    const next = f.chosenOrder.find((id) => f.remaining.includes(id));
    if (!next) fail('That whole order has been watched!');
    f.current = next;
    f.shown = false;
    f.spinId += 1;
    this.touch();
  }

  setPhase(phase) {
    if (!PHASES.includes(phase)) fail('Unknown phase.');
    if (phase === 'voting' && !this.currentOwner()) return this.startVoting();
    this.s.phase = phase;
    if (phase === 'results') this.s.reveal = { step: this.votingOwners().length }; // straight to the lineup
    this.touch();
  }

  // Runs a change to the player list while keeping the showcase on the same slide
  // (or, if that slide is gone, on whatever took its place).
  keepSlide(change) {
    const sc = this.s.showcase;
    const id = (x) => `${x.type}:${x.playerId}:${x.index}`;
    const before = this.showcaseSlides();
    change();
    const after = this.showcaseSlides().map(id);
    const at = before.slice(sc.slide).map((x) => after.indexOf(id(x))).find((i) => i >= 0);
    sc.slide = at ?? after.length - 1;
  }

  removePlayer(id) {
    if (!this.s.players[id]) return;
    const v = this.s.voting;
    const f = this.s.finale;

    // Someone else may have won with the same movie: it stays in the lineup as theirs.
    const heir = this.winners().find((w) => w.ownerId === id)?.owners[1];
    const swap = (list) => (heir ? list.map((x) => (x === id ? heir : x)) : list.filter((x) => x !== id));
    f.remaining = swap(f.remaining);
    f.watched = swap(f.watched);
    f.orders = f.orders.map(swap).filter((o) => o.length);
    f.chosenOrder = f.chosenOrder && swap(f.chosenOrder);
    if (f.current === id) f.current = heir || null;
    if (heir && f.movies[id]) f.movies[heir] = this.s.results[heir].winner;
    delete f.movies[id];

    const round = v.owners.indexOf(id);
    const wasVoting = this.s.phase === 'voting';
    if (round >= 0) {
      const isCurrent = round === v.round;
      if (isCurrent && wasVoting) {
        // Their round is off, so vetoes spent on it are given back.
        for (const [voterId, b] of Object.entries(v.ballots)) {
          if (this.s.players[voterId]) this.s.players[voterId].vetoesLeft += b.vetoes.length;
        }
      }
      v.owners.splice(round, 1);
      if (round < v.round) v.round -= 1;
      if (isCurrent) {
        const wasLast = round >= v.owners.length; // no round after this one, so voting is over
        v.round = Math.max(0, Math.min(round, v.owners.length - 1));
        v.ballots = v.past[v.owners[v.round]] || {};
        v.revealed = !wasVoting || wasLast;
        if (wasVoting && wasLast) {
          if (v.owners.length) this.finishVoting();
          else this.s.phase = 'lobby';
        }
      }
      if (this.s.phase === 'results' && !wasVoting && round <= this.s.reveal.step) this.s.reveal.step -= 1;
    }
    delete v.ballots[id];
    delete v.past[id];
    for (const ballots of Object.values(v.past)) delete ballots[id];
    delete this.s.results[id];

    this.keepSlide(() => {
      delete this.s.players[id];
      this.s.order = this.s.order.filter((x) => x !== id);
    });
    this.touch();
  }

  movePlayer(id, dir) {
    const i = this.s.order.indexOf(id);
    const j = i + (dir > 0 ? 1 : -1);
    if (i < 0 || j < 0 || j >= this.s.order.length) return;
    this.keepSlide(() => {
      [this.s.order[i], this.s.order[j]] = [this.s.order[j], this.s.order[i]];
    });
    if (this.s.phase === 'voting') {
      // Only rounds that haven't started yet can change places.
      const v = this.s.voting;
      const upcoming = v.owners.splice(v.round + 1);
      v.owners.push(...upcoming.sort((a, b) => this.s.order.indexOf(a) - this.s.order.indexOf(b)));
    }
    this.touch();
  }

  // A fresh game. With keepPlayers, everyone stays in and just picks new movies.
  newGame({ keepPlayers = false } = {}) {
    const { settings, players, order } = this.s;
    this.load(newState(settings));
    this.s.phase = 'lobby';
    if (keepPlayers) {
      this.s.order = [...order];
      for (const id of order) {
        this.s.players[id] = { ...players[id], movies: [], submitted: false, vetoesLeft: settings.vetoesPerPerson };
      }
    }
    this.touch();
  }

  // ----- player actions -----

  join(name) {
    name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) fail('Please enter a name.');
    if (this.s.phase === 'setup') fail('The host is still setting up. Hang tight!');
    const taken = Object.values(this.s.players).find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (taken) fail('That name is taken. Already joined on another phone? Try a different name.');
    const n = this.s.order.length;
    const id = crypto.randomBytes(8).toString('hex');
    this.s.players[id] = {
      id,
      token: newToken(), // proves a phone is this player; ids are visible to everyone
      name,
      color: COLORS[n % COLORS.length],
      emoji: EMOJIS[Math.floor(Math.random() * EMOJIS.length)],
      movies: [],
      submitted: false,
      vetoesLeft: this.s.settings.vetoesPerPerson,
      joinedAt: Date.now(),
    };
    this.s.order.push(id);
    this.touch();
    return this.s.players[id];
  }

  playerByToken(token) {
    return Object.values(this.s.players).find((p) => p.token === token) || null;
  }

  setMovies(playerId, movies) {
    const p = this.s.players[playerId] || fail('Unknown player.');
    if (!['lobby', 'submit'].includes(this.s.phase)) fail('Submissions are closed.');
    const n = this.s.settings.moviesPerPerson;
    if (movies.length !== n) fail(`Pick exactly ${n} movie${n > 1 ? 's' : ''}.`);
    const keys = new Set(movies.map((m) => m.key));
    if (keys.size !== movies.length) fail('You picked the same movie twice.');
    p.movies = movies;
    p.submitted = true;
    this.touch();
  }

  unsubmit(playerId) {
    const p = this.s.players[playerId] || fail('Unknown player.');
    if (!['lobby', 'submit'].includes(this.s.phase)) fail('Submissions are closed.');
    p.submitted = false;
    this.touch();
  }

  castBallot(playerId, ranking, vetoes) {
    const voter = this.s.players[playerId] || fail('Unknown player.');
    if (this.s.phase !== 'voting' || this.s.voting.revealed) fail('Voting is closed for this round.');
    const owner = this.currentOwner();
    if (!this.eligibleVoters(owner).some((p) => p.id === playerId)) fail("You can't vote on your own movies this game.");

    const keys = owner.movies.map((m) => m.key);
    ranking = (Array.isArray(ranking) ? ranking : []).filter((k) => keys.includes(k));
    if (new Set(ranking).size !== keys.length) fail('Please rank every movie.');
    vetoes = [...new Set((Array.isArray(vetoes) ? vetoes : []).filter((k) => keys.includes(k)))];

    // Re-voting refunds the vetoes from the previous ballot this round.
    const prev = this.s.voting.ballots[playerId];
    const available = voter.vetoesLeft + (prev ? prev.vetoes.length : 0);
    if (vetoes.length > available) fail(`You only have ${available} veto${available === 1 ? '' : 'es'} left.`);
    voter.vetoesLeft = available - vetoes.length;
    this.s.voting.ballots[playerId] = { ranking, vetoes, at: Date.now() };
    this.touch();
  }

  // ----- views -----

  // What a given viewer is allowed to see. viewer = { host: true } or { playerId }.
  view(viewer = {}) {
    const s = this.s;
    const anon = s.settings.anonymousVetoes;
    const players = this.playerList().map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      emoji: p.emoji,
      submitted: p.submitted,
      movieCount: p.movies.length,
      // Hide picks until the showcase so nobody copies.
      movies: ['setup', 'lobby', 'submit'].includes(s.phase) && viewer.playerId !== p.id ? [] : p.movies,
      // Remaining vetoes leak who vetoed, so only show your own when anonymous
      // (the host menu is on the TV, so that includes the host).
      vetoesLeft: anon && viewer.playerId !== p.id ? null : p.vetoesLeft,
    }));

    const owner = s.phase === 'voting' ? this.currentOwner() : null;
    const voting = s.phase === 'voting' ? {
      round: s.voting.round,
      totalRounds: this.votingOwners().length,
      owners: [...s.voting.owners],
      ownerId: owner?.id,
      revealed: s.voting.revealed,
      eligible: this.eligibleVoters(owner).map((p) => p.id),
      voted: Object.keys(s.voting.ballots),
      myBallot: viewer.playerId ? s.voting.ballots[viewer.playerId] || null : null,
    } : null;

    const visible = this.visibleResults();
    const results = {};
    for (const [ownerId, r] of Object.entries(s.results)) {
      if (!visible.has(ownerId)) continue;
      results[ownerId] = {
        ...r,
        vetoed: r.vetoed.map((v) => ({ ...v, by: anon ? [] : v.by, count: v.by.length })),
      };
    }

    return {
      id: s.id,
      phase: s.phase,
      settings: { ...s.settings, tmdbKey: viewer.host ? s.settings.tmdbKey : undefined },
      moviesLocked: this.moviesLocked(),
      players,
      showcase: s.phase === 'showcase' ? { slide: s.showcase.slide, slides: this.showcaseSlides() } : null,
      voting,
      results,
      winners: ['results', 'finale'].includes(s.phase) ? this.winners(visible) : [],
      reveal: s.phase === 'results' ? { step: s.reveal.step, owners: [...s.voting.owners] } : null,
      finale: s.phase === 'finale' ? {
        ...s.finale,
        current: viewer.host || s.finale.shown ? s.finale.current : null,
        spinning: Boolean(s.finale.current && !s.finale.shown),
      } : null,
    };
  }
}

module.exports = { Game, GameError, newState, DEFAULT_SETTINGS, shuffle };
