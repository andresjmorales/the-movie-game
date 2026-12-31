/* global io, Sortable, $, $$, esc, h, toast, emit, runtime, posterImg, metaLine, confetti, unitOf, joinNames, avatars, pickedBy, lineupOrder, lineupText, shareText */
// The phone app.

const socket = io();
const app = $('#app');
const sheet = $('#sheet');

let S = null;
let me = null; // my player record
let lastSig = '';
let ballotDraft = null; // { roundKey, order: [keys], vetoes: Set, vetoing: choosing what to veto }
let infoFor = null; // whose movie the info sheet is showing
let editingVote = false;
let voteRound = null; // the round this phone last drew
let dragging = false;

const store = {
  // Secret that lets this phone back in as the same player.
  get token() { return localStorage.getItem('mg-token'); },
  set token(v) { if (v) localStorage.setItem('mg-token', v); else localStorage.removeItem('mg-token'); },
  get name() { return localStorage.getItem('mg-name') || ''; },
  set name(v) { localStorage.setItem('mg-name', v); },
  get draftKey() { return `mg-draft-${S?.id}-${me?.id}`; },
  // A group's draft is shared through the server; your own stays on this phone.
  draft() {
    if (pickUnit().members) return [...(pickUnit().draft || [])];
    try { return JSON.parse(localStorage.getItem(this.draftKey)) || []; } catch { return []; }
  },
  saveDraft(d) { if (!pickUnit().members) localStorage.setItem(this.draftKey, JSON.stringify(d)); },
  async setPick(slot, pick) {
    if (pickUnit().members) return emit(socket, 'player:draftPick', { slot, pick });
    const d = this.draft();
    d[slot] = pick;
    this.saveDraft(d);
    return { ok: true };
  },
};

socket.on('connect', async () => {
  const r = await emit(socket, 'player:hello', { token: store.token });
  if (r.ok && r.player) me = r.player;
  else if (r.ok) { me = null; store.token = null; }
  render(true);
});
socket.on('disconnect', () => toast('Reconnecting…', true));
socket.on('state', (s) => {
  S = s;
  if (me) {
    const mine = S.players.find((p) => p.id === me.id);
    if (!mine) { me = null; store.token = null; } // removed by host, or a new game
    else me = { ...me, ...mine };
  }
  render();
});

const mePublic = () => S.players.find((p) => p.id === me?.id);
const unit = (id) => unitOf(S, id);
const myGroup = () => S.groups.find((g) => g.id === mePublic()?.groupId);
const pickUnit = () => (S.settings.groupPicks && myGroup()) || mePublic();
const voteUnit = () => (S.settings.groupVotes && myGroup()) || mePublic();
// The other people in my group, as "Ben" or "Ben & Cat".
const partners = () => joinNames((myGroup()?.members || []).filter((id) => id !== me.id).map((id) => unit(id).name));

// Says who you're grouped with and what you do together.
function groupNote() {
  const { groupPicks, groupVotes } = S.settings;
  const who = partners();
  if (!who || (!groupPicks && !groupVotes)) return '';
  const what = groupPicks && groupVotes ? 'You pick movies and vote together. Any of your phones works, or just one.'
    : groupPicks ? 'You pick movies together, on any of your phones. When it\'s time to vote, everyone votes on their own phone.'
      : 'You each pick your own movies, then vote together with one shared ballot.';
  return `<div class="group-note"><span>👥</span><div><b>You're in a group with ${esc(who)}</b><br>${what}</div></div>`;
}

function renderMe() {
  const p = me && mePublic();
  $('#me').innerHTML = p ? `<span>${esc(p.name)}</span><span class="avatar" style="background:${p.color}">${p.emoji}</span>` : '';
}

// Only redraw when something this phone shows actually changed.
function viewSig() {
  if (!S) return 'none';
  if (!me) return JSON.stringify([S.phase, S.id, freeNames(), S.groups.map((g) => g.name), S.settings.groupPicks, S.settings.groupVotes]);
  const base = { phase: S.phase, me: me?.id, mine: mePublic(), group: myGroup(), gp: S.settings.groupPicks, gv: S.settings.groupVotes, vc: S.settings.voteCount, n: S.settings.moviesPerPerson };
  switch (S.phase) {
    case 'showcase': return JSON.stringify({ ...base, sc: S.showcase.slide });
    case 'voting': {
      const v = S.voting;
      const iVoted = Boolean(v.myBallot);
      return JSON.stringify({ ...base, r: v.round, rev: v.revealed, my: v.myBallot, el: v.canVote, voted: iVoted ? v.voted.length : 0, res: S.results[v.ownerId], editingVote, owner: unit(v.ownerId) });
    }
    case 'finale': return JSON.stringify({ ...base, f: S.finale, w: S.winners.length });
    default: return JSON.stringify({ ...base, players: S.players.length, w: S.winners, rv: S.reveal });
  }
}

function render(force = false) {
  renderMe();
  if (!S || dragging) return;
  if (infoFor && (S.phase !== 'voting' || S.voting.revealed || S.voting.ownerId !== infoFor)) closeSheet();
  const sig = viewSig();
  if (sig === lastSig && !force) return;
  lastSig = sig;

  if (!me) return renderJoin();
  if (!mePublic()) { lastSig = ''; return; } // our join hasn't reached the shared state yet
  const screens = { setup: renderWait, lobby: renderPicking, submit: renderPicking, showcase: renderShowcase, voting: renderVoting, results: renderLineup, finale: renderLineup };
  (screens[S.phase] || renderWait)();
}

// ---------------------------------------------------------------- join

function renderJoin() {
  if (S.phase === 'setup') {
    app.innerHTML = `<div class="screen center"><div class="big-emoji">🎬</div><h1>Almost ready</h1><p class="lead">The host is still setting up the game. This page will update by itself.</p></div>`;
    return;
  }
  const free = freeNames();
  const typed = $('#name')?.value ?? store.name; // keep half-typed text when the list changes
  const typing = document.activeElement?.id === 'name';
  app.innerHTML = `
  <div class="screen">
    <div class="big-emoji">🍿</div>
    <h1 class="center">Join the game</h1>
    ${free.length ? `
    <p class="lead center">Which one are you?</p>
    <div class="stack">
      ${free.map((p) => `<button class="who" data-who="${p.id}">${avatars(S, p)}
        <span class="grow"><b>${esc(p.name)}</b>${p.with ? `<small>👥 In a group with ${esc(p.with)}</small>` : ''}</span></button>`).join('')}
    </div>
    <p class="lead center" style="margin-top:24px">Not on the list?</p>` : '<p class="lead center">What should we call you?</p>'}
    <form id="joinForm" class="stack">
      <input type="text" id="name" maxlength="20" placeholder="Your name" autocomplete="nickname" value="${esc(typed)}" required>
      <button class="btn ${free.length ? 'ghost' : 'big'} block" type="submit">I'm in!</button>
    </form>
  </div>`;
  if (typing) $('#name').focus();
  const join = async (name) => {
    const r = await emit(socket, 'player:join', { name });
    if (r.ok) {
      me = r.player;
      store.token = me.token;
      store.name = name;
      render(true);
    }
  };
  $$('[data-who]').forEach((b) => { b.onclick = () => join(unit(b.dataset.who).name); });
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('#name').value.trim();
    if (name) join(name);
  };
}

// Names the host added that no phone has picked yet.
function freeNames() {
  const { groupPicks, groupVotes } = S.settings;
  return S.players.filter((p) => !p.joined).map((p) => {
    const g = (groupPicks || groupVotes) && S.groups.find((x) => x.id === p.groupId);
    return { ...p, with: g ? joinNames(g.members.filter((id) => id !== p.id).map((id) => unit(id).name)) : '' };
  });
}

function renderWait() {
  app.innerHTML = `<div class="screen center"><div class="big-emoji">⏳</div><h1>Hang tight</h1><p class="lead">Watch the big screen!</p></div>`;
}

// ---------------------------------------------------------------- picking movies

function renderPicking() {
  const mine = pickUnit();
  const together = Boolean(mine.members) && Boolean(partners());
  const n = S.settings.moviesPerPerson;
  if (mine.submitted) {
    app.innerHTML = `
    <div class="screen">
      <div class="big-emoji">✅</div>
      <h1 class="center">You're locked in!</h1>
      <p class="lead center">Waiting for everyone else. Keep your picks secret until the showcase 🤫</p>
      ${groupNote()}
      <div class="stack">${mine.movies.map((m) => miniMovie(m)).join('')}</div>
      <div class="sticky-bottom"><button class="btn ghost block" id="edit">Change ${together ? 'our' : 'my'} picks</button></div>
    </div>`;
    $('#edit').onclick = async () => {
      store.saveDraft(mine.movies.map(pickFromMovie));
      await emit(socket, 'player:unsubmit');
    };
    return;
  }

  let draft = store.draft();
  if (!draft.length && mine.movies.length) draft = mine.movies.map(pickFromMovie);
  draft = draft.slice(0, n);
  while (draft.length < n) draft.push(null);
  store.saveDraft(draft);
  const filled = draft.filter(Boolean).length;

  app.innerHTML = `
  <div class="screen">
    <h1>Your ${together ? 'group\'s ' : ''}${n === 1 ? 'movie' : `${n} movies`}</h1>
    <p class="lead">Pick ${n === 1 ? 'a movie' : 'movies'} you'd love to watch together. You'll pitch ${n === 1 ? 'it' : 'them'} on the big screen!</p>
    ${groupNote()}
    <div class="stack">
      ${draft.map((d, i) => (d ? `
        <div class="slot filled" data-i="${i}">
          <div class="num">${i + 1}</div>
          <div class="thumb">${posterImg(d)}</div>
          <div class="grow"><div class="t">${esc(d.title)}</div><div class="muted">${esc(d.year || '')}</div>
            <div class="muted" style="font-size:13px;margin-top:6px">Tap to change</div></div>
          <button class="btn ghost small" data-remove="${i}" aria-label="Remove">✕</button>
        </div>` : `
        <div class="slot" data-i="${i}">
          <div class="num">${i + 1}</div><div class="plus">＋</div>
          <div class="grow muted" style="font-weight:700">Tap to search for a movie</div>
        </div>`)).join('')}
    </div>
    <div class="sticky-bottom">
      <button class="btn big block" id="submit" ${filled === n ? '' : 'disabled'}>${filled === n ? `Lock in ${together ? 'our' : 'my'} picks 🎬` : `${filled} of ${n} picked`}</button>
      ${mePublic().invited ? `<p class="center" style="margin:14px 0 0;font-size:14px"><a href="#" id="notMe">Not ${esc(mePublic().name)}? Pick another name</a></p>` : ''}
    </div>
  </div>`;
  if ($('#notMe')) {
    $('#notMe').onclick = async (e) => {
      e.preventDefault();
      if (!(await emit(socket, 'player:leave')).ok) return;
      me = null;
      store.token = null;
      render(true);
    };
  }

  $$('.slot').forEach((el) => { el.onclick = () => openSearch(Number(el.dataset.i)); });
  $$('[data-remove]').forEach((b) => {
    b.onclick = async (e) => {
      e.stopPropagation();
      await store.setPick(Number(b.dataset.remove), null);
      render(true);
    };
  });
  $('#submit').onclick = async () => {
    const btn = $('#submit');
    btn.disabled = true;
    btn.textContent = 'Loading movie details…';
    const r = await emit(socket, 'player:setMovies', { picks: store.draft().slice(0, n) });
    if (!r.ok) render(true);
    else { sfxPop(); }
  };
}

function pickFromMovie(m) { return { key: m.key, title: m.title, year: m.year, poster: m.poster }; }

function sfxPop() { if (navigator.vibrate) navigator.vibrate(30); }

function miniMovie(m, cls = '', extra = '') {
  return `<div class="mini-movie ${cls}"><div class="thumb">${posterImg(m)}</div>
    <div class="grow"><div class="t">${esc(m.title)}</div><div class="muted" style="font-size:14px">${metaLine(m)}</div>${extra}</div></div>`;
}

// ----- search sheet -----

let searchTimer;
let searchSeq = 0;

function closeSheet() { sheet.classList.add('hidden'); sheet.innerHTML = ''; infoFor = null; }

function openSearch(slot) {
  sheet.classList.remove('hidden');
  sheet.innerHTML = `
    <div class="sheet-head">
      <input type="search" id="q" placeholder="Search movies…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
      <button class="btn ghost small" id="cancel">Cancel</button>
    </div>
    <div class="sheet-body" id="results"><p class="muted center" style="margin-top:30px">Type part of a title. Tip: add the year to narrow it down, e.g. “jumanji 1995”.</p></div>`;
  const q = $('#q');
  q.focus();
  $('#cancel').onclick = closeSheet;
  q.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(q.value, slot), 280);
  };
  q.onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(searchTimer); runSearch(q.value, slot); q.blur(); } };
}

async function runSearch(text, slot) {
  const seq = ++searchSeq;
  const box = $('#results');
  if (!box) return;
  const query = text.trim();
  if (query.length < 2 && !/[^\x00-\x7f]/.test(query)) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="spinner"></div>';
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`).then((r) => r.json());
    if (seq !== searchSeq || !$('#results')) return;
    if (res.error) throw new Error(res.error);
    const { results } = res;
    if (!results.length) { box.innerHTML = '<p class="muted center" style="margin-top:30px">No matches. Try fewer words?</p>'; return; }
    box.innerHTML = results.map((r, i) => `
      <div class="result" data-i="${i}">
        <div class="thumb">${posterImg(r)}</div>
        <div class="grow"><div class="t">${esc(r.title)} <span class="y">${esc(r.year || '')}</span></div><div class="s">${esc(r.subtitle || '')}</div></div>
      </div>`).join('');
    $$('.result', box).forEach((el) => { el.onclick = () => openDetail(results[Number(el.dataset.i)], slot); });
  } catch (e) {
    if (seq === searchSeq && $('#results')) box.innerHTML = `<p class="muted center" style="margin-top:30px">${esc(e.message || 'Search failed')}</p>`;
  }
}

async function openDetail(result, slot) {
  const draft = store.draft();
  const dupe = draft.some((d, i) => d && d.key === result.key && i !== slot);
  $('.sheet-head').innerHTML = `<button class="btn ghost small" id="back">← Back</button><div class="grow"></div>`;
  $('#results').innerHTML = '<div class="spinner"></div>';
  $('#back').onclick = () => { openSearch(slot); };

  let movie;
  try {
    const r = await fetch(`/api/movie/${encodeURIComponent(result.key)}`);
    movie = await r.json();
    if (!r.ok) throw new Error(movie.error);
  } catch (e) {
    $('#results').innerHTML = `<p class="muted center">${esc(e.message || 'Could not load that movie.')}</p>`;
    return;
  }
  if (!$('#results')) return;
  const prior = draft[slot];
  let chosenPoster = prior?.key === movie.key && prior.poster ? prior.poster : movie.poster;

  $('#results').innerHTML = `
    <div class="detail-hero">
      <div class="poster-col" id="bigPoster">${posterImg({ ...movie, poster: chosenPoster })}</div>
      <div>
        <h2>${esc(movie.title)}</h2>
        <div class="detail-meta">${metaLine(movie)}</div>
        ${movie.director ? `<div class="muted" style="margin-top:8px;font-size:14px">Dir. ${esc(movie.director)}</div>` : ''}
        ${movie.cast?.length ? `<div class="muted" style="margin-top:4px;font-size:14px">${movie.cast.slice(0, 3).map(esc).join(', ')}</div>` : ''}
      </div>
    </div>
    ${movie.plot ? `<p class="detail-plot">${esc(movie.plot.length > 420 ? `${movie.plot.slice(0, 400)}…` : movie.plot)}</p>` : ''}
    ${movie.posters.length > 1 ? `
      <h3 style="font-family:var(--body);font-size:15px;margin:18px 0 6px;letter-spacing:0">Choose the poster for the big screen</h3>
      <div class="posters-pick">${movie.posters.map((p) => `<button data-p="${esc(p)}" class="${p === chosenPoster ? 'on' : ''}"><img class="poster" src="${esc(p.replace('/w500/', '/w185/'))}" loading="lazy" alt=""></button>`).join('')}</div>` : ''}
    <p style="margin-top:14px;font-size:14px"><a href="#" id="customPoster">Use a different poster image (paste a link)…</a></p>
    <div class="sticky-bottom">
      ${dupe ? '<p class="center" style="color:var(--red)">You already picked this one.</p>' : ''}
      <button class="btn big block" id="choose" ${dupe ? 'disabled' : ''}>Pick this movie</button>
    </div>`;

  $$('.posters-pick button').forEach((b) => {
    b.onclick = () => {
      chosenPoster = b.dataset.p;
      $$('.posters-pick button').forEach((x) => x.classList.toggle('on', x === b));
      $('#bigPoster').innerHTML = posterImg({ ...movie, poster: chosenPoster });
    };
  });
  $('#customPoster').onclick = async (e) => {
    e.preventDefault();
    const url = (prompt('Paste a link to a poster image (starts with https://). Tip: long-press an image in your browser and "Copy Image Address".') || '').trim();
    if (!url) return;
    if (!/^https:\/\//.test(url)) { toast('That link needs to start with https://', true); return; }
    const loads = await new Promise((resolve) => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = url;
    });
    if (!loads) { toast("That link doesn't open an image. Try another one.", true); return; }
    if (!$('#bigPoster')) return;
    chosenPoster = url;
    $$('.posters-pick button').forEach((x) => x.classList.remove('on'));
    $('#bigPoster').innerHTML = posterImg({ ...movie, poster: chosenPoster });
  };
  $('#choose').onclick = async () => {
    const r = await store.setPick(slot, { key: movie.key, title: movie.title, year: movie.year, poster: chosenPoster });
    if (!r.ok) return;
    closeSheet();
    sfxPop();
    render(true);
  };
}

// ---------------------------------------------------------------- showcase

function renderShowcase() {
  const { slides, slide } = S.showcase;
  const cur = slides[slide];
  const mine = cur.playerId === pickUnit().id;
  const p = cur.playerId && unit(cur.playerId);

  if (mine) {
    const m = cur.type === 'movie' ? p.movies[cur.index] : null;
    app.innerHTML = `
    <div class="screen">
      <h1>You're up! 🎤</h1>
      <p class="lead">${m ? `Pitch <b>${esc(m.title)}</b> to the family. Why should we watch it?` : 'Introduce your picks. Tap Next to reveal your first movie.'}</p>
      ${m ? `${miniMovie(m)}${m.plot ? `<p class="detail-plot">${esc(m.plot)}</p>` : ''}` : ''}
      ${m?.trailer ? '<button class="btn ghost block" id="trailer" style="margin-top:16px">▶ Play or stop the trailer on the TV</button>' : ''}
      <div class="sticky-bottom present-btns">
        <button class="btn ghost" id="prev">←</button>
        <button class="btn" id="next">Next →</button>
      </div>
    </div>`;
    $('#prev').onclick = () => emit(socket, 'player:showcaseNav', { dir: -1 });
    $('#next').onclick = () => emit(socket, 'player:showcaseNav', { dir: 1 });
    if ($('#trailer')) $('#trailer').onclick = () => emit(socket, 'player:trailer');
    return;
  }
  let body;
  if (cur.type === 'end') body = '<div class="big-emoji">🗳️</div><h1 class="center">Voting starts soon</h1>';
  else if (cur.type === 'intro') body = `<div class="big-emoji">${p.emoji}</div><h1 class="center">${esc(p.name)} ${p.members?.length > 1 ? 'are' : 'is'} up!</h1><p class="lead center">Eyes on the big screen 👀</p>`;
  else body = `<p class="lead">${esc(p.name)} ${p.members?.length > 1 ? 'are' : 'is'} pitching:</p>${miniMovie(p.movies[cur.index])}`;
  app.innerHTML = `<div class="screen">${body}</div>`;
}

// ---------------------------------------------------------------- voting

// A reminder of what a movie is about, while voting.
function openInfo(m) {
  infoFor = S.voting.ownerId;
  sheet.classList.remove('hidden');
  sheet.innerHTML = `
    <div class="sheet-head"><button class="btn ghost small" id="back">← Back to voting</button></div>
    <div class="sheet-body">
      <div class="detail-hero">
        <div class="poster-col">${posterImg(m)}</div>
        <div>
          <h2>${esc(m.title)}</h2>
          <div class="detail-meta">${metaLine(m)}</div>
          ${m.director ? `<div class="muted" style="margin-top:8px;font-size:14px">Dir. ${esc(m.director)}</div>` : ''}
        </div>
      </div>
      ${m.tagline ? `<p class="detail-plot"><i>“${esc(m.tagline)}”</i></p>` : ''}
      <p class="detail-plot">${esc(m.plot || 'No description for this one.')}</p>
      ${m.cast?.length ? `<p class="muted" style="margin-top:14px;font-size:14px;line-height:1.5">Starring ${m.cast.map(esc).join(', ')}</p>` : ''}
    </div>`;
  $('#back').onclick = closeSheet;
}

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sharedVoteNote(v, owner) {
  const { members } = voteUnit();
  const sitsOut = !S.settings.allowSelfVote && members.includes(owner.id);
  const others = members.filter((id) => id !== me.id && !(sitsOut && id === owner.id)).map((id) => unit(id).name);
  const phones = members.filter((id) => v.canVote.includes(id)).length;
  const text = [
    sitsOut ? `<b>${esc(owner.name)} sits this one out.</b>` : '',
    others.length ? `<b>One vote for you and ${esc(joinNames(others))}.</b> Decide together, then send it from ${phones > 1 ? 'any of your phones' : 'this phone'}.` : "You cast your group's vote.",
  ].filter(Boolean).join(' ');
  return `<div class="group-note"><span>👥</span><div>${text}</div></div>`;
}

function renderVoting() {
  const v = S.voting;
  const owner = unit(v.ownerId);
  const mine = mePublic();
  const ours = owner.members?.length > 1; // the movies being voted on are my group's, if they're mine
  const shared = voteUnit().members?.length > 1;
  const movies = owner.movies;
  const roundKey = `${S.id}:${v.ownerId}`;
  if (voteRound !== roundKey) { voteRound = roundKey; editingVote = false; ballotDraft = null; }

  if (v.revealed && !S.results[owner.id]) {
    app.innerHTML = '<div class="screen center"><div class="big-emoji">🤫</div><h1>Votes locked in!</h1><p class="lead">All the winners get revealed at the end.</p></div>';
    return;
  }
  if (v.revealed) {
    const res = S.results[owner.id];
    const win = movies.find((m) => m.key === res?.winner);
    app.innerHTML = `<div class="screen center"><div class="big-emoji">🏆</div><p class="lead">${esc(owner.name)}'s movie is…</p>
      <h1>${esc(win?.title || '?')}</h1><p class="lead">Look at the big screen!</p></div>`;
    if (owner.id === pickUnit().id && win) confetti(80);
    return;
  }

  if (!v.canVote.includes(me.id)) {
    const standIns = shared ? voteUnit().members.filter((id) => v.canVote.includes(id)).map((id) => unit(id).name) : [];
    app.innerHTML = `
    <div class="screen">
      <div class="big-emoji">😎</div>
      <h1 class="center">Your ${ours ? 'group\'s ' : ''}movies are up!</h1>
      <p class="lead center">Sit back while everyone ranks your picks. No lobbying… or maybe a little.</p>
      ${standIns.length ? `<div class="group-note"><span>👥</span><div><b>${esc(joinNames(standIns))}</b> can send in your group's vote this round.</div></div>` : ''}
      <div class="stack">${movies.map((m) => miniMovie(m)).join('')}</div>
    </div>`;
    return;
  }

  if (v.myBallot && !editingVote) {
    app.innerHTML = `
    <div class="screen">
      <div class="big-emoji">🗳️</div>
      <h1 class="center">Vote in!</h1>
      <p class="lead center">${shared ? `${v.myBallot.by === me.id ? 'You' : esc(unit(v.myBallot.by)?.name || 'Your group')} sent this in for your group. ` : ''}${v.voted.length} of ${v.eligible.length} votes are in.</p>
      <div class="stack">${v.myBallot.ranking.map((k, i) => {
    const m = movies.find((x) => x.key === k);
    const vetoed = v.myBallot.vetoes.includes(k);
    return miniMovie(m, '', `<div style="font-weight:800;color:${vetoed ? 'var(--red)' : 'var(--gold)'}">${vetoed ? '🚫 Vetoed' : `#${i + 1}`}</div>`);
  }).join('')}</div>
      <div class="sticky-bottom"><button class="btn ghost block" id="change">Change ${shared ? 'our' : 'my'} vote</button></div>
    </div>`;
    $('#change').onclick = () => { editingVote = true; ballotDraft = null; render(true); };
    return;
  }

  // Build or restore the ballot being edited.
  if (!ballotDraft || ballotDraft.roundKey !== roundKey) {
    ballotDraft = v.myBallot
      ? { roundKey, order: [...v.myBallot.ranking], vetoes: new Set(v.myBallot.vetoes), vetoing: false }
      // Random starting order, so not dragging anything doesn't favor the presenter's first movie.
      : { roundKey, order: shuffled(movies.map((m) => m.key)), vetoes: new Set(), vetoing: false };
  }
  const prevVetoes = v.myBallot ? v.myBallot.vetoes.length : 0;
  const vetoBudget = (mine.vetoesLeft ?? 0) + prevVetoes;
  const vetoLeft = vetoBudget - ballotDraft.vetoes.size;
  if (vetoLeft <= 0) ballotDraft.vetoing = false;
  const { vetoing } = ballotDraft;

  app.innerHTML = `
  <div class="screen">
    <h2>Rank ${esc(owner.name)}'s movies</h2>
    <p class="lead" style="margin-bottom:10px">Drag to reorder: the one you most want to watch on top.${S.settings.voteCount === 'points' ? ' Higher spots earn more points.' : ''}</p>
    ${shared ? sharedVoteNote(v, owner) : ''}
    <div class="labels"><span>Most want ↑</span></div>
    <div class="rank-list ${movies.length > 3 ? 'compact' : ''} ${vetoing ? 'vetoing' : ''}" id="rank">
      ${ballotDraft.order.map((k, i) => {
    const m = movies.find((x) => x.key === k);
    const vetoed = ballotDraft.vetoes.has(k);
    return `<div class="rank-item ${vetoed ? 'vetoed' : ''}" data-key="${esc(k)}">
          <div class="n">${i + 1}</div>
          <div class="thumb">${posterImg(m)}</div>
          <div class="grow"><div class="t">${esc(m.title)}</div><div class="muted" style="font-size:13px">${vetoed ? '🚫 Vetoed' : esc(m.year || '')}</div></div>
          ${vetoed ? `<button class="row-btn undo" data-undo="${esc(k)}">Undo</button>`
    : vetoing ? `<button class="row-btn" aria-label="Veto ${esc(m.title)}">🚫</button>` : ''}
          ${vetoing ? '' : `<button class="row-btn info" aria-label="About ${esc(m.title)}"></button><div class="grip">⠿</div>`}
        </div>`;
  }).join('')}
    </div>
    <div class="labels"><span>Least want ↓</span></div>
    <div class="sticky-bottom ${vetoing ? 'solid' : ''}">
      ${vetoing ? `
      <div class="veto-line"><b>Tap the movie you want to veto.</b><br>It can't win. ${S.settings.anonymousVetoes ? 'Nobody will see it was you.' : 'Everyone will see it was you.'}</div>
      <button class="btn ghost block" id="vetoMode" style="margin-top:10px">Cancel</button>` : `
      <button class="btn big block" id="vote">Submit ${shared ? 'our' : 'my'} vote</button>
      ${editingVote ? '<button class="btn ghost block" id="cancelEdit" style="margin-top:10px">Keep the old vote</button>' : ''}
      ${vetoLeft > 0 ? `<div class="veto-line"><button class="link-btn" id="vetoMode">Use a veto</button> · ${vetoLeft} left for the whole game</div>` : ''}`}
    </div>
  </div>`;

  Sortable.create($('#rank'), {
    animation: 160,
    ghostClass: 'sortable-ghost',
    chosenClass: 'sortable-chosen',
    disabled: vetoing,
    filter: '.row-btn',
    preventOnFilter: false,
    onStart: () => { dragging = true; },
    onEnd: () => {
      dragging = false;
      ballotDraft.order = $$('#rank .rank-item').map((el) => el.dataset.key);
      $$('#rank .rank-item .n').forEach((n, i) => { n.textContent = i + 1; });
      if (navigator.vibrate) navigator.vibrate(15);
      render(); // catch up on anything that arrived mid-drag
    },
  });
  // Tapping a movie shows what it's about, or vetoes it after "Use a veto".
  $$('#rank .rank-item').forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.key;
      if (!vetoing) { openInfo(movies.find((m) => m.key === k)); return; }
      if (ballotDraft.vetoes.has(k)) return;
      if (ballotDraft.vetoes.size + 1 >= movies.length) toast('Heads up: if every movie gets vetoed, the least-vetoed one survives.');
      ballotDraft.vetoes.add(k);
      ballotDraft.vetoing = false;
      render(true);
    };
  });
  $$('[data-undo]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      ballotDraft.vetoes.delete(b.dataset.undo);
      render(true);
    };
  });
  if ($('#vetoMode')) $('#vetoMode').onclick = () => { ballotDraft.vetoing = !vetoing; render(true); };
  if ($('#vote')) $('#vote').onclick = async () => {
    const r = await emit(socket, 'player:ballot', { ranking: ballotDraft.order, vetoes: [...ballotDraft.vetoes] });
    if (r.ok) { editingVote = false; sfxPop(); render(true); }
    if (r.ok && S.settings.revealMode === 'end') toast('Vote saved! Winners are revealed at the end 🤫');
  };
  if ($('#cancelEdit')) $('#cancelEdit').onclick = () => { editingVote = false; ballotDraft = null; render(true); };
}

// ---------------------------------------------------------------- lineup / finale

function renderLineup() {
  const f = S.finale;
  const current = f?.current && S.winners.find((w) => w.ownerId === f.current);
  const order = lineupOrder(S);
  const allDone = f && !f.remaining.length;
  const bigReveal = S.phase === 'results' && S.reveal && S.reveal.step < S.reveal.owners.length;
  app.innerHTML = `
  <div class="screen">
    ${bigReveal ? '<div class="big-emoji">🥁</div><h1 class="center">The big reveal!</h1><p class="lead center">Eyes on the TV.</p>' : ''}
    ${f?.spinning && !current ? '<div class="big-emoji">🥁</div><h1 class="center">Drumroll…</h1><p class="lead center">Eyes on the TV.</p>' : ''}
    ${current ? `<p class="lead" style="margin-bottom:8px">Now showing</p>${miniMovie(current.movie, 'now')}` : ''}
    ${allDone ? '<div class="big-emoji">🎉</div><h1 class="center">That\'s a wrap!</h1>' : ''}
    ${order.length ? `<h2 style="margin-top:24px">${bigReveal ? 'Revealed so far' : 'The lineup'}</h2>` : ''}
    <div class="stack" style="margin-top:12px">
      ${order.map((id) => {
    const w = S.winners.find((x) => x.ownerId === id);
    if (!w) return '';
    const done = f?.watched.includes(id);
    return miniMovie(w.movie, done ? 'done' : '', `<div class="muted" style="font-size:13px;margin-top:4px">${unit(id)?.emoji || ''} ${esc(pickedBy(w, S))}${done ? ' · ✓ watched' : ''}</div>`);
  }).join('')}
    </div>
    ${order.length && !bigReveal ? '<button class="btn ghost block" id="share" style="margin-top:20px">📤 Share the lineup</button>' : ''}
  </div>`;
  if ($('#share')) $('#share').onclick = () => shareText(lineupText(S));
}
