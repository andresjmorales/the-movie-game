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

function newState(settings = {}) {
  return {
    id: crypto.randomUUID(),
    phase: 'setup',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: {},
    order: [],
    showcase: { slide: 0 },
    voting: { round: 0, ballots: {}, revealed: false },
    results: {}, // ownerId -> { winner, vetoed: [{movieKey, by:[ids]}], rounds, voters }
    finale: { remaining: [], watched: [], current: null, spinId: 0, orders: [], chosenOrder: null },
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
  }

  get s() { return this.state; }

  touch() { this.s.updatedAt = Date.now(); }

  playerList() {
    return this.s.order.map((id) => this.s.players[id]).filter(Boolean);
  }

  // ----- host actions -----

  updateSettings(patch) {
    const st = this.s.settings;
    const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v))));
    if ('moviesPerPerson' in patch) {
      if (!['setup', 'lobby'].includes(this.s.phase)) fail('Movies per person is locked once submissions start.');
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

  startVoting() {
    if (!this.contestants().length) fail('No movies to vote on.');
    this.s.phase = 'voting';
    this.s.voting = { round: 0, ballots: {}, revealed: false };
    this.s.results = {};
    for (const p of Object.values(this.s.players)) p.vetoesLeft = this.s.settings.vetoesPerPerson;
    this.touch();
  }

  currentOwner() {
    return this.contestants()[this.s.voting.round] || null;
  }

  eligibleVoters(owner = this.currentOwner()) {
    if (!owner) return [];
    return this.playerList().filter((p) => this.s.settings.allowSelfVote || p.id !== owner.id);
  }

  reveal(rng = Math.random) {
    if (this.s.phase !== 'voting' || this.s.voting.revealed) return;
    const owner = this.currentOwner();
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
    if (this.s.voting.round + 1 >= this.contestants().length) {
      this.s.phase = 'results';
      // "Reveal at the end" starts on an intro card; otherwise go straight to the lineup.
      this.s.reveal = { step: this.s.settings.revealMode === 'end' ? -1 : this.contestants().length };
    } else {
      this.s.voting = { round: this.s.voting.round + 1, ballots: {}, revealed: false };
    }
    this.touch();
  }

  revealStep(dir) {
    if (this.s.phase !== 'results') return;
    const n = this.contestants().length;
    this.s.reveal.step = Math.max(-1, Math.min(n, this.s.reveal.step + (dir > 0 ? 1 : -1)));
    this.touch();
  }

  // Whose voting results the shared screen (and phones) may show right now.
  visibleResults() {
    const s = this.s;
    if (s.settings.revealMode !== 'end' || s.phase === 'finale') return new Set(Object.keys(s.results));
    if (s.phase !== 'results') return new Set();
    return new Set(this.contestants().slice(0, s.reveal.step + 1).map((p) => p.id));
  }

  winners() {
    return this.contestants()
      .map((p) => {
        const r = this.s.results[p.id];
        const movie = r && p.movies.find((m) => m.key === r.winner);
        return movie ? { ownerId: p.id, movie } : null;
      })
      .filter(Boolean);
  }

  startFinale() {
    const winners = this.winners();
    if (!winners.length) fail('No winning movies yet.');
    this.s.phase = 'finale';
    this.s.finale = {
      remaining: winners.map((w) => w.ownerId),
      watched: [],
      current: null,
      spinId: 0,
      orders: [],
      chosenOrder: null,
    };
    this.touch();
  }

  // Server decides the result; clients just animate towards it.
  spin(rng = Math.random) {
    const f = this.s.finale;
    if (this.s.phase !== 'finale') fail('Not in the finale.');
    if (f.current) fail('Finish (or skip) the current movie first.');
    if (!f.remaining.length) fail('Everything has been watched!');
    f.current = f.remaining[Math.floor(rng() * f.remaining.length)];
    f.spinId += 1;
    f.spinAt = Date.now();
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
    f.spinId += 1;
    f.spinAt = Date.now();
    this.touch();
  }

  setPhase(phase) {
    if (!PHASES.includes(phase)) fail('Unknown phase.');
    this.s.phase = phase;
    if (phase === 'results') this.s.reveal = { step: this.contestants().length }; // straight to the lineup
    this.touch();
  }

  removePlayer(id) {
    delete this.s.players[id];
    this.s.order = this.s.order.filter((x) => x !== id);
    delete this.s.voting.ballots[id];
    this.touch();
  }

  movePlayer(id, dir) {
    const i = this.s.order.indexOf(id);
    const j = i + (dir > 0 ? 1 : -1);
    if (i < 0 || j < 0 || j >= this.s.order.length) return;
    [this.s.order[i], this.s.order[j]] = [this.s.order[j], this.s.order[i]];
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
      // Remaining vetoes leak who vetoed, so only show your own when anonymous.
      vetoesLeft: anon && !viewer.host && viewer.playerId !== p.id ? null : p.vetoesLeft,
    }));

    const owner = s.phase === 'voting' ? this.currentOwner() : null;
    const voting = s.phase === 'voting' ? {
      round: s.voting.round,
      totalRounds: this.contestants().length,
      owners: this.contestants().map((p) => p.id),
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
      settings: { ...s.settings, tmdbKey: viewer.host ? s.settings.tmdbKey : undefined, hasTmdb: Boolean(s.settings.tmdbKey || process.env.TMDB_API_KEY) },
      players,
      showcase: s.phase === 'showcase' ? { slide: s.showcase.slide, slides: this.showcaseSlides() } : null,
      voting,
      results,
      winners: ['results', 'finale'].includes(s.phase) ? this.winners().filter((w) => visible.has(w.ownerId)) : [],
      reveal: s.phase === 'results' ? { step: s.reveal.step, owners: this.contestants().map((p) => p.id) } : null,
      finale: s.phase === 'finale' ? s.finale : null,
    };
  }
}

module.exports = { Game, GameError, newState, DEFAULT_SETTINGS, shuffle };
