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

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'game.json');
const KEY_FILE = path.join(DATA_DIR, 'host-key.txt');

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
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(STATE_FILE, JSON.stringify(game.state, null, 1), () => {});
  }, 150);
}

const movies = createMovieService(() => game.state.settings);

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

function joinUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '') + '/';
  const lan = lanAddresses()[0];
  return `http://${lan ? lan.address : 'localhost'}:${PORT}/`;
}

// ---------- web ----------
const app = express();
app.use(express.json({ limit: '200kb' }));
app.disable('x-powered-by');

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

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

app.get('/api/join-info', async (req, res) => {
  const url = joinUrl();
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 600, color: { dark: '#111111', light: '#ffffff' } });
  res.json({ url, qr, addresses: lanAddresses(), publicUrl: Boolean(process.env.PUBLIC_URL) });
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
function broadcast() {
  save();
  for (const socket of io.sockets.sockets.values()) {
    socket.emit('state', game.view({ host: socket.data.isHost, playerId: socket.data.playerId }));
  }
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

const HOST_ACTIONS = {
  settings: (g, p) => g.updateSettings(p.settings || {}),
  openLobby: (g) => g.openLobby(),
  startSubmissions: (g) => g.startSubmissions(),
  startShowcase: (g) => g.startShowcase(),
  showcaseNav: (g, p) => g.navShowcase(p.dir),
  gotoSlide: (g, p) => g.gotoSlide(p.slide),
  startVoting: (g) => g.startVoting(),
  reveal: (g) => g.reveal(),
  nextRound: (g) => g.nextRound(),
  startFinale: (g) => g.startFinale(),
  spin: (g) => g.spin(),
  markWatched: (g) => g.markWatched(),
  putBack: (g) => g.putBack(),
  generateOrders: (g) => g.generateOrders(3),
  chooseOrder: (g, p) => g.chooseOrder(p.index),
  playNextInOrder: (g) => g.playNextInOrder(),
  setPhase: (g, p) => g.setPhase(p.phase),
  removePlayer: (g, p) => g.removePlayer(p.playerId),
  movePlayer: (g, p) => g.movePlayer(p.playerId, p.dir),
  newGame: (g) => {
    const { settings } = g.state;
    g.state = newState(settings);
    g.state.phase = 'lobby';
  },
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

  socket.on('player:hello', handler(socket, ({ playerId }) => {
    if (playerId && game.state.players[playerId]) {
      socket.data.playerId = playerId;
      return { player: game.state.players[playerId] };
    }
    return { player: null };
  }));

  socket.on('player:join', handler(socket, ({ name }) => {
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
      const custom = typeof pick.poster === 'string' && /^https:\/\/[^\s"'<>]{8,600}$/.test(pick.poster);
      const poster = m.posters.includes(pick.poster) || custom ? pick.poster : m.poster;
      full.push({ ...m, poster, posters: undefined });
    }
    game.setMovies(id, full);
  }));

  socket.on('player:unsubmit', handler(socket, () => game.unsubmit(socket.data.playerId)));

  socket.on('player:ballot', handler(socket, ({ ranking, vetoes }) => {
    game.castBallot(socket.data.playerId, ranking, vetoes);
  }));

  socket.on('player:showcaseNav', handler(socket, ({ dir }) => game.navShowcase(dir, socket.data.playerId)));

  socket.on('player:leave', handler(socket, () => {
    if (socket.data.playerId && ['lobby', 'submit'].includes(game.state.phase)) game.removePlayer(socket.data.playerId);
    socket.data.playerId = null;
  }));

  socket.emit('state', game.view({}));
});

server.listen(PORT, () => {
  const url = joinUrl();
  console.log('\n🍿  The Movie Game is running!\n');
  console.log(`   Host screen (open on this laptop):  http://localhost:${PORT}/`);
  console.log(`   Host link from another device:      ${url.replace(/\/$/, '')}/host?key=${HOST_KEY}`);
  console.log(`   Players join at:                    ${url}`);
  const others = lanAddresses().slice(1);
  if (others.length && !process.env.PUBLIC_URL) {
    console.log(`   (other network addresses: ${others.map((a) => `${a.address} [${a.name}]`).join(', ')})`);
  }
  console.log(`   Movie data: ${movies.hasTmdb() ? 'TMDB (full details + streaming info)' : 'IMDb search + Wikipedia (add a TMDB key in settings for more detail)'}\n`);
});
