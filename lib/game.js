// Game state + rules. Pure-ish: the server wires sockets to these methods and
// persists `state` to disk after each change.

const crypto = require('crypto');
const { runInstantRunoff, runPoints } = require('./rcv');

const COLORS = ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#c77dff', '#ff9f45', '#2ec4b6', '#f15bb5', '#9bf6ff', '#e9c46a', '#a0c4ff', '#ffadad'];
const EMOJIS = ['🍿', '🎬', '🎞️', '🍫', '🥤', '🎟️', '📽️', '🌭', '🍕', '🦖', '🚀', '👻', '🧙', '🦸', '🐙', '🤠'];

const DEFAULT_SETTINGS = {
  moviesPerPerson: 3,
  vetoesPerPerson: 1,
  anonymousVetoes: true,
  allowSelfVote: false,
  finaleMode: 'wheel', // wheel | slots | cards | orders
  groupPicks: true, // people in a group pitch one shared set of movies
  groupVotes: true, // people in a group share one ballot (and one set of vetoes)
  voteCount: 'runoff', // runoff: ranked choice · points: 3 for first, 2 for second…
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

// "Ann", "Ann & Ben", "Ann, Ben & Cat"
const joinNames = (names) => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' & ');

const newToken = () => crypto.randomBytes(12).toString('hex');

// The part of a movie a phone needs while picking.
const toPick = ({ key, title, year, poster }) => ({ key, title, year, poster });

const sameMovie = (a, b) => a.key === b.key || Boolean(a.imdbId && a.imdbId === b.imdbId);

function newState(settings = {}) {
  return {
    id: crypto.randomUUID(),
    phase: 'setup',
    settings: { ...DEFAULT_SETTINGS, ...settings },
    players: {},
    order: [],
    // Groups made by the host: { id, members, movies, draft, submitted, vetoesLeft }.
    // Whoever pitches movies or casts a ballot is a "unit": a player, or a group
    // when that part is shared. Owner and voter ids below are unit ids.
    groups: [],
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
    for (const p of Object.values(this.s.players)) {
      p.token ||= newToken();
      p.joined ??= true;
    }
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

  // ----- groups and units -----

  groupOf(playerId) {
    return this.s.groups.find((g) => g.members.includes(playerId)) || null;
  }

  unit(id) {
    return this.s.players[id] || this.s.groups.find((g) => g.id === id) || null;
  }

  allUnits() {
    return [...Object.values(this.s.players), ...this.s.groups];
  }

  membersOf(unit) {
    return unit.members ? this.s.order.filter((id) => unit.members.includes(id)) : [unit.id];
  }

  // Who this person pitches movies as, and who they vote as.
  pickUnit(playerId) {
    return (this.s.settings.groupPicks && this.groupOf(playerId)) || this.s.players[playerId] || null;
  }

  voteUnit(playerId) {
    return (this.s.settings.groupVotes && this.groupOf(playerId)) || this.s.players[playerId] || null;
  }

  // Everyone who pitches movies, in presenting order.
  entrants() {
    return [...new Set(this.playerList().map((p) => this.pickUnit(p.id)))];
  }

  picksOpen() {
    return ['setup', 'lobby', 'submit'].includes(this.s.phase);
  }

  // Changing who votes with whom makes any votes from earlier meaningless.
  resetVotes() {
    this.s.voting = newState().voting;
    this.s.results = {};
    this.s.finale = newFinale();
  }

  makeGroup(playerIds) {
    if (!this.picksOpen()) fail('Go back to the lobby to change groups.');
    const ids = [...new Set(Array.isArray(playerIds) ? playerIds : [])].filter((id) => this.s.players[id]);
    if (ids.length < 2) fail('A group needs at least two people.');
    for (const id of ids) {
      if (this.groupOf(id)?.members.length > 1) fail(`${this.s.players[id].name} is already in a group.`);
    }
    // Picks someone had already locked in become the group's starting point.
    const draft = [];
    for (const id of ids) {
      const from = this.pickUnit(id);
      if (!from.submitted) continue;
      for (const m of from.movies) if (!draft.some((d) => sameMovie(d, m))) draft.push(toPick(m));
    }
    this.s.groups = this.s.groups.filter((g) => !g.members.some((id) => ids.includes(id)));
    this.s.groups.push({
      id: crypto.randomBytes(8).toString('hex'),
      members: ids,
      movies: [],
      draft: draft.slice(0, this.s.settings.moviesPerPerson),
      submitted: false,
      vetoesLeft: this.s.settings.vetoesPerPerson,
    });
    this.resetVotes();
    this.touch();
  }

  breakGroup(groupId) {
    if (!this.picksOpen()) fail('Go back to the lobby to change groups.');
    this.s.groups = this.s.groups.filter((g) => g.id !== groupId);
    this.resetVotes();
    this.touch();
  }

  // ----- host actions -----

  moviesLocked() {
    return !['setup', 'lobby'].includes(this.s.phase) || this.entrants().some((u) => u.submitted);
  }

  updateSettings(patch) {
    const st = this.s.settings;
    const num = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v))));
    const changes = (k) => k in patch && Boolean(patch[k]) !== st[k];
    if (changes('groupPicks') && !this.picksOpen()) fail('Go back to the lobby to change how groups pick movies.');
    if (changes('groupVotes') && !this.picksOpen() && this.s.phase !== 'showcase') {
      fail('Go back to the showcase to change how groups vote. Voting then starts over.');
    }
    if (changes('groupPicks') || changes('groupVotes')) this.resetVotes();
    if ('moviesPerPerson' in patch) {
      if (this.moviesLocked()) fail('Movies per person is locked once someone has locked in their picks.');
      st.moviesPerPerson = num(patch.moviesPerPerson, 1, 5);
      // Picks set aside when someone joined a group no longer have the right count.
      for (const u of this.allUnits()) u.submitted = false;
    }
    if ('vetoesPerPerson' in patch) {
      const v = num(patch.vetoesPerPerson, 0, 5);
      const delta = v - st.vetoesPerPerson;
      st.vetoesPerPerson = v;
      for (const u of this.allUnits()) u.vetoesLeft = Math.max(0, u.vetoesLeft + delta);
    }
    for (const k of ['anonymousVetoes', 'allowSelfVote', 'groupPicks', 'groupVotes']) if (k in patch) st[k] = Boolean(patch[k]);
    if ('finaleMode' in patch && ['wheel', 'slots', 'cards', 'orders'].includes(patch.finaleMode)) st.finaleMode = patch.finaleMode;
    if ('revealMode' in patch && ['each', 'end'].includes(patch.revealMode)) st.revealMode = patch.revealMode;
    if ('voteCount' in patch && ['runoff', 'points'].includes(patch.voteCount)) st.voteCount = patch.voteCount;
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
    if (!this.entrants().some((u) => u.submitted)) fail('Nobody has submitted movies yet.');
    // Players who never submitted sit out (they can still vote).
    this.s.phase = 'showcase';
    this.s.showcase.slide = 0;
    this.touch();
  }

  showcaseSlides() {
    const slides = [];
    for (const p of this.entrants()) {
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
      if (!cur?.playerId || cur.playerId !== this.pickUnit(byPlayerId)?.id) fail('Not your turn to present.');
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
    return this.entrants().filter((u) => u.submitted && u.movies.length);
  }

  // The people whose movies are being voted on, in round order.
  votingOwners() {
    return this.s.voting.owners.map((id) => this.unit(id)).filter(Boolean);
  }

  startVoting() {
    if (!this.contestants().length) fail('No movies to vote on.');
    this.s.phase = 'voting';
    this.resetVotes();
    this.s.voting.owners = this.contestants().map((u) => u.id);
    for (const u of this.allUnits()) u.vetoesLeft = this.s.settings.vetoesPerPerson;
    this.touch();
  }

  currentOwner() {
    return this.votingOwners()[this.s.voting.round] || null;
  }

  // The people who can send in a ballot this round. If two people vote together but
  // pitch separately, the other one votes for both when it's one of their rounds.
  casters(owner = this.currentOwner()) {
    if (!owner) return [];
    const own = this.s.settings.allowSelfVote ? [] : this.membersOf(owner);
    return this.playerList().filter((p) => p.joined && !own.includes(p.id));
  }

  // The ballots to expect: one per person, or one per group.
  eligibleVoters(owner = this.currentOwner()) {
    return [...new Set(this.casters(owner).map((p) => this.voteUnit(p.id)))];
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
    const method = this.s.settings.voteCount;
    const counted = (method === 'points' ? runPoints : runInstantRunoff)(alive, rankings, rng);
    this.s.results[owner.id] = {
      ...counted, // winner, borda, and rounds or tie
      method, // the setting may change later, so remember how this one was counted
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
    // The rest of a group carries on with its picks and its vote.
    const group = this.groupOf(id);
    this.dropUnit(id);
    if (group?.members.length === 1) this.dropUnit(group.id);
    this.keepSlide(() => {
      delete this.s.players[id];
      this.s.order = this.s.order.filter((x) => x !== id);
      if (group) group.members = group.members.filter((x) => x !== id);
      this.s.groups = this.s.groups.filter((g) => g.members.length);
    });
    this.touch();
  }

  // Takes a player or group out of the voting, the results and the watch order.
  dropUnit(id) {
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
          const voter = this.unit(voterId);
          if (voter) voter.vetoesLeft += b.vetoes.length;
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
  }

  movePlayer(id, dir) {
    // People who pitch together move together.
    const units = this.entrants();
    const i = units.indexOf(this.pickUnit(id));
    const j = i + (dir > 0 ? 1 : -1);
    if (i < 0 || j < 0 || j >= units.length) return;
    this.keepSlide(() => {
      [units[i], units[j]] = [units[j], units[i]];
      this.s.order = units.flatMap((u) => this.membersOf(u));
    });
    if (this.s.phase === 'voting') {
      // Only rounds that haven't started yet can change places.
      const v = this.s.voting;
      const upcoming = v.owners.splice(v.round + 1);
      const rank = units.map((u) => u.id);
      v.owners.push(...upcoming.sort((a, b) => rank.indexOf(a) - rank.indexOf(b)));
    }
    this.touch();
  }

  // A fresh game. With keepPlayers, everyone stays in and just picks new movies.
  newGame({ keepPlayers = false } = {}) {
    const { settings, players, order, groups } = this.s;
    this.load(newState(settings));
    this.s.phase = 'lobby';
    if (keepPlayers) {
      this.s.order = [...order];
      const blank = { movies: [], submitted: false, vetoesLeft: settings.vetoesPerPerson };
      for (const id of order) this.s.players[id] = { ...players[id], ...blank };
      this.s.groups = groups.filter((g) => g.members.length > 1).map((g) => ({ ...g, ...blank, draft: [] }));
    }
    this.touch();
  }

  // ----- player actions -----

  join(name) {
    if (this.s.phase === 'setup') fail('The host is still setting up. Hang tight!');
    return this.addPlayer(name, { joined: true });
  }

  // The host can add names before anyone scans in (`invited`), to put them in groups.
  // They count as `joined` once a phone picks that name.
  addPlayer(name, { joined = false } = {}) {
    name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) fail('Please enter a name.');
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
      invited: !joined,
      joined,
      joinedAt: Date.now(),
    };
    this.s.order.push(id);
    this.touch();
    return this.s.players[id];
  }

  // A phone picked a name that's already in the game.
  claim(playerId) {
    const p = this.s.players[playerId] || fail('Unknown player.');
    p.joined = true;
    this.touch();
    return p;
  }

  // "That's not me": a name the host added goes back to being free.
  leave(playerId) {
    const p = this.s.players[playerId];
    if (!p || !this.picksOpen()) return;
    if (!p.invited) return this.removePlayer(playerId);
    p.joined = false;
    p.token = newToken();
    this.touch();
  }

  playerByToken(token) {
    return Object.values(this.s.players).find((p) => p.token === token) || null;
  }

  setMovies(playerId, movies) {
    const u = this.pickUnit(playerId) || fail('Unknown player.');
    if (!['lobby', 'submit'].includes(this.s.phase)) fail('Submissions are closed.');
    const n = this.s.settings.moviesPerPerson;
    if (movies.length !== n) fail(`Pick exactly ${n} movie${n > 1 ? 's' : ''}.`);
    const keys = new Set(movies.map((m) => m.key));
    if (keys.size !== movies.length) fail('You picked the same movie twice.');
    u.movies = movies;
    u.submitted = true;
    if (u.members) u.draft = movies.map(toPick);
    this.touch();
  }

  // A group's unfinished picks live here rather than on a phone, so everyone in it
  // sees and fills the same list.
  setDraftPick(playerId, slot, pick) {
    const u = this.pickUnit(playerId) || fail('Unknown player.');
    if (!['lobby', 'submit'].includes(this.s.phase)) fail('Submissions are closed.');
    if (!u.members) fail("You're not picking movies with a group.");
    if (u.submitted) fail('Your group already locked in its picks.');
    const n = this.s.settings.moviesPerPerson;
    if (!Number.isInteger(slot) || slot < 0 || slot >= n) fail('No such spot.');
    const draft = Array.from({ length: n }, (_, i) => u.draft[i] || null);
    if (pick && draft.some((d, i) => d && i !== slot && d.key === pick.key)) fail('Your group already picked that one.');
    draft[slot] = pick ? toPick(pick) : null;
    u.draft = draft;
    this.touch();
  }

  unsubmit(playerId) {
    const u = this.pickUnit(playerId) || fail('Unknown player.');
    if (!['lobby', 'submit'].includes(this.s.phase)) fail('Submissions are closed.');
    u.submitted = false;
    this.touch();
  }

  castBallot(playerId, ranking, vetoes) {
    const voter = this.voteUnit(playerId) || fail('Unknown player.');
    if (this.s.phase !== 'voting' || this.s.voting.revealed) fail('Voting is closed for this round.');
    const owner = this.currentOwner();
    if (!this.casters(owner).some((p) => p.id === playerId)) fail("You can't vote on your own movies this game.");

    const keys = owner.movies.map((m) => m.key);
    ranking = (Array.isArray(ranking) ? ranking : []).filter((k) => keys.includes(k));
    if (new Set(ranking).size !== keys.length) fail('Please rank every movie.');
    vetoes = [...new Set((Array.isArray(vetoes) ? vetoes : []).filter((k) => keys.includes(k)))];

    // Re-voting refunds the vetoes from the previous ballot this round.
    const prev = this.s.voting.ballots[voter.id];
    const available = voter.vetoesLeft + (prev ? prev.vetoes.length : 0);
    if (vetoes.length > available) fail(`You only have ${available} veto${available === 1 ? '' : 'es'} left.`);
    voter.vetoesLeft = available - vetoes.length;
    this.s.voting.ballots[voter.id] = { ranking, vetoes, by: playerId, at: Date.now() };
    this.touch();
  }

  // ----- views -----

  // What a given viewer is allowed to see. viewer = { host: true } or { playerId }.
  view(viewer = {}) {
    const s = this.s;
    const anon = s.settings.anonymousVetoes;
    const entrants = this.entrants();
    const isMine = (u) => this.membersOf(u).includes(viewer.playerId);
    const picks = (u) => ({
      submitted: u.submitted,
      movieCount: u.movies.length,
      // Hide picks until the showcase so nobody copies.
      movies: isMine(u) || (!this.picksOpen() && entrants.includes(u)) ? u.movies : [],
    });
    const players = this.playerList().map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      emoji: p.emoji,
      groupId: this.groupOf(p.id)?.id || null,
      invited: Boolean(p.invited),
      joined: p.joined,
      ...picks(p),
      // Remaining vetoes leak who vetoed, so only show your own when anonymous
      // (the host menu is on the TV, so that includes the host).
      vetoesLeft: anon && viewer.playerId !== p.id ? null : this.voteUnit(p.id).vetoesLeft,
    }));
    const groups = s.groups.map((g) => {
      const members = this.membersOf(g).map((id) => s.players[id]);
      return {
        id: g.id,
        members: members.map((p) => p.id),
        name: joinNames(members.map((p) => p.name)),
        color: members[0].color,
        emoji: members.map((p) => p.emoji).join(''),
        joined: members.some((p) => p.joined),
        ...picks(g),
        draft: isMine(g) ? g.draft : null,
      };
    });

    const owner = s.phase === 'voting' ? this.currentOwner() : null;
    const eligible = this.eligibleVoters(owner).map((u) => u.id);
    const voting = s.phase === 'voting' ? {
      round: s.voting.round,
      totalRounds: this.votingOwners().length,
      owners: [...s.voting.owners],
      ownerId: owner?.id,
      revealed: s.voting.revealed,
      eligible, // units: one ballot each
      canVote: this.casters(owner).map((p) => p.id), // people
      voted: eligible.filter((id) => s.voting.ballots[id]),
      myBallot: s.voting.ballots[this.voteUnit(viewer.playerId)?.id] || null,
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
      groupsLocked: !this.picksOpen(),
      players,
      groups,
      entrants: entrants.map((u) => u.id), // who pitches movies, in order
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
