// Small helpers shared by the host screen and the phone app.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

let toastTimer;
function toast(msg, isError = false) {
  let el = $('#toast');
  if (!el) { el = h('<div id="toast" class="toast"></div>'); document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function emit(socket, event, payload = {}) {
  return new Promise((resolve) => {
    socket.timeout(20000).emit(event, payload, (err, res) => {
      if (err) { toast('Connection hiccup, try again.', true); return resolve({ ok: false }); }
      if (!res.ok && res.error) toast(res.error, true);
      resolve(res);
    });
  });
}

function runtime(min) {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h ${m ? `${m}m` : ''}`.trim() : `${m}m`;
}

function posterImg(movie, cls = 'poster') {
  if (movie?.poster) return `<img class="${cls}" src="${esc(movie.poster)}" alt="${esc(movie.title)} poster" data-title="${esc(movie.title)}" loading="lazy" referrerpolicy="no-referrer">`;
  return `<div class="poster-fallback">${esc(movie?.title || '?')}</div>`;
}

// A poster that won't load (a dead link, say) becomes a card with the title.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.title) return;
  const card = h(posterImg({ title: img.dataset.title }));
  card.style.cssText = img.style.cssText;
  img.replaceWith(card);
}, true);

// Movies and ballots belong to a "unit": one person, or a group that shares them.
function unitOf(S, id) {
  return S.players.find((p) => p.id === id) || S.groups.find((g) => g.id === id);
}

// ["Ann"] -> "Ann", then "Ann & Ben", then "Ann, Ben & Cat"
function joinNames(names) {
  return [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' & ');
}

// One avatar, or a group's avatars overlapping. `style` applies to each circle.
function avatars(S, unit, { cls = '', style = '' } = {}) {
  const people = unit.members ? unit.members.map((id) => unitOf(S, id)) : [unit];
  const circles = people.map((p) => `<span class="avatar ${cls}" style="background:${p.color};${style}">${p.emoji}</span>`).join('');
  return people.length > 1 ? `<span class="avatars">${circles}</span>` : circles;
}

// "Ana's pick", or "Ana & Ben's pick" when the same movie won for both.
function pickedBy(w, S) {
  return `${w.owners.map((id) => unitOf(S, id)?.name || '?').join(' & ')}'s pick`;
}

// Watched movies first, then the rest, in the chosen watch order if there is one.
function lineupOrder(S) {
  const f = S.finale;
  if (!f) return S.winners.map((w) => w.ownerId);
  const next = f.chosenOrder ? [...f.remaining].sort((a, b) => f.chosenOrder.indexOf(a) - f.chosenOrder.indexOf(b)) : f.remaining;
  return [...f.watched, ...next];
}

function lineupText(S) {
  const lines = lineupOrder(S).map((id) => S.winners.find((w) => w.ownerId === id)).filter(Boolean).map((w, i) => {
    const m = w.movie;
    const on = m.providers?.stream?.[0]?.name;
    return `${i + 1}. ${m.title}${m.year ? ` (${m.year})` : ''}, ${pickedBy(w, S)}${on ? `, on ${on}` : ''}${S.finale?.watched.includes(w.ownerId) ? ' ✓ watched' : ''}`;
  });
  return `🍿 Our movie lineup\n${lines.join('\n')}`;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* only allowed on https and localhost */ }
  const box = h('<textarea readonly style="position:fixed;top:0;opacity:0"></textarea>');
  box.value = text;
  document.body.appendChild(box);
  box.select();
  box.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy');
  box.remove();
  return ok;
}

// The phone's own share menu if it has one, otherwise the clipboard.
async function shareText(text, { menu = true } = {}) {
  if (menu && navigator.share) {
    try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  if (await copyText(text)) toast('Lineup copied! Paste it anywhere.');
  else toast("Couldn't copy the lineup.", true);
}

function metaLine(m) {
  return [m.certification, m.year, runtime(m.runtime), (m.genres || []).slice(0, 3).join(' / '), m.rating ? `★ ${m.rating}` : '']
    .filter(Boolean).map(esc).join('<span class="sep"> · </span>');
}

function confetti(n = 140) {
  const box = h('<div class="confetti"></div>');
  const colors = ['#ffc94a', '#ff4d6d', '#3ddc97', '#5aa9ff', '#c77dff', '#ffffff'];
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    p.style.left = `${Math.random() * 100}%`;
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = `${2.2 + Math.random() * 2.5}s`;
    p.style.animationDelay = `${Math.random() * 0.8}s`;
    p.style.transform = `rotate(${Math.random() * 360}deg)`;
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 6000);
}

// Tiny synthesized sound effects (no files needed).
const sfx = (() => {
  let ctx;
  const ac = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());
  function tone(freq, dur, type = 'square', vol = 0.05) {
    try {
      const c = ac();
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(vol, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
      o.connect(g).connect(c.destination);
      o.start(); o.stop(c.currentTime + dur);
    } catch { /* audio not available */ }
  }
  return {
    tick: () => tone(1400, 0.03, 'square', 0.03),
    win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.25, 'triangle', 0.08), i * 110)),
    whoosh: () => tone(220, 0.3, 'sawtooth', 0.02),
    unlock: () => { try { ac().resume(); } catch { /* ignore */ } },
  };
})();
