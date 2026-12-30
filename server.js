// The Movie Game server: serves the host screen and the phone app, keeps the
// game state, and talks to phones over Socket.IO.

const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { Game, GameError, newState } = require('./lib/game');
const { createMovieService } = require('./lib/movies');
const { createSaves, looksLikeGame, forExport } = require('./lib/saves');
const { waitForDns } = require('./lib/reachable');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'game.json');
const KEY_FILE = path.join(DATA_DIR, 'host-key.txt');
const USE_TUNNEL = process.argv.includes('--tunnel') || /^(1|true|yes)$/i.test(process.env.TUNNEL || '');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- host key ----------
// The host screen needs this key to control the game. On the laptop itself
// (localhost) it's handed over automatically.
const HOST_KEY = process.env.HOST_KEY || (() => {
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch {
    const k = crypto.randomBytes(6).toString('hex');
    fs.writeFileSync(KEY_FILE, k);
    return k;
  }
})();

// ---------- state ----------
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return null; }
}
const game = new Game(loadState() || newState({ tmdbKey: '' }));
const saves = createSaves(DATA_DIR);
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(STATE_FILE, JSON.stringify(game.state, null, 1), () => {});
    saves.archive(game.state);
  }, 150);
}

// Swap in a saved game, keeping this laptop's TMDB key.
function loadGame(state) {
  const tmdbKey = game.state.settings.tmdbKey;
  game.load(state);
  if (!game.state.settings.tmdbKey) game.state.settings.tmdbKey = tmdbKey;
  broadcast();
  checkMovieData();
}

const movies = createMovieService(() => game.state.settings);

// Checks the TMDB key, then brings the picks already in the game up to date
// (streaming services for the current region, trailers, runtimes…).
async function checkMovieData() {
  broadcast(); // shows "checking"
  await movies.checkKey();
  broadcast();
  if (movies.hasTmdb()) await refreshPicks();
}

async function refreshPicks(needed = () => true) {
  const all = () => game.allUnits().flatMap((u) => u.movies);
  const keys = [...new Set(all().filter(needed).map((m) => m.key))];
  const fetchNext = async () => {
    for (let key = keys.shift(); key; key = keys.shift()) {
      let fresh;
      try { fresh = await movies.details(key); } catch { continue; }
      for (const m of all()) {
        if (m.key !== key) continue;
        // Keep the poster they chose, and never swap real info for a blank.
        const known = Object.entries(fresh).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
        Object.assign(m, Object.fromEntries(known), { poster: m.poster || fresh.poster, posters: undefined });
      }
    }
  };
  if (!keys.length) return;
  await Promise.all([fetchNext(), fetchNext(), fetchNext(), fetchNext()]);
  broadcast();
}

// ---------- network address for the QR code ----------
function lanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  // Prefer typical home-wifi ranges.
  const score = (a) => (a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1 : a.address.startsWith('172.') ? 2 : 3);
  return out.sort((a, b) => score(a) - score(b));
}

let tunnelUrl = null; // set once the Cloudflare tunnel is up and phones can find it
let tunnelStatus = USE_TUNNEL ? 'starting' : 'off'; // then 'slow' (maybe), 'up' or 'failed'

function joinUrl() {
  const pub = tunnelUrl || process.env.PUBLIC_URL;
  if (pub) return pub.replace(/\/$/, '') + '/';
  const lan = lanAddresses()[0];
  return `http://${lan ? lan.address : 'localhost'}:${PORT}/`;
}

// ---------- web ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => (req.path === '/api/games/import' ? next() : express.json({ limit: '200kb' })(req, res, next)));

// "Local" means a browser on this laptop. Requests through a tunnel also arrive
// from 127.0.0.1, so check the Host header and proxy headers too.
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  && ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)
  && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for'];
const hostOnly = (req, res, next) => (
  (req.get('x-host-key') || req.query.key) === HOST_KEY ? next() : res.status(403).json({ error: 'Host only.' }));

app.get('/', (req, res) => {
  // The laptop opening the bare URL becomes the host; everyone else is a player.
  if (isLocal(req) && !('play' in req.query)) return res.redirect(`/host?key=${HOST_KEY}`);
  res.sendFile(path.join(__dirname, 'public', 'play.html'));
});
app.get('/play', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/host', (req, res) => {
  if (req.query.key !== HOST_KEY) {
    if (isLocal(req)) return res.redirect(`/host?key=${HOST_KEY}`);
    return res.status(403).send('Host link needs the key printed in the server console.');
  }
  res.sendFile(path.join(__dirname, 'public', 'host.html'));
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));
app.use('/vendor/sortable.min.js', (req, res) => res.sendFile(require.resolve('sortablejs/Sortable.min.js')));
// Fonts are served from here rather than Google so phones load faster.
const fontDir = (pkg) => path.dirname(require.resolve(`${pkg}/package.json`));
app.use('/fonts/bebas-neue', express.static(fontDir('@fontsource/bebas-neue'), { maxAge: '7d' }));
app.use('/fonts/inter', express.static(fontDir('@fontsource/inter'), { maxAge: '7d' }));

app.get('/api/join-info', async (req, res) => {
  const url = joinUrl();
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 600, color: { dark: '#111111', light: '#ffffff' } });
  res.json({ url, qr, tunnel: tunnelStatus, addresses: lanAddresses() });
});

// ----- saved games -----
app.get('/api/games', hostOnly, (req, res) => {
  res.json({ games: saves.list(), currentId: game.state.id, keepDays: saves.keepDays });
});
app.post('/api/games/:id/resume', hostOnly, (req, res) => {
  const state = saves.load(req.params.id);
  if (!state) return res.status(404).json({ error: 'That saved game is gone.' });
  loadGame(state);
  res.json({ ok: true });
});
app.get('/api/games/:id/export', hostOnly, (req, res) => {
  const state = req.params.id === game.state.id ? game.state : saves.load(req.params.id);
  if (!state) return res.status(404).json({ error: 'That saved game is gone.' });
  const day = new Date(state.updatedAt || Date.now()).toISOString().slice(0, 10);
  res.attachment(`movie-game-${day}.json`).json(forExport(state));
});
app.post('/api/games/import', hostOnly, express.json({ limit: '5mb' }), (req, res) => {
  if (!looksLikeGame(req.body)) return res.status(400).json({ error: "That file doesn't look like a Movie Game save." });
  loadGame(req.body);
  res.json({ ok: true });
});

app.get('/api/search', async (req, res) => {
  try {
    res.json({ results: await movies.search(req.query.q), source: movies.hasTmdb() ? 'tmdb' : 'imdb' });
  } catch (e) {
    console.warn('search failed:', e.message);
    res.status(502).json({ error: 'Movie search is not reachable right now. Check the internet connection.' });
  }
});

app.get('/api/movie/:key', async (req, res) => {
  try {
    res.json(await movies.details(req.params.key));
  } catch (e) {
    console.warn('details failed:', e.message);
    res.status(502).json({ error: 'Could not load that movie.' });
  }
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });

// ---------- sockets ----------
function viewFor(socket) {
  const v = game.view({ host: socket.data.isHost, playerId: socket.data.playerId });
  if (socket.data.isHost) {
    v.joinUrl = joinUrl(); // these two let the TV redraw the QR when the tunnel comes up or fails
    v.tunnel = tunnelStatus;
    v.tmdbStatus = movies.status();
  }
  return v;
}

function broadcast() {
  save();
  for (const socket of io.sockets.sockets.values()) socket.emit('state', viewFor(socket));
}

function handler(socket, fn) {
  return async (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const result = await fn(payload || {});
      reply({ ok: true, ...(result || {}) });
      broadcast();
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      reply({ ok: false, error: e instanceof GameError ? e.message : 'Something went wrong.' });
    }
  };
}

const isImageLink = (v) => typeof v === 'string' && /^https:\/\/[^\s"'<>]{8,600}$/.test(v);

const HOST_ACTIONS = {
  settings: (g, p) => {
    const { tmdbKey, region } = g.state.settings;
    g.updateSettings(p.settings || {});
    if (g.state.settings.tmdbKey !== tmdbKey || g.state.settings.region !== region) checkMovieData();
  },
  openLobby: (g) => g.openLobby(),
  startSubmissions: (g) => g.startSubmissions(),
  startShowcase: (g) => {
    g.startShowcase();
    refreshPicks((m) => !m.plot); // the first lookup may have failed
  },
  showcaseNav: (g, p) => g.navShowcase(p.dir),
  gotoSlide: (g, p) => g.gotoSlide(p.slide),
  startVoting: (g) => g.startVoting(),
  reveal: (g) => g.reveal(),
  nextRound: (g) => g.nextRound(),
  reopenRound: (g) => g.reopenRound(),
  startFinale: (g) => g.startFinale(),
  spin: (g) => g.spin(),
  spinShown: (g, p) => g.spinShown(p.spinId),
  unwatch: (g, p) => g.unwatch(p.playerId),
  markWatched: (g) => g.markWatched(),
  putBack: (g) => g.putBack(),
  generateOrders: (g) => g.generateOrders(3),
  chooseOrder: (g, p) => g.chooseOrder(p.index),
  playNextInOrder: (g) => g.playNextInOrder(),
  setPhase: (g, p) => g.setPhase(p.phase),
  removePlayer: (g, p) => g.removePlayer(p.playerId),
  addPlayer: (g, p) => { g.addPlayer(p.name); },
  makeGroup: (g, p) => g.makeGroup(p.playerIds),
  breakGroup: (g, p) => g.breakGroup(p.groupId),
  movePlayer: (g, p) => g.movePlayer(p.playerId, p.dir),
  newGame: (g, p) => g.newGame({ keepPlayers: Boolean(p.keepPlayers) }),
  revealStep: (g, p) => g.revealStep(p.dir),
};

io.on('connection', (socket) => {
  socket.on('host:hello', handler(socket, ({ key }) => {
    if (key !== HOST_KEY) throw new GameError('Wrong host key.');
    socket.data.isHost = true;
  }));

  socket.on('host:action', handler(socket, (p) => {
    if (!socket.data.isHost) throw new GameError('Only the host can do that.');
    const fn = HOST_ACTIONS[p.type];
    if (!fn) throw new GameError('Unknown action.');
    fn(game, p);
  }));

  socket.on('player:hello', handler(socket, ({ token }) => {
    const player = token ? game.playerByToken(String(token)) : null;
    if (player) socket.data.playerId = player.id;
    return { player };
  }));

  socket.on('player:join', handler(socket, ({ name }) => {
    // Same name as a player with no phone connected (new link after a restart,
    // cleared browser…): hand that player back instead of refusing the name.
    const wanted = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const existing = Object.values(game.state.players).find((p) => p.name.toLowerCase() === wanted);
    const online = existing && [...io.sockets.sockets.values()].some((s) => s !== socket && s.data.playerId === existing.id);
    if (existing && !online) {
      socket.data.playerId = existing.id;
      return { player: game.claim(existing.id) };
    }
    const p = game.join(name);
    socket.data.playerId = p.id;
    return { player: p };
  }));

  socket.on('player:setMovies', handler(socket, async ({ picks }) => {
    const id = socket.data.playerId;
    if (!id) throw new GameError('Join the game first.');
    if (!Array.isArray(picks)) throw new GameError('Bad request.');
    const full = [];
    for (const pick of picks.slice(0, 5)) {
      let m;
      try { m = await movies.details(String(pick.key)); } catch {
        throw new GameError(`Couldn't load details for one of your movies. Try again in a moment.`);
      }
      // Use the poster the player chose: one we offered, or their own image link.
      const poster = m.posters.includes(pick.poster) || isImageLink(pick.poster) ? pick.poster : m.poster;
      full.push({ ...m, poster, posters: undefined });
    }
    game.setMovies(id, full);
  }));

  // Someone in a group filled (or cleared) one of its shared spots.
  socket.on('player:draftPick', handler(socket, ({ slot, pick }) => {
    const text = (v, max) => (v == null ? null : String(v).slice(0, max));
    game.setDraftPick(socket.data.playerId, slot, pick && {
      key: text(pick.key, 60),
      title: text(pick.title, 200),
      year: text(pick.year, 10),
      poster: isImageLink(pick.poster) ? pick.poster : null,
    });
  }));

  socket.on('player:unsubmit', handler(socket, () => game.unsubmit(socket.data.playerId)));

  socket.on('player:ballot', handler(socket, ({ ranking, vetoes }) => {
    game.castBallot(socket.data.playerId, ranking, vetoes);
  }));

  socket.on('player:showcaseNav', handler(socket, ({ dir }) => game.navShowcase(dir, socket.data.playerId)));

  // The presenter's phone starts or stops the trailer on the TV.
  socket.on('player:trailer', handler(socket, () => {
    const slide = game.state.phase === 'showcase' && game.showcaseSlides()[game.state.showcase.slide];
    if (!slide || slide.type !== 'movie' || slide.playerId !== game.pickUnit(socket.data.playerId)?.id) throw new GameError('Not your turn to present.');
    for (const s of io.sockets.sockets.values()) if (s.data.isHost) s.emit('trailer');
  }));

  socket.on('player:leave', handler(socket, () => {
    game.leave(socket.data.playerId);
    socket.data.playerId = null;
  }));

  socket.emit('state', viewFor(socket));
});

function printUrls() {
  const url = joinUrl();
  console.log(`   Host screen (open on this laptop):  http://localhost:${PORT}/`);
  console.log(`   Host link from another device:      ${url.replace(/\/$/, '')}/host?key=${HOST_KEY}`);
  console.log(`   Players join at:                    ${url}`);
}

// A free Cloudflare "quick tunnel": a public https:// link to this laptop,
// so phones can join from any network (or over mobile data). No account needed.
async function startTunnel() {
  let cf;
  try { cf = require('cloudflared'); } catch {
    tunnelStatus = 'failed';
    console.log('   ⚠️  Tunnel unavailable (run `npm install`). Using the local network address instead.');
    return;
  }
  try {
    if (!fs.existsSync(cf.bin)) {
      console.log('   Downloading cloudflared (one time only)…');
      await cf.install(cf.bin);
    }
    const t = cf.Tunnel.quick(`http://localhost:${PORT}`);
    t.once('url', async (url) => {
      console.log('   Got a public link. Waiting until phones can find it…');
      // Don't hold up the game: after a while, offer the same-Wi-Fi code instead.
      const slow = setTimeout(() => {
        if (tunnelStatus !== 'starting') return;
        tunnelStatus = 'slow';
        console.log('   Cloudflare is taking a while. Phones on the same Wi-Fi can join now; the QR code switches when the link is ready.');
        broadcast();
      }, 30000);
      const stopped = () => tunnelStatus === 'failed';
      const found = await waitForDns(new URL(url).hostname, { stopped });
      clearTimeout(slow);
      if (stopped()) return;
      if (!found) console.log("   ⚠️  Couldn't confirm the link is ready. If a phone can't open it, wait a minute and scan again.");
      tunnelUrl = url;
      tunnelStatus = 'up';
      console.log('\n🌐  Tunnel is up! Phones can join from any network.\n');
      printUrls();
      console.log('');
      broadcast();
    });
    t.on('exit', (code) => {
      if (tunnelStatus !== 'failed') {
        console.log(`   ⚠️  Tunnel stopped (code ${code}). Falling back to the local network address. Restart to try again.`);
      }
      tunnelUrl = null;
      tunnelStatus = 'failed';
      broadcast();
    });
    t.on('error', (e) => console.log(`   ⚠️  Tunnel error: ${e.message}`));
    const stop = () => { t.stop(); process.exit(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (e) {
    tunnelStatus = 'failed';
    console.log(`   ⚠️  Couldn't start the tunnel (${e.message}). Using the local network address instead.`);
    broadcast();
  }
}

server.listen(PORT, () => {
  console.log('\n🍿  The Movie Game is running!\n');
  printUrls();
  const others = lanAddresses().slice(1);
  if (others.length && !process.env.PUBLIC_URL) {
    console.log(`   (other network addresses: ${others.map((a) => `${a.address} [${a.name}]`).join(', ')})`);
  }
  checkMovieData().then(() => console.log(`   Movie data: ${{
    ok: 'TMDB (full details + streaming info)',
    none: 'IMDb search + Wikipedia (add a TMDB key in settings for more detail)',
    invalid: "⚠️  TMDB didn't accept your key. Using IMDb search + Wikipedia instead",
  }[movies.status()] || "⚠️  TMDB can't be reached right now. Check the internet connection"}`));
  if (USE_TUNNEL) {
    console.log('\n   Starting the tunnel… (the QR code updates by itself when it is ready)');
    startTunnel();
  }
  console.log('');
});
