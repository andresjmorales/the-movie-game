/* global io, $, $$, esc, h, toast, emit, runtime, posterImg, metaLine, confetti, sfx */
// The big-screen host view.

const HOST_KEY = new URLSearchParams(location.search).get('key');
const socket = io();
const app = $('#app');

let S = null; // latest state from the server
let lastSig = '';
let joinInfo = null;
const anim = { lastSpinId: null, busy: false, cardIndex: null, wheelAngle: 0, revealShown: null };

const act = (type, extra = {}) => emit(socket, 'host:action', { type, ...extra });
const player = (id) => S.players.find((p) => p.id === id);
const winnerOf = (ownerId) => S.winners.find((w) => w.ownerId === ownerId);

socket.on('connect', async () => {
  const r = await emit(socket, 'host:hello', { key: HOST_KEY });
  if (!r.ok) app.innerHTML = '<div class="screen center"><h1 class="screen-title">Host key missing</h1><p class="screen-sub">Open the link printed in the server console.</p></div>';
});
socket.on('disconnect', () => toast('Lost connection to the game server… retrying', true));
socket.on('state', (s) => { S = s; render(); });

const PHASE_LABELS = {
  setup: 'Setup', lobby: 'Joining & picking', submit: 'Picking movies', showcase: 'Showcase',
  voting: 'Voting', results: 'The lineup', finale: 'Watch order',
};

function render(force = false) {
  if (!S) return;
  $('#phaseLabel').textContent = PHASE_LABELS[S.phase] || '';
  if (S.phase === 'finale' && anim.busy) return; // don't clobber a running animation
  const sig = JSON.stringify(S);
  if (sig === lastSig && !force) return;
  lastSig = sig;
  const screens = { setup: renderSetup, lobby: renderLobby, submit: renderLobby, showcase: renderShowcase, voting: renderVoting, results: renderResults, finale: renderFinale };
  screens[S.phase]();
  if ($('#menu').open) renderMenu();
}

// ---------------------------------------------------------------- setup

const FINALE_MODES = [
  { id: 'wheel', icon: '🎡', label: 'Wheel' },
  { id: 'slots', icon: '🎰', label: 'Slot reel' },
  { id: 'cards', icon: '🃏', label: 'Mystery cards' },
  { id: 'orders', icon: '🔀', label: 'Shuffle orders' },
];

function seg(name, value, options) {
  return `<div class="seg" data-setting="${name}">${options.map((o) => `<button data-v="${o}" class="${String(o) === String(value) ? 'on' : ''}">${o}</button>`).join('')}</div>`;
}
function toggle(name, value) {
  return `<label class="toggle"><input type="checkbox" data-setting="${name}" ${value ? 'checked' : ''}><span></span></label>`;
}

function settingsHtml(st, { locked = false } = {}) {
  return `
  <div class="settings">
    <div class="card setting">
      <div><h3>Movies per person</h3><p>How many movies everyone pitches.${locked ? ' (Locked once picking starts.)' : ''}</p></div>
      ${locked ? `<div class="display" style="font-size:40px">${st.moviesPerPerson}</div>` : seg('moviesPerPerson', st.moviesPerPerson, [1, 2, 3, 4, 5])}
    </div>
    <div class="card setting">
      <div><h3>Vetoes per person</h3><p>For the whole game. A vetoed movie can't win, no matter the votes.</p></div>
      ${seg('vetoesPerPerson', st.vetoesPerPerson, [0, 1, 2, 3])}
    </div>
    <div class="card setting">
      <div><h3>Anonymous vetoes</h3><p>Hide who vetoed what. Keeps the peace… mostly.</p></div>
      ${toggle('anonymousVetoes', st.anonymousVetoes)}
    </div>
    <div class="card setting">
      <div><h3>Vote for your own movies</h3><p>Off: you sit out the round for your own picks.</p></div>
      ${toggle('allowSelfVote', st.allowSelfVote)}
    </div>
    <div class="card setting col">
      <div><h3>Watch-order reveal</h3><p>How the final watch order gets picked. You can switch later too.</p></div>
      <div class="finale-modes">${FINALE_MODES.map((m) => `<button data-finale="${m.id}" class="${st.finaleMode === m.id ? 'on' : ''}"><span>${m.icon}</span>${m.label}</button>`).join('')}</div>
    </div>
    <div class="card setting col">
      <div><h3>Movie data (optional)</h3>
        <p>Works without this. Paste a free <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">TMDB API key</a> for runtimes, genres, ratings, extra poster choices and where-to-stream info.</p></div>
      <div class="row">
        <input type="password" data-setting="tmdbKey" placeholder="TMDB API key or read access token" value="${esc(st.tmdbKey || '')}" autocomplete="off">
        <input type="text" data-setting="region" value="${esc(st.region)}" maxlength="2" style="width:80px;text-align:center" title="Streaming region (country code)">
      </div>
      <p>${st.hasTmdb ? '✅ TMDB connected' : 'Using IMDb search + Wikipedia.'} Streaming region: <b>${esc(st.region)}</b></p>
    </div>
  </div>`;
}

function bindSettings(root) {
  $$('.seg[data-setting] button', root).forEach((b) => b.addEventListener('click', () => {
    act('settings', { settings: { [b.parentElement.dataset.setting]: Number(b.dataset.v) } });
  }));
  $$('input[type=checkbox][data-setting]', root).forEach((i) => i.addEventListener('change', () => {
    act('settings', { settings: { [i.dataset.setting]: i.checked } });
  }));
  $$('input[type=text][data-setting], input[type=password][data-setting]', root).forEach((i) => i.addEventListener('change', () => {
    act('settings', { settings: { [i.dataset.setting]: i.value } });
  }));
  $$('[data-finale]', root).forEach((b) => b.addEventListener('click', () => act('settings', { settings: { finaleMode: b.dataset.finale } })));
}

function renderSetup() {
  app.innerHTML = `
  <section class="screen">
    <h1 class="screen-title">Tonight's game settings</h1>
    <div class="screen-sub">Pick the rules, then open the lobby and put this on the big screen.</div>
    ${settingsHtml(S.settings)}
    <div class="footer-actions"><button class="btn big" id="open">Open the lobby →</button></div>
  </section>`;
  bindSettings(app);
  $('#open').onclick = () => act('openLobby');
}

// ---------------------------------------------------------------- lobby

async function getJoinInfo() {
  if (!joinInfo) joinInfo = await fetch('/api/join-info').then((r) => r.json());
  return joinInfo;
}

function renderLobby() {
  const ready = S.players.filter((p) => p.submitted).length;
  const total = S.players.length;
  const n = S.settings.moviesPerPerson;
  app.innerHTML = `
  <section class="screen">
    <div class="lobby">
      <div>
        <div class="qr-card">
          <div id="qr" style="aspect-ratio:1;display:grid;place-items:center">Loading…</div>
          <div class="url" id="joinUrl"></div>
          <div class="hint">Scan with your phone camera · same Wi-Fi as this laptop</div>
        </div>
      </div>
      <div>
        <h1 class="screen-title">Join the game!</h1>
        <div class="screen-sub">Scan the code, type your name, and pick <b class="gold">${n} movie${n > 1 ? 's' : ''}</b> you'd love to watch this trip.</div>
        ${total ? `<div class="players-grid">${S.players.map((p) => `
          <div class="player-tile pop ${p.submitted ? 'ready' : ''}">
            <div class="avatar" style="background:${p.color}">${p.emoji}</div>
            <div><div class="name">${esc(p.name)}</div><div class="status">${p.submitted ? '✓ Picks locked in' : 'Picking movies…'}</div></div>
          </div>`).join('')}</div>`
        : '<div class="empty-state"><span class="big">📱</span>Waiting for the first player…</div>'}
      </div>
    </div>
    <div class="footer-actions">
      <span class="muted">${total ? `${ready} of ${total} ready` : ''}</span>
      <button class="btn big ${ready && ready === total ? 'pulse' : ''}" id="go" ${ready ? '' : 'disabled'}>Showtime! Present the picks →</button>
    </div>
  </section>`;
  getJoinInfo().then((info) => {
    if (!$('#qr')) return;
    $('#qr').innerHTML = `<img src="${info.qr}" alt="QR code to join">`;
    $('#joinUrl').textContent = info.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }).catch(() => { $('#qr').textContent = 'Could not make QR code'; });
  $('#go').onclick = () => {
    if (ready < total && !confirm(`Only ${ready} of ${total} have locked in their picks. Start anyway? (The others can still vote.)`)) return;
    act('startShowcase');
  };
}

// ---------------------------------------------------------------- showcase

function renderShowcase() {
  const { slides, slide } = S.showcase;
  const cur = slides[slide];
  const p = cur.playerId && player(cur.playerId);
  let body = '';

  if (cur.type === 'intro') {
    body = `
    <div class="slide intro slide-enter">
      <div class="bg" style="background:${p.color}"></div>
      <div class="content">
        <div class="avatar pop" style="background:${p.color}">${p.emoji}</div>
        <div class="count">Up next</div>
        <h1>${esc(p.name)}'s picks</h1>
        <div class="peek">${p.movies.map((m) => posterImg(m)).join('')}</div>
      </div>
    </div>`;
  } else if (cur.type === 'movie') {
    const m = p.movies[cur.index];
    body = `
    <div class="slide movie slide-enter">
      <div class="bg" style="background-image:url('${esc(m.backdrop || m.poster || '')}')"></div>
      <div class="content">
        <div class="poster-col">${posterImg(m)}</div>
        <div class="info">
          <div class="row"><span class="presenter"><span class="avatar" style="background:${p.color}">${p.emoji}</span>${esc(p.name)}'s pick</span>
            <span class="count">${cur.index + 1} / ${p.movies.length}</span></div>
          <h1>${esc(m.title)}</h1>
          <div class="meta">${metaLine(m)}</div>
          ${m.tagline ? `<div class="tagline">“${esc(m.tagline)}”</div>` : ''}
          ${m.plot ? `<div class="plot">${esc(m.plot)}</div>` : ''}
          <div class="credits">
            ${m.director ? `<div>Directed by <b>${esc(m.director)}</b></div>` : ''}
            ${m.cast?.length ? `<div>Starring <b>${m.cast.map(esc).join(', ')}</b></div>` : ''}
          </div>
        </div>
      </div>
    </div>`;
  } else {
    body = `
    <div class="slide intro slide-enter">
      <div class="content">
        <div class="count">That's every pick!</div>
        <h1>Time to vote</h1>
        <div class="screen-sub">Grab your phones. Each person's movies get their own round.</div>
        <div><button class="btn big pulse" id="startVoting">Start voting →</button></div>
      </div>
    </div>`;
  }

  // Progress dots, with a gap between people.
  let dots = '';
  slides.forEach((s, i) => {
    if (s.type === 'intro' && i > 0) dots += '<i class="sep"></i>';
    dots += `<i data-i="${i}" class="${i === slide ? 'on' : ''}" title="${s.type}"></i>`;
  });

  app.innerHTML = `${body}
    <div class="slide-nav">
      <button class="btn ghost small" id="prev" ${slide === 0 ? 'disabled' : ''}>← Back</button>
      <div class="dots">${dots}</div>
      <button class="btn small" id="next" ${slide === slides.length - 1 ? 'disabled' : ''}>Next →</button>
    </div>`;
  $('#prev').onclick = () => act('showcaseNav', { dir: -1 });
  $('#next').onclick = () => act('showcaseNav', { dir: 1 });
  $$('.dots i[data-i]').forEach((d) => { d.onclick = () => act('gotoSlide', { slide: Number(d.dataset.i) }); });
  if ($('#startVoting')) $('#startVoting').onclick = () => act('startVoting');
}

// ---------------------------------------------------------------- voting

function renderVoting() {
  const v = S.voting;
  const owner = player(v.ownerId);
  const movies = owner.movies;
  const result = S.results[owner.id];
  const revealed = v.revealed && result;
  const allIn = v.eligible.every((id) => v.voted.includes(id));
  const isLast = v.round + 1 >= v.totalRounds;
  const roundKey = `${S.id}:${v.round}`;
  const firstReveal = revealed && anim.revealShown !== roundKey;

  const title = (k) => movies.find((m) => m.key === k)?.title || '?';

  const cards = movies.map((m) => {
    let cls = '';
    let extra = '';
    if (revealed) {
      const veto = result.vetoed.find((x) => x.movieKey === m.key);
      if (veto && !veto.overruled) {
        cls = 'vetoed';
        const who = veto.by.length ? veto.by.map((id) => player(id)?.name || '?').join(' & ') : (veto.count > 1 ? `×${veto.count}` : 'anonymous');
        extra += `<div class="stamp" style="animation-delay:${0.3 + Math.random() * 0.5}s">VETOED<small>${esc(who)}</small></div>`;
      }
      if (m.key === result.winner) { cls = 'winner'; extra += '<div class="crown">👑</div>'; } else if (!cls) cls = 'out';
    }
    return `<div class="vote-movie ${cls}">${extra}${posterImg(m)}<div class="t">${esc(m.title)}</div><div class="y">${esc(m.year || '')}</div></div>`;
  }).join('');

  let lower = '';
  if (!revealed) {
    lower = `<div class="voters">${v.eligible.map((id) => {
      const p = player(id);
      return p ? `<span class="chip ${v.voted.includes(id) ? 'ok' : ''}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</span>` : '';
    }).join('')}</div>
    ${!S.settings.allowSelfVote ? `<div class="center muted" style="margin-top:12px">${esc(owner.name)} sits this round out.</div>` : ''}`;
  } else {
    const rounds = result.rounds.map((r, i) => {
      const lines = Object.entries(r.counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => {
        const c = k === r.eliminated ? 'elim' : (i === result.rounds.length - 1 && k === result.winner ? 'win' : '');
        return `<div class="line ${c}"><span>${esc(title(k))}</span><b>${n}</b></div>`;
      }).join('');
      return `<div class="round-card fade-up" style="animation-delay:${0.8 + i * 0.4}s"><h4>Round ${i + 1}${r.coinFlip ? ' · tie → coin flip' : ''}</h4>${lines}</div>`;
    }).join('');
    const notes = [];
    if (result.vetoOverload) notes.push('Everything got vetoed, so the least-vetoed movie survives!');
    if (!result.voterCount) notes.push('No votes came in, so this one was picked at random.');
    lower = `<div class="center muted" style="margin-top:10px">${result.voterCount} vote${result.voterCount === 1 ? '' : 's'} · first choices counted, lowest knocked out until something has a majority</div>
      <div class="rounds">${rounds}</div>${notes.filter(Boolean).map((n) => `<div class="center gold" style="margin-top:10px">${esc(n)}</div>`).join('')}`;
  }

  app.innerHTML = `
  <section class="screen">
    <div class="vote-head">
      <div class="avatar" style="background:${owner.color}">${owner.emoji}</div>
      <div class="grow">
        <div class="muted" style="font-weight:700">ROUND ${v.round + 1} OF ${v.totalRounds}</div>
        <h1 class="screen-title">${esc(owner.name)}'s movies</h1>
      </div>
    </div>
    <div class="vote-movies">${cards}</div>
    ${lower}
    <div class="footer-actions">
      ${!revealed
    ? `<span class="muted">${v.voted.length} of ${v.eligible.length} voted · rank them on your phone</span>
         <button class="btn big ${allIn ? 'pulse' : ''}" id="reveal">Reveal the winner 🥁</button>`
    : `<button class="btn big" id="next">${isLast ? 'See the final lineup →' : `Next: ${esc(player(nextOwnerId())?.name || '')}'s movies →`}</button>`}
    </div>
  </section>`;

  if ($('#reveal')) {
    $('#reveal').onclick = () => {
      if (!allIn && !confirm(`Only ${v.voted.length} of ${v.eligible.length} have voted. Reveal anyway?`)) return;
      act('reveal');
    };
  }
  if ($('#next')) $('#next').onclick = () => act('nextRound');

  if (firstReveal) {
    anim.revealShown = roundKey;
    sfx.whoosh();
    setTimeout(() => { sfx.win(); confetti(120); }, 700);
  } else if (revealed) {
    // Re-render after the first reveal: skip the stamp animations.
    $$('.stamp, .crown, .round-card').forEach((el) => { el.style.animation = 'none'; });
  }
}

function nextOwnerId() {
  return S.voting.owners[S.voting.round + 1];
}

// ---------------------------------------------------------------- results

function lineupItem(w, watched = false) {
  const p = player(w.ownerId);
  return `<div class="lineup-item pop ${watched ? 'watched' : ''}">${posterImg(w.movie)}<div class="t">${esc(w.movie.title)}</div>
    <div class="by"><span class="avatar" style="background:${p?.color};width:26px;height:26px;font-size:14px">${p?.emoji || ''}</span>${esc(p?.name || '')}</div></div>`;
}

function renderResults() {
  app.innerHTML = `
  <section class="screen">
    <h1 class="screen-title center">The vacation lineup 🍿</h1>
    <div class="screen-sub center">${S.winners.length} movie${S.winners.length === 1 ? '' : 's'}, one from each person.</div>
    <div class="lineup">${S.winners.map((w, i) => lineupItem(w).replace('pop', `pop" style="animation-delay:${i * 0.15}s`)).join('')}</div>
    <div class="footer-actions"><button class="btn big pulse" id="go">What do we watch first? →</button></div>
  </section>`;
  $('#go').onclick = () => act('startFinale');
}

// ---------------------------------------------------------------- finale

function renderFinale() {
  const f = S.finale;
  const mode = S.settings.finaleMode;
  const items = f.remaining.map((id) => winnerOf(id)).filter(Boolean);

  // A new spin/pick arrived: animate it before showing the winner.
  const isNewSpin = anim.lastSpinId !== null && f.spinId !== anim.lastSpinId && f.current;
  if (anim.lastSpinId === null) anim.lastSpinId = f.spinId;

  const side = `
    <aside class="side">
      <h3>The lineup</h3>
      ${f.watched.map((id) => miniItem(winnerOf(id), true)).join('')}
      ${f.remaining.map((id) => miniItem(winnerOf(id), false)).join('')}
    </aside>`;

  let stage = '';
  if (!f.remaining.length) {
    stage = `<div class="center"><div style="font-size:120px">🎉</div><h1 class="screen-title">That's a wrap!</h1>
      <div class="screen-sub">You watched all ${f.watched.length} movies. Same time next vacation?</div>
      <div style="margin-top:3vh"><button class="btn" id="newGame">Start a new game</button></div></div>`;
  } else if (mode === 'wheel') {
    stage = `<div class="wheel-wrap"><div class="wheel-pointer">▼</div><canvas id="wheel" width="1000" height="1000"></canvas>
      <button class="wheel-hub" id="hub" title="Spin!">🍿</button></div>
      <div style="margin-top:3vh"><button class="btn big" id="spin">Spin the wheel!</button></div>`;
  } else if (mode === 'slots') {
    stage = `<div class="slots" id="slots"><div class="strip" id="strip"><div class="poster-fallback" style="font-size:80px">🎰</div></div></div>
      <div style="margin-top:4vh"><button class="btn big" id="spin">Pull the lever!</button></div>`;
  } else if (mode === 'cards') {
    stage = `<div class="screen-sub" style="margin-bottom:3vh">Pick a card, any card…</div>
      <div class="cards" id="cards">${items.map((_, i) => `<div class="flip" data-i="${i}"><div class="face back">🎬</div><div class="face front"></div></div>`).join('')}</div>`;
  } else {
    stage = ordersStage(f);
  }

  app.innerHTML = `
  <section class="screen">
    <div class="row">
      <h1 class="screen-title grow">What are we watching?</h1>
      <div class="seg" id="modes">${FINALE_MODES.map((m) => `<button data-mode="${m.id}" class="${mode === m.id ? 'on' : ''}">${m.icon} ${m.label}</button>`).join('')}</div>
    </div>
    <div class="finale" style="margin-top:2vh">
      <div class="stage" id="stage">${stage}</div>
      ${side}
    </div>
  </section>`;

  $$('#modes button').forEach((b) => { b.onclick = () => act('settings', { settings: { finaleMode: b.dataset.mode } }); });
  if ($('#newGame')) $('#newGame').onclick = () => { if (confirm('Start a brand-new game? This clears all players and picks.')) act('newGame'); };
  const doSpin = () => { sfx.unlock(); act('spin'); };
  if ($('#spin')) $('#spin').onclick = doSpin;
  if ($('#hub')) $('#hub').onclick = doSpin;
  $$('#cards .flip').forEach((c) => { c.onclick = () => { anim.cardIndex = Number(c.dataset.i); doSpin(); }; });
  bindOrders();

  const winner = f.current && winnerOf(f.current);
  const currentIdx = items.findIndex((w) => w.ownerId === f.current);

  if (mode === 'wheel' && $('#wheel')) drawWheel($('#wheel'), items, anim.wheelAngle);

  if (isNewSpin && winner) {
    anim.lastSpinId = f.spinId;
    anim.busy = true;
    const done = () => {
      anim.busy = false;
      sfx.win();
      confetti();
      showWinner(winner);
      render(); // catch up on anything that arrived mid-animation
    };
    if (mode === 'wheel') spinWheel($('#wheel'), items, currentIdx, done);
    else if (mode === 'slots') spinSlots(items, currentIdx, done);
    else if (mode === 'cards') flipCard(winner, done);
    else drumroll(done);
    return;
  }
  anim.lastSpinId = f.spinId;
  if (winner) {
    if (mode === 'cards') revealCardInstantly(winner);
    showWinner(winner);
  }
}

function miniItem(w, done) {
  if (!w) return '';
  const p = player(w.ownerId);
  return `<div class="mini ${done ? 'done' : ''}">${posterImg(w.movie)}<div><div class="t">${esc(w.movie.title)}</div><div class="muted" style="font-size:12px">${p?.emoji || ''} ${esc(p?.name || '')}</div></div></div>`;
}

function showWinner(w) {
  const m = w.movie;
  const p = player(w.ownerId);
  const pr = m.providers || {};
  const list = (arr) => arr.map((x) => `<span class="provider">${x.logo ? `<img src="${esc(x.logo)}" alt="">` : ''}${esc(x.name)}</span>`).join('');
  let where;
  if (pr.stream?.length) where = `<div class="providers">${list(pr.stream)}</div>`;
  else if (pr.rent?.length || pr.buy?.length) where = `<div class="muted" style="margin-bottom:8px">Not streaming on a subscription in ${esc(pr.region)}. Rent or buy:</div><div class="providers">${list(dedupe([...(pr.rent || []), ...(pr.buy || [])]).slice(0, 6))}</div>`;
  else if (pr.known) where = `<div class="muted">No streaming options found for ${esc(pr.region)}.</div>`;
  else where = '<div class="muted">Add a TMDB key in settings to see streaming services here.</div>';

  const overlay = h(`
  <div class="winner-overlay">
    <div class="inner">
      <div class="poster-col pop">${posterImg(m)}</div>
      <div>
        <div class="kicker">Now showing · ${p?.emoji || ''} ${esc(p?.name || '')}'s pick</div>
        <h1>${esc(m.title)}</h1>
        <div class="meta">${metaLine(m)}</div>
        ${m.plot ? `<div class="plot">${esc(m.plot)}</div>` : ''}
        <div class="watch-where">
          <h4>Where to watch</h4>
          ${where}
          ${pr.link ? `<div style="margin-top:10px;font-size:14px"><a href="${esc(pr.link)}" target="_blank" rel="noopener">More options on JustWatch ↗</a></div>` : ''}
        </div>
        <div class="row" style="margin-top:3vh">
          <button class="btn big" id="watched">✓ We watched it!</button>
          <button class="btn ghost" id="putBack">↩ Put it back</button>
        </div>
      </div>
    </div>
  </div>`);
  $('#app .screen').appendChild(overlay);
  $('#watched').onclick = () => act('markWatched');
  $('#putBack').onclick = () => act('putBack');
}

function dedupe(arr) {
  const seen = new Set();
  return arr.filter((x) => (seen.has(x.name) ? false : seen.add(x.name)));
}

// ----- wheel -----

const WHEEL_COLORS = ['#ffc94a', '#ff4d6d', '#5aa9ff', '#3ddc97', '#c77dff', '#ff9d2e', '#2ec4b6', '#f15bb5'];

function drawWheel(canvas, items, angle) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const r = W / 2;
  const n = Math.max(items.length, 1);
  const segA = (Math.PI * 2) / n;
  ctx.clearRect(0, 0, W, W);
  ctx.save();
  ctx.translate(r, r);
  ctx.rotate(angle);
  for (let i = 0; i < n; i++) {
    const start = -Math.PI / 2 + i * segA;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, start, start + segA);
    ctx.closePath();
    // Avoid two neighbours sharing a colour when n is odd.
    let color = WHEEL_COLORS[i % WHEEL_COLORS.length];
    if (i === n - 1 && n > 1 && n % WHEEL_COLORS.length === 1) color = WHEEL_COLORS[2];
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 4;
    ctx.stroke();

    if (!items[i]) continue;
    ctx.save();
    ctx.rotate(start + segA / 2);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1b1200';
    const label = items[i].movie.title;
    let size = n > 8 ? 34 : 44;
    ctx.font = `800 ${size}px Inter, system-ui, sans-serif`;
    const maxW = r * 0.62;
    let text = label;
    while (ctx.measureText(text).width > maxW && text.length > 4) text = `${text.slice(0, -2).trimEnd()}…`;
    ctx.fillText(text, r - 34, 0);
    const p = player(items[i].ownerId);
    if (p) {
      ctx.font = `600 ${Math.round(size * 0.6)}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(27,18,0,0.7)';
      ctx.fillText(`${p.emoji} ${p.name}`, r - 34, size * 0.85);
    }
    ctx.restore();
  }
  ctx.restore();
}

function spinWheel(canvas, items, idx, done) {
  const n = items.length;
  const segA = (Math.PI * 2) / n;
  const from = anim.wheelAngle;
  const jitter = (Math.random() - 0.5) * segA * 0.6;
  const wanted = -(idx + 0.5) * segA + jitter; // segment centre lands under the pointer
  const norm = (a) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const to = from + Math.PI * 2 * (6 + Math.floor(Math.random() * 3)) + norm(wanted - from);
  const dur = 6500;
  const t0 = performance.now();
  let lastSeg = null;
  const ease = (t) => 1 - Math.pow(1 - t, 4);
  sfx.unlock();
  function frame(now) {
    const t = Math.min(1, (now - t0) / dur);
    const a = from + (to - from) * ease(t);
    anim.wheelAngle = a;
    drawWheel(canvas, items, a);
    const s = Math.floor(norm(-a) / segA);
    if (s !== lastSeg) { if (lastSeg !== null) sfx.tick(); lastSeg = s; }
    if (t < 1) requestAnimationFrame(frame);
    else { anim.wheelAngle = norm(a); setTimeout(done, 600); }
  }
  requestAnimationFrame(frame);
}

// ----- slot reel -----

function spinSlots(items, idx, done) {
  const strip = $('#strip');
  const box = $('#slots');
  const H = box.getBoundingClientRect().height;
  const seq = [];
  for (let c = 0; c < 8; c++) items.forEach((w) => seq.push(w));
  seq.push(...items.slice(0, idx + 1));
  strip.innerHTML = seq.map((w) => posterImg(w.movie)).join('');
  $$('#strip > *').forEach((el) => { el.style.height = `${H}px`; });
  strip.style.transition = 'none';
  strip.style.transform = 'translateY(0)';
  sfx.whoosh();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    strip.style.transition = 'transform 5s cubic-bezier(.1,.75,.15,1)';
    strip.style.transform = `translateY(-${(seq.length - 1) * H}px)`;
  }));
  let ticks = 0;
  const ticker = setInterval(() => { sfx.tick(); if (++ticks > 40) clearInterval(ticker); }, 110);
  setTimeout(() => { clearInterval(ticker); done(); }, 5600);
}

// ----- mystery cards -----

function flipCard(winner, done) {
  const cards = $$('#cards .flip');
  const i = anim.cardIndex ?? Math.floor(Math.random() * cards.length);
  anim.cardIndex = null;
  const card = cards[Math.min(i, cards.length - 1)];
  $('.front', card).innerHTML = posterImg(winner.movie);
  $('#cards').classList.add('shuffling');
  sfx.whoosh();
  setTimeout(() => {
    $('#cards').classList.remove('shuffling');
    card.classList.add('flipped');
    setTimeout(done, 1400);
  }, 1600);
}

function revealCardInstantly(winner) {
  const card = $('#cards .flip');
  if (!card) return;
  $('.front', card).innerHTML = posterImg(winner.movie);
  card.classList.add('flipped');
}

// ----- shuffle orders -----

function ordersStage(f) {
  if (!f.orders.length) {
    return `<div class="center"><div style="font-size:100px">🔀</div>
      <div class="screen-sub">Shuffle up three random watch orders and vote with your cheers.</div>
      <div style="margin-top:3vh"><button class="btn big" id="gen">Shuffle 3 watch orders</button></div></div>`;
  }
  const cols = f.orders.map((o, i) => {
    const chosen = f.chosenOrder && f.chosenOrder.join() === o.join();
    return `<div class="order-col pop ${chosen ? 'chosen' : ''}" data-order="${i}" style="animation-delay:${i * 0.2}s">
      <h4>Order ${'ABC'[i]}${chosen ? ' ✓' : ''}</h4>
      ${o.map((id, j) => {
    const w = winnerOf(id);
    return w ? `<div class="line ${f.watched.includes(id) ? 'done' : ''}"><span class="n">${j + 1}</span>${posterImg(w.movie)}<span>${esc(w.movie.title)}</span></div>` : '';
  }).join('')}</div>`;
  }).join('');
  const next = f.chosenOrder && f.chosenOrder.find((id) => f.remaining.includes(id));
  return `<div class="orders">${cols}</div>
    <div class="row" style="margin-top:3vh">
      <button class="btn ghost" id="gen">↻ Reshuffle</button>
      ${f.chosenOrder ? `<button class="btn big" id="playNext" ${next ? '' : 'disabled'}>Play next: ${esc(winnerOf(next)?.movie.title || '')} ▶</button>` : '<span class="muted">Click an order to lock it in</span>'}
    </div>`;
}

function bindOrders() {
  if ($('#gen')) $('#gen').onclick = () => act('generateOrders');
  $$('[data-order]').forEach((c) => { c.onclick = () => act('chooseOrder', { index: Number(c.dataset.order) }); });
  if ($('#playNext')) $('#playNext').onclick = () => act('playNextInOrder');
}

function drumroll(done) {
  sfx.whoosh();
  setTimeout(done, 400);
}

// ---------------------------------------------------------------- host menu

function renderMenu() {
  const body = $('#menuBody');
  const phases = [['lobby', 'Lobby / picking'], ['showcase', 'Showcase'], ['voting', 'Voting (restart)'], ['results', 'Lineup'], ['finale', 'Watch order']];
  body.innerHTML = `
    <div class="group"><h4>Join link</h4><div id="menuJoin" class="muted">${joinInfo ? esc(joinInfo.url) : '…'}</div></div>
    <div class="group"><h4>Players (in presenting order)</h4>
      ${S.players.map((p, i) => `<div class="pl"><span class="avatar" style="background:${p.color};width:32px;height:32px;font-size:18px">${p.emoji}</span>
        <span class="grow">${esc(p.name)} <span class="muted">${p.submitted ? '· ✓ picks in' : ''}${p.vetoesLeft != null && S.phase === 'voting' ? ` · ${p.vetoesLeft} veto left` : ''}</span></span>
        <button class="btn ghost small" data-up="${p.id}" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn ghost small" data-down="${p.id}" ${i === S.players.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn ghost small" data-remove="${p.id}">✕</button></div>`).join('') || '<div class="muted">Nobody yet.</div>'}
    </div>
    <div class="group"><h4>Rules (change any time)</h4>
      <div class="setting" style="padding:6px 0"><span>Vetoes per person</span>${seg('vetoesPerPerson', S.settings.vetoesPerPerson, [0, 1, 2, 3])}</div>
      <div class="setting" style="padding:6px 0"><span>Anonymous vetoes</span>${toggle('anonymousVetoes', S.settings.anonymousVetoes)}</div>
      <div class="setting" style="padding:6px 0"><span>Vote for your own movies</span>${toggle('allowSelfVote', S.settings.allowSelfVote)}</div>
      <div class="setting" style="padding:6px 0"><span>TMDB key / region</span><button class="btn ghost small" data-goto="setup">Open setup</button></div>
    </div>
    <div class="group"><h4>Jump to</h4><div class="row wrap">
      ${phases.map(([ph, label]) => `<button class="btn ghost small" data-goto="${ph}">${label}</button>`).join('')}
    </div></div>
    <div class="group"><h4>Danger zone</h4><button class="btn danger small" id="reset">Start a brand-new game</button></div>`;
  bindSettings(body);
  $$('[data-up]', body).forEach((b) => { b.onclick = () => act('movePlayer', { playerId: b.dataset.up, dir: -1 }); });
  $$('[data-down]', body).forEach((b) => { b.onclick = () => act('movePlayer', { playerId: b.dataset.down, dir: 1 }); });
  $$('[data-remove]', body).forEach((b) => {
    b.onclick = () => { if (confirm(`Remove ${player(b.dataset.remove)?.name}?`)) act('removePlayer', { playerId: b.dataset.remove }); };
  });
  $$('[data-goto]', body).forEach((b) => {
    b.onclick = async () => {
      const ph = b.dataset.goto;
      if (ph === 'voting') await act('startVoting');
      else if (ph === 'finale') await act('startFinale');
      else if (ph === 'showcase') await act('startShowcase');
      else await act('setPhase', { phase: ph });
      $('#menu').close();
    };
  });
  $('#reset').onclick = () => { if (confirm('Start a brand-new game? This clears all players and picks.')) { act('newGame'); $('#menu').close(); } };
  getJoinInfo().then((i) => { if ($('#menuJoin')) $('#menuJoin').textContent = i.url; });
}

$('#menuBtn').onclick = () => { renderMenu(); $('#menu').showModal(); };
$('#menu [data-close]').onclick = () => $('#menu').close();

// ---------------------------------------------------------------- keyboard + fullscreen

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}
$('#fsBtn').onclick = toggleFullscreen;
document.addEventListener('fullscreenchange', () => document.body.classList.toggle('fullscreen', Boolean(document.fullscreenElement)));

document.addEventListener('keydown', (e) => {
  if (!S || $('#menu').open || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.key === 'f' || e.key === 'F') return toggleFullscreen();
  if (S.phase === 'showcase') {
    // Presentation clickers send PageDown/PageUp.
    if (['ArrowRight', ' ', 'PageDown', 'Enter'].includes(e.key)) { e.preventDefault(); act('showcaseNav', { dir: 1 }); }
    if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); act('showcaseNav', { dir: -1 }); }
  }
  if (S.phase === 'finale' && e.key === ' ' && !S.finale.current && !anim.busy && ['wheel', 'slots', 'cards'].includes(S.settings.finaleMode)) {
    e.preventDefault();
    sfx.unlock();
    act('spin');
  }
});
document.addEventListener('pointerdown', () => sfx.unlock(), { once: true });
