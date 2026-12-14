// Recent games, kept on the laptop's disk so a finished lineup can be brought
// back the next day (or exported to a file and imported elsewhere).

const fs = require('fs');
const path = require('path');

const KEEP_DAYS = Number(process.env.KEEP_DAYS) || 7;
const ID_RE = /^[0-9a-f-]{36}$/;

function createSaves(dataDir) {
  const dir = path.join(dataDir, 'games');
  fs.mkdirSync(dir, { recursive: true });
  const file = (id) => path.join(dir, `${id}.json`);

  function prune() {
    const cutoff = Date.now() - KEEP_DAYS * 24 * 3600e3;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const p = path.join(dir, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }

  return {
    keepDays: KEEP_DAYS,

    // Called on every change. Games nobody joined aren't worth keeping.
    archive(state) {
      if (!ID_RE.test(state.id) || !state.order?.length) return;
      fs.writeFile(file(state.id), JSON.stringify(state), () => {});
    },

    list() {
      prune();
      const out = [];
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        try {
          const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          const names = s.order.map((id) => s.players[id]?.name).filter(Boolean);
          out.push({
            id: s.id,
            savedAt: s.updatedAt || fs.statSync(path.join(dir, f)).mtimeMs,
            phase: s.phase,
            players: names,
            winners: Object.keys(s.results || {}).length,
            watched: s.finale?.watched?.length || 0,
          });
        } catch { /* skip unreadable files */ }
      }
      return out.sort((a, b) => b.savedAt - a.savedAt);
    },

    load(id) {
      if (!ID_RE.test(id)) return null;
      try { return JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { return null; }
    },
  };
}

// Checks that an uploaded file looks like one of our games.
function looksLikeGame(s) {
  return Boolean(
    s && typeof s === 'object' && ID_RE.test(s.id) && typeof s.phase === 'string'
    && s.players && typeof s.players === 'object' && Array.isArray(s.order) && s.settings && typeof s.settings === 'object',
  );
}

// Exports never include the TMDB key.
function forExport(state) {
  return { ...state, settings: { ...state.settings, tmdbKey: '' } };
}

module.exports = { createSaves, looksLikeGame, forExport };
