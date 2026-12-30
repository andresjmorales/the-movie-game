const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');

const PORT = 3900 + (process.pid % 90);

test('phones: ids can not be used to impersonate, tokens bring you back', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'movie-game-'));
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR: dir, HOST_KEY: 'k', TMDB_API_KEY: '', TUNNEL: '' },
  });
  const sockets = [];
  t.after(async () => {
    sockets.forEach((s) => s.close());
    server.kill();
    await new Promise((done) => server.once('exit', done));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((done, bad) => {
    server.stdout.on('data', (d) => String(d).includes('running') && done());
    server.once('exit', () => bad(new Error('server stopped')));
  });
  const connect = () => {
    const s = io(`http://localhost:${PORT}`, { transports: ['websocket'], forceNew: true });
    sockets.push(s);
    s.on('state', (v) => { s.state = v; });
    // The server replies first and sends the new state right after, so wait for it.
    s.until = async (check) => {
      for (const end = Date.now() + 5000; !(s.state && check(s.state));) {
        if (Date.now() > end) throw new Error(`Never happened: ${check}`);
        await new Promise((done) => setTimeout(done, 10));
      }
    };
    s.ask = (ev, body) => s.timeout(5000).emitWithAck(ev, body);
    return s;
  };

  const host = connect();
  assert.equal((await host.ask('host:hello', { key: 'nope' })).ok, false);
  assert.equal((await host.ask('host:hello', { key: 'k' })).ok, true);
  await host.ask('host:action', { type: 'openLobby' });

  const ann = connect();
  const { player } = await ann.ask('player:join', { name: 'Ann' });
  assert.ok(player.token);

  const sneaky = connect();
  await sneaky.ask('player:join', { name: 'Ben' });
  await sneaky.until((v) => v.players.length === 2);
  assert.ok(!JSON.stringify(sneaky.state).includes(player.token));
  assert.equal((await sneaky.ask('player:hello', { playerId: player.id, token: player.id })).player, null);
  assert.equal((await sneaky.ask('player:join', { name: 'ann' })).ok, false); // Ann is online
  assert.equal((await sneaky.ask('player:trailer')).ok, false); // not presenting

  ann.close();
  assert.equal((await connect().ask('player:hello', { token: player.token })).player.id, player.id);

  await host.until((v) => v.players.length === 2);
  const firstGame = host.state.id;
  // "Play again" keeps both players; starting from scratch doesn't.
  await host.ask('host:action', { type: 'newGame', keepPlayers: true });
  await host.until((v) => v.id !== firstGame);
  assert.equal(host.state.players.length, 2);
  assert.equal(host.state.tmdbStatus, 'none');
  await host.ask('host:action', { type: 'newGame' });
  await host.until((v) => v.players.length === 0);

  // The host names people and groups them before they scan in.
  await host.ask('host:action', { type: 'addPlayer', name: 'Dee' });
  await host.ask('host:action', { type: 'addPlayer', name: 'Eli' });
  await host.until((v) => v.players.length === 2);
  await host.ask('host:action', { type: 'makeGroup', playerIds: host.state.players.map((p) => p.id) });
  const [dee, eli] = [connect(), connect()];
  await dee.ask('player:join', { name: 'Dee' });
  await eli.ask('player:join', { name: 'eli' });
  await host.until((v) => v.players.length === 2 && v.players.every((p) => p.joined));
  assert.equal((await dee.ask('player:draftPick', { slot: 0, pick: { key: 'x', title: 'X', poster: 'javascript:1' } })).ok, true);
  await eli.until((v) => v.groups[0].draft[0]?.title === 'X'); // the other phone sees it
  assert.equal(eli.state.groups[0].draft[0].poster, null);
  assert.equal(host.state.groups[0].draft, null);
});
