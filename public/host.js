/* global io, $, $$, esc, h, toast, emit, runtime, posterImg, metaLine, confetti, sfx, unitOf, joinNames, avatars, pickedBy, lineupText, shareText */
// The big-screen host view.

const HOST_KEY = new URLSearchParams(location.search).get('key');
const socket = io();
const app = $('#app');

let S = null; // latest state from the server
let lastSig = '';
let joinInfo = null;
const anim = { lastSpinId: null, busy: false, cardIndex: null, wheelAngle: 0, revealShown: null, slide: null };

const act = (type, extra = {}) => emit(socket, 'host:action', { type, ...extra });
const unit = (id) => unitOf(S, id);
const plural = (u) => u.members?.length > 1;
const winnerOf = (ownerId) => S.winners.find((w) => w.ownerId === ownerId);

socket.on('connect', async () => {
  const r = await emit(socket, 'host:hello', { key: HOST_KEY });
  if (!r.ok) app.innerHTML = '<div class="screen center"><h1 class="screen-title">Host key missing</h1><p class="screen-sub">Open the link printed in the server console.</p></div>';
});
socket.on('disconnect', () => toast('Lost connection to the game server… retrying', true));
socket.on('state', (s) => { S = s; render(); });

const PHASE_LABELS = {
  setup: 'Setup', lobby: 'Joining & picking', submit: 'Picking movies', showcase: 'Showcase',
  voting: 'Voting', results: 'Results', finale: 'Watch order',
};

// Redrawing would throw away half-typed text, or the button under a mouse press.
let pressing = false;
const typing = () => Boolean(document.activeElement?.matches('input[type=text], input[type=password]'));
document.addEventListener('pointerdown', () => { pressing = true; });
for (const ev of ['pointerup', 'pointercancel']) {
  document.addEventListener(ev, () => setTimeout(() => { pressing = false; render(); }, 50));
}
document.addEventListener('focusout', () => setTimeout(render, 50));
window.addEventListener('blur', () => { pressing = false; });

function render() {
  if (!S) return;
  $$('.tmdb-status').forEach((el) => { el.innerHTML = tmdbStatusHtml(); });
  $('#phaseLabel').textContent = PHASE_LABELS[S.phase] || '';
  if (S.phase === 'finale' && anim.busy) return; // don't clobber a running animation
  if (typing() || pressing) return;
  // `shown` only matters to phones; redrawing for it would replay the winner's entrance.
  const sig = JSON.stringify(S, (k, v) => (k === 'shown' || k === 'spinning' ? undefined : v));
  if (sig === lastSig) return;
  lastSig = sig;
  if (trailer && trailer.on !== nowOn()) closeTrailer();
  if (S.phase !== 'showcase') anim.slide = null;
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

const COUNT_HINTS = {
  runoff: 'Ranked choice: a movie needs more than half the votes. Until one has it, last place is knocked out and its votes move to the next choice.',
  points: 'Points: with 3 movies, a first place is worth 3 points, second 2, third 1. The most points wins, so a movie everyone likes can beat a few people\'s favorite.',
};
function countSeg(st) {
  return `<div class="seg">${[['runoff', 'Ranked choice'], ['points', 'Points']].map(([v, l]) => `<button data-count="${v}" class="${st.voteCount === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}

function tmdbStatusHtml() {
  return {
    ok: '✅ TMDB connected.',
    checking: '⏳ Checking your TMDB key…',
    invalid: "❌ TMDB didn't accept that key. Using IMDb search + Wikipedia instead.",
    unreachable: "⚠️ Can't reach TMDB right now. Check the internet connection.",
  }[S.tmdbStatus] || 'Using IMDb search + Wikipedia.';
}

function tmdbInputs(st) {
  return `<div class="row">
        <input type="password" data-setting="tmdbKey" placeholder="TMDB API key or read access token" value="${esc(st.tmdbKey || '')}" autocomplete="off">
        <input type="text" data-setting="region" value="${esc(st.region)}" maxlength="2" style="width:80px;text-align:center" title="Streaming region (country code)">
      </div>
      <p><span class="tmdb-status">${tmdbStatusHtml()}</span> Streaming region: <b>${esc(st.region)}</b></p>`;
}

function settingsHtml(st, { locked = false } = {}) {
  return `
  <div class="settings">
    <div class="card setting">
      <div><h3>Movies per person</h3><p>How many movies everyone pitches.${locked ? ' (Locked: someone has locked in their picks.)' : ''}</p></div>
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
      <div><h3>Counting votes</h3><p>${COUNT_HINTS[st.voteCount] || ''}</p></div>
      ${countSeg(st)}
    </div>
    <div class="card setting col">
      <div><h3>Reveal winners</h3><p>Right after each person's vote, or keep them all secret for one big reveal at the end.</p></div>
      <div class="seg">${[['each', 'After each vote'], ['end', 'All at the end']].map(([v, l]) => `<button data-reveal="${v}" class="${st.revealMode === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <div class="card setting col">
      <div><h3>Watch-order reveal</h3><p>How the final watch order gets picked. You can switch later too.</p></div>
      <div class="finale-modes">${FINALE_MODES.map((m) => `<button data-finale="${m.id}" class="${st.finaleMode === m.id ? 'on' : ''}"><span>${m.icon}</span>${m.label}</button>`).join('')}</div>
    </div>
    <div class="card setting col">
      <div><h3>Movie data (optional)</h3>
        <p>Works without this. Paste a free <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">TMDB API key</a> for runtimes, genres, ratings, extra poster choices and where-to-stream info.</p></div>
      ${tmdbInputs(st)}
    </div>
    <div class="card setting col">
      <div><h3>Groups (optional)</h3><p>Put people together so they can share movies, a vote, or both. Add names here and they'll find them when they scan in, or do it later from the lobby.</p></div>
      ${groupsHtml()}
    </div>
  </div>`;
}

// ---------------------------------------------------------------- groups

let groupPick = new Set(); // people tapped to be put in a group
let refocusName = false;

function groupsHtml() {
  const groups = S.groups.filter((g) => g.members.length > 1);
  const loose = S.players.filter((p) => !groups.some((g) => g.id === p.groupId));
  groupPick = new Set([...groupPick].filter((id) => loose.some((p) => p.id === id)));
  const { groupPicks, groupVotes } = S.settings;
  const votesLocked = ['voting', 'results', 'finale'].includes(S.phase);
  const row = (name, label, hint, value, locked) => `<div class="setting"><div><b>${label}</b><p>${hint}</p></div>${locked ? `<span class="muted">${value ? 'On' : 'Off'}</span>` : toggle(name, value)}</div>`;
  return `<div class="groups">
    ${S.groupsLocked ? '<div class="muted">To change who is in a group, jump back to the lobby.</div>' : `
    <form class="row" data-add-player><input type="text" maxlength="20" placeholder="Add a name" autocomplete="off" aria-label="Add a name"><button class="btn small" type="submit">Add</button></form>`}
    ${groups.map((g) => `<div class="group-row">${avatars(S, g, { style: 'width:32px;height:32px;font-size:18px' })}<b class="grow">${esc(g.name)}</b>
      ${S.groupsLocked ? '' : `<button class="btn ghost small" data-ungroup="${g.id}">Split up</button>`}</div>`).join('')}
    ${loose.length && !S.groupsLocked ? `<div class="row wrap">${loose.map((p) => `<span class="pick ${groupPick.has(p.id) ? 'on' : ''}">
      <button data-pick="${p.id}" aria-pressed="${groupPick.has(p.id)}">${p.emoji} ${esc(p.name)}</button>${S.phase === 'setup' ? `<button data-remove="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button>` : ''}</span>`).join('')}</div>
    ${loose.length > 1 ? `<div class="row"><button class="btn small" data-make-group ${groupPick.size > 1 ? '' : 'disabled'}>👥 Make a group</button><span class="muted" style="font-size:13px">${groupPick.size > 1 ? '' : 'Tap two or more names first'}</span></div>` : ''}` : ''}
    ${row('groupPicks', 'Pick movies together', `Each group pitches one shared set of ${S.settings.moviesPerPerson}. Off: everyone picks their own.`, groupPicks, S.groupsLocked)}
    ${row('groupVotes', 'Vote together', 'Each group sends in one ballot, which counts as one vote. Off: everyone votes on their own.', groupVotes, votesLocked)}
  </div>`;
}

function bindGroups(root) {
  const redraw = () => { lastSig = ''; render(); };
  const form = $('[data-add-player]', root);
  if (form) {
    const input = $('input', form);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      const r = await act('addPlayer', { name });
      if (!r.ok) return;
      input.value = '';
      refocusName = true; // ready for the next name once the new one shows up
      input.blur();
    };
    if (refocusName && (root !== app || !$('#menu').open)) { refocusName = false; input.focus(); }
  }
  $$('[data-pick]', root).forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.pick;
      if (!groupPick.delete(id)) groupPick.add(id);
      redraw();
    };
  });
  $$('[data-make-group]', root).forEach((b) => {
    b.onclick = async () => {
      const playerIds = [...groupPick];
      if ((await act('makeGroup', { playerIds })).ok) groupPick.clear();
    };
  });
  $$('[data-ungroup]', root).forEach((b) => {
    b.onclick = () => {
      const g = unit(b.dataset.ungroup);
      if (S.settings.groupPicks && g.submitted && !confirm(`Split up ${g.name}? The picks they locked in together will be cleared.`)) return;
      act('breakGroup', { groupId: g.id });
    };
  });
  $$('[data-remove]', root).forEach((b) => {
    b.onclick = () => { if (confirm(`Remove ${unit(b.dataset.remove)?.name}?`)) act('removePlayer', { playerId: b.dataset.remove }); };
  });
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
    i.blur();
  }));
  $$('[data-finale]', root).forEach((b) => b.addEventListener('click', () => act('settings', { settings: { finaleMode: b.dataset.finale } })));
  $$('[data-count]', root).forEach((b) => b.addEventListener('click', () => act('settings', { settings: { voteCount: b.dataset.count } })));
  $$('[data-reveal]', root).forEach((b) => b.addEventListener('click', () => act('settings', { settings: { revealMode: b.dataset.reveal } })));
}

// ---------------------------------------------------------------- saved games

async function hostFetch(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'x-host-key': HOST_KEY, ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}

const SAVED_PHASES = { setup: 'Setting up', lobby: 'Picking movies', submit: 'Picking movies', showcase: 'Showcase', voting: 'Voting', results: 'Lineup ready', finale: 'Watching' };

function savedWhen(ts) {
  return new Date(ts).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Fills `box` with recent games (resume / download) and an import button.
async function fillSavedGames(box, { hideIfOnlyCurrent = false } = {}) {
  let data;
  try { data = await hostFetch('/api/games'); } catch { box.innerHTML = ''; return; }
  const others = data.games.filter((g) => g.id !== data.currentId);
  if (hideIfOnlyCurrent && !others.length) { box.innerHTML = ''; return; }
  box.innerHTML = `
    <div class="saved-list">
      ${data.games.map((g) => `
        <div class="saved">
          <div class="grow">
            <div class="saved-title">${esc(g.players.join(', ') || 'No players')}</div>
            <div class="muted saved-meta">${savedWhen(g.savedAt)} · ${SAVED_PHASES[g.phase] || g.phase}${g.winners ? ` · ${g.winners} winner${g.winners === 1 ? '' : 's'}` : ''}${g.watched ? ` · ${g.watched} watched` : ''}</div>
          </div>
          ${g.id === data.currentId ? '<span class="chip">Current game</span>' : `<button class="btn small" data-resume="${g.id}">Resume</button>`}
          <a class="btn ghost small" href="/api/games/${g.id}/export?key=${encodeURIComponent(HOST_KEY)}" download title="Download as a file">⬇</a>
        </div>`).join('') || '<div class="muted">No saved games yet. A game is saved as soon as someone joins.</div>'}
    </div>
    <div class="row" style="margin-top:10px">
      <label class="btn ghost small" style="cursor:pointer">⬆ Import a game file<input type="file" accept=".json,application/json" hidden></label>
      <span class="muted" style="font-size:13px">Games are kept on this laptop for ${data.keepDays} days.</span>
    </div>`;
  $$('[data-resume]', box).forEach((b) => {
    b.onclick = async () => {
      try {
        await hostFetch(`/api/games/${b.dataset.resume}/resume`, { method: 'POST' });
        toast('Game restored!');
        if ($('#menu').open) $('#menu').close();
      } catch (e) { toast(e.message, true); }
    };
  });
  $('input[type=file]', box).onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const body = JSON.parse(await file.text());
      await hostFetch('/api/games/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      toast('Game imported!');
      if ($('#menu').open) $('#menu').close();
    } catch (err) { toast(err instanceof SyntaxError ? "That file isn't a game save." : err.message, true); }
  };
}

function renderSetup() {
  app.innerHTML = `
  <section class="screen">
    <h1 class="screen-title">Tonight's game settings</h1>
    <div class="screen-sub">Pick the rules, then open the lobby and put this on the big screen.</div>
    ${settingsHtml(S.settings, { locked: S.moviesLocked })}
    <div id="recent" class="card" style="margin-top:18px"></div>
    <div class="footer-actions"><button class="btn big" id="open">Open the lobby →</button></div>
  </section>`;
  bindSettings(app);
  bindGroups(app);
  const recent = $('#recent');
  recent.classList.add('hidden');
  fillSavedGames(recent, { hideIfOnlyCurrent: true }).then(() => {
    if (!recent.innerHTML.trim()) return;
    recent.insertAdjacentHTML('afterbegin', '<h3 style="font-family:var(--body);font-size:19px;letter-spacing:0;margin-bottom:6px">Pick up a recent game</h3><p class="muted" style="margin:0 0 12px;font-size:14px">Jump straight back to the lineup and spinner without setting up again.</p>');
    recent.classList.remove('hidden');
  });
  $('#open').onclick = () => act('openLobby');
}

// ---------------------------------------------------------------- lobby

async function getJoinInfo() {
  // Refetch when the server's join link changed (e.g. the tunnel just came up or failed).
  if (!joinInfo || (S?.joinUrl && (joinInfo.url !== S.joinUrl || joinInfo.tunnel !== S.tunnel))) joinInfo = await fetch('/api/join-info').then((r) => r.json());
  return joinInfo;
}

function renderLobby() {
  const entrants = S.entrants.map(unit);
  const ready = entrants.filter((u) => u.submitted).length;
  const total = entrants.length;
  const n = S.settings.moviesPerPerson;
  app.innerHTML = `
  <section class="screen">
    <div class="lobby">
      <div>
        <div class="qr-card">
          <div id="qr" style="aspect-ratio:1;display:grid;place-items:center">Loading…</div>
          <div class="url" id="joinUrl"></div>
          <div class="hint" id="joinHint">Scan with your phone camera</div>
        </div>
      </div>
      <div>
        <h1 class="screen-title">Join the game!</h1>
        <div class="screen-sub">Scan the code, ${S.players.some((p) => !p.joined) ? 'find' : 'type'} your name, and pick <b class="gold">${n} movie${n > 1 ? 's' : ''}</b> you'd love to watch this trip.</div>
        ${total ? `<div class="players-grid">${entrants.map((p) => `
          <div class="player-tile pop ${p.submitted ? 'ready' : ''} ${p.joined ? '' : 'away'}">
            ${avatars(S, p)}
            <div><div class="name">${esc(p.name)}</div><div class="status">${p.submitted ? '✓ Picks locked in' : p.joined ? 'Picking movies…' : "Hasn't scanned in yet"}${votesWith(p)}</div></div>
          </div>`).join('')}</div>`
        : `<div class="empty-state"><span class="big">📱</span>Waiting for the first player…
            <div style="margin-top:24px"><button class="btn ghost small" id="openSaved">↩ Or pick up a recent game</button></div></div>`}
      </div>
    </div>
    <div class="footer-actions">
      ${S.players.length > 1 ? '<button class="btn ghost" id="groups">👥 Groups</button>' : ''}
      <span class="muted">${total ? `${ready} of ${total} ready` : ''}</span>
      <button class="btn big ${ready && ready === total ? 'pulse' : ''}" id="go" data-primary ${ready ? '' : 'disabled'}>Showtime! Present the picks →</button>
    </div>
  </section>`;
  getJoinInfo().then((info) => {
    if (!$('#qr')) return;
    if (info.tunnel === 'starting') {
      $('#qr').textContent = 'Getting the link ready…';
      $('#joinHint').textContent = 'The code appears here in a moment';
      return;
    }
    $('#qr').innerHTML = `<img src="${info.qr}" alt="QR code to join">`;
    $('#joinUrl').textContent = info.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    $('#joinHint').textContent = info.url.startsWith('https:')
      ? 'Scan with your phone camera · works on any Wi-Fi or mobile data'
      : `Scan with your phone camera · same Wi-Fi as this laptop${info.tunnel === 'slow' ? ' · public link still on its way…' : ''}`;
  }).catch(() => { $('#qr').textContent = 'Could not make QR code'; });
  if ($('#openSaved')) $('#openSaved').onclick = () => { renderMenu(); $('#menu').showModal(); };
  if ($('#groups')) $('#groups').onclick = () => { renderMenu(); $('#menu').showModal(); $('#menuGroups').scrollIntoView(); };
  $('#go').onclick = () => {
    if (ready < total && !confirm(`Only ${ready} of ${total} have locked in their picks. Start anyway? (The others can still vote.)`)) return;
    act('startShowcase');
  };
}

// For people who pick their own movies but vote with someone.
function votesWith(p) {
  const g = !p.members && S.settings.groupVotes && S.groups.find((x) => x.id === p.groupId);
  const others = g ? g.members.filter((id) => id !== p.id).map((id) => unit(id).name) : [];
  return others.length ? `<br>👥 Votes with ${esc(joinNames(others))}` : '';
}

// ---------------------------------------------------------------- showcase

function renderShowcase() {
  const { slides, slide } = S.showcase;
  // Slide in only when the slide changes, not when e.g. someone joins.
  const enter = anim.slide === slide ? '' : 'slide-enter';
  anim.slide = slide;
  const cur = slides[slide];
  const p = cur.playerId && unit(cur.playerId);
  let body = '';

  if (cur.type === 'intro') {
    body = `
    <div class="slide intro ${enter}">
      <div class="bg" style="background:${p.color}"></div>
      <div class="content">
        <div class="pop">${avatars(S, p)}</div>
        <div class="count">Up next</div>
        <h1>${esc(p.name)}'s picks</h1>
        <div class="peek">${p.movies.map((m) => posterImg(m)).join('')}</div>
      </div>
    </div>`;
  } else if (cur.type === 'movie') {
    const m = p.movies[cur.index];
    body = `
    <div class="slide movie ${enter}">
      <div class="bg" style="background-image:url('${esc(m.backdrop || m.poster || '')}')"></div>
      <div class="content">
        <div class="poster-col">${posterImg(m)}</div>
        <div class="info">
          <div class="row"><span class="presenter">${avatars(S, p)}${esc(p.name)}'s pick</span>
            <span class="count">${cur.index + 1} / ${p.movies.length}</span></div>
          <h1>${esc(m.title)}</h1>
          <div class="meta">${metaLine(m)}</div>
          ${m.tagline ? `<div class="tagline">“${esc(m.tagline)}”</div>` : ''}
          ${m.plot ? `<div class="plot">${esc(m.plot)}</div>` : ''}
          <div class="credits">
            ${m.director ? `<div>Directed by <b>${esc(m.director)}</b></div>` : ''}
            ${m.cast?.length ? `<div>Starring <b>${m.cast.map(esc).join(', ')}</b></div>` : ''}
          </div>
          ${trailerButton(m)}
        </div>
      </div>
    </div>`;
  } else {
    body = `
    <div class="slide intro ${enter}">
      <div class="content">
        <div class="count">That's every pick!</div>
        <h1>Time to vote</h1>
        <div class="screen-sub">Grab your phones. ${S.entrants.map(unit).some(plural) ? 'Each person or group' : 'Each person'}'s movies get their own round.</div>
        <div><button class="btn big pulse" id="startVoting" data-primary>Start voting →</button></div>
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
  bindTrailer();
  if ($('#startVoting')) $('#startVoting').onclick = () => act('startVoting');
}

// ---------------------------------------------------------------- trailers

let trailer = null; // { el, on }: the open player and the screen it belongs to

// The movie in the spotlight: the current slide, or the finale's winner.
function spotlight() {
  if (S.phase === 'showcase') {
    const cur = S.showcase.slides[S.showcase.slide];
    return cur.type === 'movie' ? unit(cur.playerId).movies[cur.index] : null;
  }
  return S.phase === 'finale' && !anim.busy ? winnerOf(S.finale.current)?.movie : null;
}
const nowOn = () => [S.id, S.phase, S.showcase?.slide, spotlight()?.key].join();

function trailerButton(m) {
  return `<div style="margin-top:2.5vh"><button class="btn ghost small" id="trailer">▶ ${m.trailer ? 'Play the trailer' : 'Find the trailer on YouTube ↗'}</button></div>`;
}
function bindTrailer() {
  if ($('#trailer')) $('#trailer').onclick = toggleTrailer;
}

function closeTrailer() {
  trailer?.el.remove();
  trailer = null;
}

function toggleTrailer() {
  if (trailer) return closeTrailer();
  const m = spotlight();
  if (!m) return;
  if (!m.trailer) {
    window.open(`https://www.youtube.com/results?search_query=${encodeURIComponent(`${m.title} ${m.year || ''} trailer`)}`, '_blank', 'noopener');
    return;
  }
  const el = h(`
  <div class="trailer">
    <iframe src="https://www.youtube-nocookie.com/embed/${esc(m.trailer)}?autoplay=1&rel=0" title="${esc(m.title)} trailer"
      allow="autoplay; encrypted-media; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
    <div class="row">
      <span class="grow muted">${esc(m.title)}</span>
      <a class="muted" href="https://www.youtube.com/watch?v=${esc(m.trailer)}" target="_blank" rel="noopener">Won't play? Open on YouTube ↗</a>
      <button class="btn small" id="closeTrailer">Close</button>
    </div>
  </div>`);
  document.body.appendChild(el);
  trailer = { el, on: nowOn() };
  $('#closeTrailer').onclick = closeTrailer;
}
socket.on('trailer', () => { if (S) toggleTrailer(); });

// ---------------------------------------------------------------- voting

function renderVoting() {
  const v = S.voting;
  const owner = unit(v.ownerId);
  const result = S.results[owner.id];
  const revealed = v.revealed && result;
  const atEnd = S.settings.revealMode === 'end';
  const allIn = v.eligible.every((id) => v.voted.includes(id));
  const isLast = v.round + 1 >= v.totalRounds;
  const nextName = esc(unit(v.owners[v.round + 1])?.name || '');

  let lower;
  let footer;
  if (revealed) {
    lower = revealDetails(owner, result);
    footer = `<button class="btn ghost" id="reopen">↩ Reopen voting</button>
      <button class="btn big" id="next" data-primary>${isLast ? 'See the final lineup →' : `Next: ${nextName}'s movies →`}</button>`;
  } else {
    lower = `<div class="voters">${v.eligible.map((id) => {
      const p = unit(id);
      return p ? `<span class="chip ${v.voted.includes(id) ? 'ok' : ''}"><span class="dot" style="background:${p.color}"></span>${esc(voterName(p, owner))}</span>` : '';
    }).join('')}</div>
    ${!S.settings.allowSelfVote ? `<div class="center muted" style="margin-top:12px">${esc(owner.name)} ${plural(owner) ? 'sit' : 'sits'} this round out.</div>` : ''}
    ${atEnd ? '<div class="center gold" style="margin-top:12px">🤫 Winners stay secret until the big reveal at the end</div>' : ''}`;
    anim.revealShown = null; // a reopened round gets its confetti again
    footer = `${v.round > 0 ? `<button class="btn ghost" id="reopen">↩ Back to ${esc(unit(v.owners[v.round - 1])?.name || '')}'s round</button>` : ''}
      <span class="muted">${v.voted.length} of ${v.eligible.length} voted · rank them on your phone</span>
      ${atEnd
    ? `<button class="btn big ${allIn ? 'pulse' : ''}" id="lock" data-primary>${isLast ? 'Lock in votes · on to the big reveal →' : `Lock in votes · next: ${nextName} →`}</button>`
    : `<button class="btn big ${allIn ? 'pulse' : ''}" id="reveal" data-primary>Reveal the winner 🥁</button>`}`;
  }

  app.innerHTML = `
  <section class="screen">
    ${revealHead(owner, `VOTE ${v.round + 1} OF ${v.totalRounds}`)}
    <div class="vote-movies ${revealed ? 'counted' : ''}">${revealCards(owner, revealed ? result : null)}</div>
    ${lower}
    <div class="footer-actions">${footer}</div>
  </section>`;

  const checkAll = (verb) => allIn || confirm(`Only ${v.voted.length} of ${v.eligible.length} have voted. ${verb} anyway?`);
  if ($('#reveal')) $('#reveal').onclick = () => { if (checkAll('Reveal')) act('reveal'); };
  if ($('#lock')) $('#lock').onclick = () => { if (checkAll('Lock in')) act('nextRound'); };
  if ($('#next')) $('#next').onclick = () => act('nextRound');
  bindReopen();
  if (revealed) celebrate(`${S.id}:vote:${v.round}`);
}

// A group that votes together, minus anyone sitting this round out.
function voterName(voter, owner) {
  if (!voter.members || S.settings.allowSelfVote) return voter.name;
  const own = owner.members || [owner.id];
  return joinNames(voter.members.filter((id) => !own.includes(id)).map((id) => unit(id).name));
}

function bindReopen() {
  if ($('#reopen')) $('#reopen').onclick = () => act('reopenRound');
}

function revealHead(owner, kicker) {
  return `<div class="vote-head">
      ${avatars(S, owner)}
      <div class="grow">
        <div class="muted" style="font-weight:700">${kicker}</div>
        <h1 class="screen-title">${esc(owner.name)}'s movies</h1>
      </div>
    </div>`;
}

// Posters for one person's round; with a result, adds veto stamps and the crown.
function revealCards(owner, result) {
  return owner.movies.map((m) => {
    let cls = '';
    let extra = '';
    if (result) {
      const veto = result.vetoed.find((x) => x.movieKey === m.key);
      if (veto && !veto.overruled) {
        cls = 'vetoed';
        const who = veto.by.length ? veto.by.map((id) => (unit(id) ? voterName(unit(id), owner) : '?')).join(' & ') : (veto.count > 1 ? `×${veto.count}` : 'anonymous');
        extra += `<div class="stamp" style="animation-delay:${0.3 + Math.random() * 0.5}s">VETOED<small>${esc(who)}</small></div>`;
      }
      if (m.key === result.winner) { cls = 'winner'; extra += '<div class="crown">👑</div>'; } else if (!cls) cls = 'out';
    }
    return `<div class="vote-movie ${cls}">${extra}${posterImg(m)}<div class="t">${esc(m.title)}</div><div class="y">${esc(m.year || '')}</div></div>`;
  }).join('');
}

// The vote count as steps in plain words: { heading, lines: [{ key, n, cls }], text }.
function countSteps(result, title) {
  // With two movies tied, the count ends in a step with only the winner in it. The tie says it all.
  const rounds = result.rounds.filter((r, i) => i === 0 || Object.keys(r.counts).length > 1);
  const out = [];
  return rounds.map((r, i) => {
    const last = i === rounds.length - 1;
    const keys = Object.keys(r.counts).sort((a, b) => r.counts[b] - r.counts[a]);
    const total = keys.reduce((sum, k) => sum + r.counts[k], 0);
    const heading = i === 0 ? 'First choices' : `${joinNames(out.map(title))} out, votes moved`;
    const win = title(result.winner);
    let text;
    if (keys.length === 1) text = `${win} was the only movie left, so it wins.`;
    else if (r.coinFlip) text = `A perfect tie! A coin flip picked ${win}.`;
    else if (last && r.eliminated) text = `A tie! ${win} was ranked higher overall, so it wins.`;
    else if (last) text = `${win} has ${r.counts[result.winner]} of ${total} votes. That's more than half, so it wins!`;
    else {
      const gone = r.eliminated;
      const tied = keys.filter((k) => k !== gone && r.counts[k] === r.counts[gone]);
      const why = !tied.length ? 'had the fewest votes'
        : tied.some((k) => result.borda[k] === result.borda[gone]) ? 'tied for last and lost a coin flip'
          : 'tied for last and was ranked lower overall';
      text = `Nobody has more than half. ${title(gone)} ${why}, so it's out.${r.counts[gone] ? ' Its votes go to those voters\' next choice.' : ''}`;
    }
    if (r.eliminated) out.push(r.eliminated);
    const cls = (k) => (last && k === result.winner ? 'win' : k === r.eliminated ? 'elim' : '');
    return { heading, text, lines: keys.map((k) => ({ key: k, n: r.counts[k], share: total ? r.counts[k] / total : 0, cls: cls(k) })) };
  });
}

// The points count as a single step, in the same shape as countSteps.
function pointSteps(result, title) {
  const keys = Object.keys(result.borda).sort((a, b) => result.borda[b] - result.borda[a] || (b === result.winner) - (a === result.winner));
  const n = keys.length;
  const win = title(result.winner);
  const scale = keys.map((k, i) => `${ordinal(i + 1)} place = ${n - i}`).join(', ');
  const why = {
    firsts: `A tie on points! ${win} had more first places, so it wins.`,
    flip: `A perfect tie! A coin flip picked ${win}.`,
  }[result.tie] || `${win} has the most points, so it wins!`;
  return [{
    heading: 'Points from everyone\'s rankings',
    text: n === 1 ? `${win} was the only movie left, so it wins.` : `${why} (${scale})`,
    lines: keys.map((k) => ({ key: k, n: result.borda[k], share: result.borda[k] / (n * result.voterCount), cls: k === result.winner ? 'win' : '' })),
  }];
}
const ordinal = (n) => `${n}${['st', 'nd', 'rd'][n - 1] || 'th'}`;

// How the winner won, under the posters.
function revealDetails(owner, result) {
  const title = (k) => owner.movies.find((m) => m.key === k)?.title || '?';
  if (!result.voterCount) return '<div class="center gold" style="margin-top:10px">No votes came in, so this one was picked at random.</div>';
  const cards = (result.method === 'points' ? pointSteps : countSteps)(result, title).map((s, i, all) => `
    <div class="round-card fade-up" style="animation-delay:${0.8 + i * 0.4}s">
      <h4>${all.length > 1 ? `${i + 1}. ` : ''}${esc(s.heading)}</h4>
      ${s.lines.map((l) => `<div class="line ${l.cls}"><i style="width:${l.share * 100}%"></i><span>${esc(title(l.key))}</span><b>${l.n}</b></div>`).join('')}
      <p>${esc(s.text)}</p>
    </div>`).join('');
  const notes = [];
  if (result.vetoOverload) notes.push('Everything got vetoed, so only the least-vetoed stayed in.');
  else if (result.vetoed.length) notes.push('Vetoed movies are out before counting, so everyone\'s other choices move up.');
  return `<div class="rounds">${cards}</div>${notes.map((n) => `<div class="center muted" style="margin-top:10px">${esc(n)}</div>`).join('')}`;
}

// Sound + confetti the first time a reveal is shown; no replays on redraw.
function celebrate(key) {
  if (anim.revealShown !== key) {
    anim.revealShown = key;
    sfx.whoosh();
    setTimeout(() => { sfx.win(); confetti(120); }, 700);
  } else {
    $$('.stamp, .crown, .round-card').forEach((el) => { el.style.animation = 'none'; });
  }
}

// ---------------------------------------------------------------- results

function lineupItem(w, watched = false) {
  return `<div class="lineup-item pop ${watched ? 'watched' : ''}">${posterImg(w.movie)}<div class="t">${esc(w.movie.title)}</div>
    <div class="by">${w.owners.map(unit).filter(Boolean).map((p) => `${avatars(S, p, { style: 'width:26px;height:26px;font-size:14px' })}${esc(p.name)}`).join(' & ')}</div></div>`;
}

function renderResults() {
  const { step, owners } = S.reveal;
  const n = owners.length;
  const atEnd = S.settings.revealMode === 'end';

  // "Reveal at the end": an intro card, then one person at a time.
  if (step < 0) {
    app.innerHTML = `
    <section class="screen" style="justify-content:center;text-align:center">
      <div style="font-size:110px">🥁</div>
      <h1 class="screen-title">The big reveal</h1>
      <div class="screen-sub">All the votes are in. Let's find out which movie ${owners.map(unit).some(plural) ? 'everyone' : 'each person'} gets!</div>
      <div style="margin-top:5vh"><button class="btn big pulse" id="fwd" data-primary>Reveal ${esc(unit(owners[0])?.name || '')}'s winner →</button></div>
      <div style="margin-top:2vh"><button class="btn ghost small" id="reopen">↩ Reopen the last vote</button></div>
    </section>`;
    bindReopen();
    $('#fwd').onclick = () => act('revealStep', { dir: 1 });
    return;
  }
  if (step < n) {
    const owner = unit(owners[step]);
    const result = S.results[owner.id];
    app.innerHTML = `
    <section class="screen">
      ${revealHead(owner, `THE BIG REVEAL · ${step + 1} OF ${n}`)}
      <div class="vote-movies ${result ? 'counted' : ''}">${revealCards(owner, result)}</div>
      ${result ? revealDetails(owner, result) : ''}
      <div class="footer-actions">
        <button class="btn ghost" id="back" data-back>← Back</button>
        <button class="btn big" id="fwd" data-primary>${step + 1 < n ? `Next: ${esc(unit(owners[step + 1])?.name || '')}'s winner →` : 'See the final lineup →'}</button>
      </div>
    </section>`;
    $('#back').onclick = () => act('revealStep', { dir: -1 });
    $('#fwd').onclick = () => act('revealStep', { dir: 1 });
    if (result) celebrate(`${S.id}:end:${step}`);
    return;
  }

  app.innerHTML = `
  <section class="screen">
    <h1 class="screen-title center">The vacation lineup 🍿</h1>
    <div class="screen-sub center">${S.winners.length} movie${S.winners.length === 1 ? '' : 's'}, ${S.winners.some((w) => w.owners.length > 1) ? 'and some of you had the same idea!' : S.winners.some((w) => plural(unit(w.ownerId))) ? 'one from each person or group.' : 'one from each person.'}</div>
    <div class="lineup">${S.winners.map((w, i) => lineupItem(w).replace('pop', `pop" style="animation-delay:${i * 0.15}s`)).join('')}</div>
    <div class="footer-actions">
      ${atEnd ? '<button class="btn ghost" id="back" data-back>← Back</button>' : '<button class="btn ghost" id="reopen">↩ Reopen the last vote</button>'}
      ${S.winners.length ? '<button class="btn ghost" id="copy">📋 Copy the lineup</button>' : ''}
      <button class="btn big pulse" id="go" data-primary>What do we watch first? →</button>
    </div>
  </section>`;
  if ($('#back')) $('#back').onclick = () => act('revealStep', { dir: -1 });
  bindReopen();
  if ($('#copy')) $('#copy').onclick = () => shareText(lineupText(S), { menu: false });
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
      <div style="margin-top:3vh"><button class="btn big" id="again">Play again with the same people</button></div></div>`;
  } else if (mode === 'wheel') {
    stage = `<div class="wheel-wrap"><div class="wheel-pointer">▼</div><canvas id="wheel" width="1000" height="1000"></canvas>
      <button class="wheel-hub" id="hub" title="Spin!">🍿</button></div>
      <div style="margin-top:3vh"><button class="btn big" id="spin" data-primary>Spin the wheel!</button></div>`;
  } else if (mode === 'slots') {
    stage = `<div class="slots" id="slots"><div class="strip" id="strip"><div class="poster-fallback" style="font-size:80px">🎰</div></div></div>
      <div style="margin-top:4vh"><button class="btn big" id="spin" data-primary>Pull the lever!</button></div>`;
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
  if ($('#again')) $('#again').onclick = playAgain;
  $$('[data-unwatch]').forEach((b) => { b.onclick = () => act('unwatch', { playerId: b.dataset.unwatch }); });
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

function playAgain() {
  if (confirm('Start a new game with the same people? Everyone picks new movies. This game stays in Saved games.')) act('newGame', { keepPlayers: true });
}

function miniItem(w, done) {
  if (!w) return '';
  return `<div class="mini ${done ? 'done' : ''}">${posterImg(w.movie)}<div class="grow"><div class="t">${esc(w.movie.title)}</div><div class="muted" style="font-size:12px">${unit(w.ownerId)?.emoji || ''} ${esc(w.owners.map((id) => unit(id)?.name || '?').join(' & '))}</div></div>
    ${done ? `<button class="btn ghost small undo" data-unwatch="${w.ownerId}" title="Not watched after all" aria-label="Not watched after all">↩</button>` : ''}</div>`;
}

function showWinner(w) {
  const m = w.movie;
  const p = unit(w.ownerId);
  const pr = m.providers || {};
  const list = (arr) => arr.map((x) => `<span class="provider">${x.logo ? `<img src="${esc(x.logo)}" alt="">` : ''}${esc(x.name)}</span>`).join('');
  let where;
  if (pr.stream?.length) where = `<div class="providers">${list(pr.stream)}</div>`;
  else if (pr.rent?.length || pr.buy?.length) where = `<div class="muted" style="margin-bottom:8px">Not streaming on a subscription in ${esc(pr.region)}. Rent or buy:</div><div class="providers">${list(dedupe([...(pr.rent || []), ...(pr.buy || [])]).slice(0, 6))}</div>`;
  else if (pr.known) where = `<div class="muted">No streaming options found for ${esc(pr.region)}.</div>`;
  else if (S.tmdbStatus === 'ok') where = '<div class="muted">No streaming info for this one.</div>';
  else where = '<div class="muted">Add a TMDB key in the host menu to see streaming services here.</div>';

  const overlay = h(`
  <div class="winner-overlay">
    <div class="inner">
      <div class="poster-col pop">${posterImg(m)}</div>
      <div>
        <div class="kicker">Now showing · ${p?.emoji || ''} ${esc(pickedBy(w, S))}</div>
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
        ${trailerButton(m)}
      </div>
    </div>
  </div>`);
  $('#app .screen').appendChild(overlay);
  $('#watched').onclick = () => act('markWatched');
  $('#putBack').onclick = () => act('putBack');
  bindTrailer();
  if (!S.finale.shown) act('spinShown', { spinId: S.finale.spinId }); // now phones may show it too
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
    const p = unit(items[i].ownerId);
    if (p) {
      ctx.font = `600 ${Math.round(size * 0.6)}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = 'rgba(27,18,0,0.7)';
      ctx.fillText(`${p.emoji} ${items[i].owners.map((id) => unit(id)?.name || '?').join(' & ')}`, r - 34, size * 0.85);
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
      <div style="margin-top:3vh"><button class="btn big" id="gen" data-primary>Shuffle 3 watch orders</button></div></div>`;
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
      ${f.chosenOrder ? `<button class="btn big" id="playNext" data-primary ${next ? '' : 'disabled'}>Play next: ${esc(winnerOf(next)?.movie.title || '')} ▶</button>` : '<span class="muted">Click an order to lock it in</span>'}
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
  const picker = (p) => (S.settings.groupPicks && unit(p.groupId)) || p;
  body.innerHTML = `
    <div class="group"><h4>Join link</h4><div id="menuJoin" class="muted">${joinInfo ? esc(joinInfo.url) : '…'}</div></div>
    <div class="group"><h4>Players (in presenting order)</h4>
      ${S.players.map((p) => `<div class="pl"><span class="avatar" style="background:${p.color};width:32px;height:32px;font-size:18px">${p.emoji}</span>
        <span class="grow">${esc(p.name)} <span class="muted">${picker(p).submitted ? '· ✓ picks in' : ''}${p.joined ? '' : " · hasn't scanned in yet"}${p.vetoesLeft != null && S.phase === 'voting' ? ` · ${p.vetoesLeft} veto left` : ''}</span></span>
        <button class="btn ghost small" data-up="${p.id}" ${picker(p).id === S.entrants[0] ? 'disabled' : ''}>↑</button>
        <button class="btn ghost small" data-down="${p.id}" ${picker(p).id === S.entrants.at(-1) ? 'disabled' : ''}>↓</button>
        <button class="btn ghost small" data-remove="${p.id}">✕</button></div>`).join('') || '<div class="muted">Nobody yet.</div>'}
    </div>
    <div class="group" id="menuGroups"><h4>Groups</h4>${groupsHtml()}</div>
    <div class="group"><h4>Rules (change any time)</h4>
      <div class="setting" style="padding:6px 0"><span>Movies per person</span>${S.moviesLocked ? `<span class="muted">${S.settings.moviesPerPerson} (locked: picks are in)</span>` : seg('moviesPerPerson', S.settings.moviesPerPerson, [1, 2, 3, 4, 5])}</div>
      <div class="setting" style="padding:6px 0"><span>Vetoes per person</span>${seg('vetoesPerPerson', S.settings.vetoesPerPerson, [0, 1, 2, 3])}</div>
      <div class="setting" style="padding:6px 0"><span>Anonymous vetoes</span>${toggle('anonymousVetoes', S.settings.anonymousVetoes)}</div>
      <div class="setting" style="padding:6px 0"><span>Vote for your own movies</span>${toggle('allowSelfVote', S.settings.allowSelfVote)}</div>
      <div class="setting" style="padding:6px 0"><span>Counting votes</span>${countSeg(S.settings)}</div>
      <div class="setting" style="padding:6px 0"><span>Reveal winners</span><div class="seg">${[['each', 'After each vote'], ['end', 'At the end']].map(([v, l]) => `<button data-reveal="${v}" class="${S.settings.revealMode === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    </div>
    <div class="group"><h4>Movie data: TMDB key and streaming region</h4>${tmdbInputs(S.settings)}</div>
    <div class="group"><h4>Jump to</h4><div class="row wrap">
      ${phases.map(([ph, label]) => `<button class="btn ghost small" data-goto="${ph}">${label}</button>`).join('')}
    </div></div>
    <div class="group"><h4>Saved games</h4><div id="menuSaved" class="muted">Loading…</div></div>
    <div class="group"><h4>New game</h4><div class="row wrap">
      <button class="btn small" id="menuAgain" ${S.players.length ? '' : 'disabled'}>Same people, new movies</button>
      <button class="btn danger small" id="reset">Start from scratch</button></div></div>`;
  bindSettings(body);
  bindGroups(body);
  $$('[data-up]', body).forEach((b) => { b.onclick = () => act('movePlayer', { playerId: b.dataset.up, dir: -1 }); });
  $$('[data-down]', body).forEach((b) => { b.onclick = () => act('movePlayer', { playerId: b.dataset.down, dir: 1 }); });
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
  $('#menuAgain').onclick = () => { playAgain(); $('#menu').close(); };
  $('#reset').onclick = () => { if (confirm('Start a brand-new game? This clears all players and picks.')) { act('newGame'); $('#menu').close(); } };
  getJoinInfo().then((i) => { if ($('#menuJoin')) $('#menuJoin').textContent = i.url; });
  fillSavedGames($('#menuSaved'));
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

// Presentation clickers send PageDown/PageUp. On every screen, "forward" presses the
// main button. "We watched it!" isn't one, so a stray click can't tick off a movie.
const FORWARD = ['ArrowRight', ' ', 'PageDown', 'Enter'];
const BACK = ['ArrowLeft', 'PageUp', 'Backspace'];

document.addEventListener('keydown', (e) => {
  if (!S || e.repeat || $('#menu').open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  if (e.key === 'f' || e.key === 'F') return toggleFullscreen();
  if (e.key === 't' || e.key === 'T') return toggleTrailer();
  if (e.key === 'Escape') return closeTrailer();
  const forward = FORWARD.includes(e.key);
  if (S.phase === 'setup' || (!forward && !BACK.includes(e.key))) return;
  // Let Space/Enter work normally on a button someone tabbed to.
  if (S.phase !== 'showcase' && [' ', 'Enter'].includes(e.key) && e.target.closest('#app button, #app a')) return;
  e.preventDefault();
  sfx.unlock();
  if (S.phase === 'showcase' && !(forward && $('#startVoting'))) return act('showcaseNav', { dir: forward ? 1 : -1 });
  if (S.phase === 'finale') {
    if (!forward || S.finale.current || anim.busy) return;
    if (S.settings.finaleMode === 'cards' && S.finale.remaining.length) return act('spin');
  }
  $(forward ? '[data-primary]:not([disabled])' : '[data-back]')?.click();
});
document.addEventListener('pointerdown', () => sfx.unlock(), { once: true });
