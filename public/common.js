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
  if (movie?.poster) return `<img class="${cls}" src="${esc(movie.poster)}" alt="${esc(movie.title)} poster" loading="lazy" referrerpolicy="no-referrer">`;
  return `<div class="poster-fallback">${esc(movie?.title || '?')}</div>`;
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
