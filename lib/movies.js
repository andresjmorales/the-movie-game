// Movie lookups.
//
// With a free TMDB API key (themoviedb.org) we get full details: plot, runtime,
// cast, several poster choices and where-to-stream info. Without one we fall
// back to IMDb's public search suggestions (title, year, poster, stars) plus a
// Wikipedia summary for the plot.

const UA = 'TheMovieGame/1.0 (family movie night app)';
const TMDB = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p/';

const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fn();
  // `incomplete` results (a lookup failed along the way) are retried soon.
  cache.set(key, { value, expires: Date.now() + (value.incomplete ? 5e3 : ttlMs) });
  return value;
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} for ${url.split('?')[0]}`), { status: res.status });
  return res.json();
}

// ---------- TMDB ----------

function tmdbRequest(path, key, params = {}) {
  const url = new URL(TMDB + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = {};
  // v4 "read access tokens" are JWTs; v3 keys are short hex strings.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);
  return getJson(url.toString(), headers);
}

const tmdbImg = (path, size = 'w500') => (path ? `${TMDB_IMG}${size}${path}` : null);

async function tmdbSearch(q, key) {
  const data = await tmdbRequest('/search/movie', key, { query: q, include_adult: 'false' });
  return data.results.slice(0, 12).map((m) => ({
    key: `tmdb:${m.id}`,
    title: m.title,
    year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
    poster: tmdbImg(m.poster_path, 'w185'),
    subtitle: m.original_title !== m.title ? m.original_title : (m.overview || '').slice(0, 90),
  }));
}

// The YouTube id of the best trailer: official trailers first, then any trailer, then a teaser.
function pickTrailer(videos) {
  const score = (v) => (v.type === 'Trailer' ? 2 : 0) + (v.official ? 1 : 0);
  const best = (videos || [])
    .filter((v) => v.site === 'YouTube' && ['Trailer', 'Teaser'].includes(v.type) && /^[\w-]{6,20}$/.test(v.key))
    .sort((a, b) => score(b) - score(a))[0];
  return best ? best.key : null;
}

async function tmdbDetails(id, key, region) {
  const m = await tmdbRequest(`/movie/${id}`, key, {
    append_to_response: 'credits,images,release_dates,watch/providers,videos',
    include_image_language: 'en,null',
    include_video_language: 'en,null',
  });
  const posters = [];
  if (m.poster_path) posters.push(tmdbImg(m.poster_path));
  for (const p of (m.images?.posters || []).slice(0, 15)) {
    const url = tmdbImg(p.file_path);
    if (!posters.includes(url)) posters.push(url);
  }
  const backdrops = (m.images?.backdrops || []).slice(0, 3).map((b) => tmdbImg(b.file_path, 'w1280'));
  if (!backdrops.length && m.backdrop_path) backdrops.push(tmdbImg(m.backdrop_path, 'w1280'));

  const rel = (m.release_dates?.results || []).find((r) => r.iso_3166_1 === region)
    || (m.release_dates?.results || []).find((r) => r.iso_3166_1 === 'US');
  const certification = rel?.release_dates?.map((d) => d.certification).find(Boolean) || null;

  const crew = m.credits?.crew || [];
  return {
    key: `tmdb:${m.id}`,
    imdbId: m.imdb_id || null,
    title: m.title,
    year: m.release_date ? Number(m.release_date.slice(0, 4)) : null,
    tagline: m.tagline || '',
    plot: m.overview || '',
    runtime: m.runtime || null,
    genres: (m.genres || []).map((g) => g.name),
    rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null,
    ratingSource: 'TMDB',
    certification,
    director: crew.filter((c) => c.job === 'Director').map((c) => c.name).join(', '),
    cast: (m.credits?.cast || []).slice(0, 5).map((c) => c.name),
    poster: posters[0] || null,
    posters,
    backdrop: backdrops[0] || null,
    trailer: pickTrailer(m.videos?.results),
    providersByRegion: m['watch/providers']?.results || {},
  };
}

function shapeProviders(byRegion, region, title, year) {
  const r = byRegion?.[region] || {};
  const pick = (list) => (list || []).map((p) => ({ name: p.provider_name, logo: tmdbImg(p.logo_path, 'w92') }));
  const search = `https://www.justwatch.com/${region.toLowerCase()}/search?q=${encodeURIComponent(title)}`;
  return {
    region,
    stream: pick([...(r.flatrate || []), ...(r.free || []), ...(r.ads || [])]),
    rent: pick(r.rent),
    buy: pick(r.buy),
    link: r.link || search,
    known: Boolean(byRegion),
  };
}

// ---------- IMDb suggestions + Wikipedia fallback ----------

function imdbImg(url, width = 500) {
  if (!url) return null;
  return url.replace(/\._V1_.*\.jpg$/, `._V1_SX${width}.jpg`);
}

async function imdbSuggest(q) {
  // IMDb copes with accents, punctuation and other alphabets, so send it as typed.
  const clean = [...q.trim().toLowerCase().replace(/\s+/g, ' ')].slice(0, 60).join('');
  if (!clean) return [];
  const data = await getJson(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(clean)}.json?includeVideos=0`);
  return (data.d || []).filter((d) => d.id?.startsWith('tt') && ['movie', 'tvMovie', 'video'].includes(d.qid));
}

async function imdbSearch(q) {
  const results = await imdbSuggest(q);
  // Actual movies before DVD extras and other videos.
  results.sort((a, b) => (a.qid === 'video') - (b.qid === 'video'));
  return results.slice(0, 12).map((d) => ({
    key: `imdb:${d.id}`,
    title: d.l,
    year: d.y || null,
    poster: imdbImg(d.i?.imageUrl, 185),
    subtitle: d.s || '',
  }));
}

// Picks the article about this film, not the series, soundtrack or another year's version.
function bestWikiPage(titles, title, year) {
  const plain = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const score = (t) => {
    const [, base, note = ''] = t.match(/^(.*?)(?:\s*\(([^)]*)\))?$/);
    if (/series|franchise|soundtrack|video game|musical|novel|book|album|song|character/i.test(note)) return -1;
    let n = plain(base) === plain(title) ? 4 : 0;
    if (/film/i.test(note)) n += 1;
    const noted = note.match(/\d{4}/);
    if (noted && year) n += Math.abs(Number(noted[0]) - year) <= 1 ? 2 : -4;
    return n;
  };
  // Sorting is stable, so ties keep Wikipedia's own order.
  return [...titles].sort((a, b) => score(b) - score(a))[0] || null;
}

// Returns '' if there's no article, or null if Wikipedia couldn't be reached.
async function wikipediaPlot(title, year) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const search = await getJson(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(`${title} ${year || ''} film`)}`,
      );
      const page = bestWikiPage((search.query?.search || []).map((r) => r.title), title, year);
      if (!page) return '';
      const summary = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`);
      return summary.extract || '';
    } catch {
      if (!attempt) await new Promise((done) => setTimeout(done, 600));
    }
  }
  return null;
}

async function imdbDetails(id) {
  // The suggestion endpoint is keyed by search text, so search by the ID itself.
  const results = await imdbSuggest(id);
  const d = results.find((r) => r.id === id) || results[0];
  if (!d) throw new Error('Movie not found');
  const plot = await wikipediaPlot(d.l, d.y);
  const poster = imdbImg(d.i?.imageUrl);
  return {
    key: `imdb:${d.id}`,
    imdbId: d.id,
    title: d.l,
    year: d.y || null,
    tagline: '',
    plot: plot || '',
    incomplete: plot === null,
    runtime: null,
    genres: [],
    rating: null,
    certification: null,
    director: '',
    cast: (d.s || '').split(',').map((s) => s.trim()).filter(Boolean),
    poster,
    posters: poster ? [poster] : [],
    backdrop: null,
    trailer: null,
    providersByRegion: null,
  };
}

// ---------- search ----------

// "jumanji 1995" -> { text: 'jumanji', year: 1995 }
function splitYear(q) {
  const m = q.match(/^(.*\S)\s+\(?((?:19|20)\d{2})\)?$/);
  return m ? { text: m[1], year: Number(m[2]) } : { text: q, year: null };
}

// The year might be part of the title ("Blade Runner 2049"), the exact release
// year, or slightly off. Best guesses go first; nothing is dropped or repeated.
function rankByYear(results, year) {
  const seen = new Set();
  const score = (r) => {
    if (r.title.includes(String(year))) return 0;
    if (r.year === year) return 0;
    return r.year && Math.abs(r.year - year) <= 1 ? 1 : 2;
  };
  return results
    .filter((r) => (seen.has(r.key) ? false : seen.add(r.key)))
    .sort((a, b) => score(a) - score(b));
}

// ---------- public API ----------

function createMovieService(getSettings) {
  const tmdbKey = () => (getSettings().tmdbKey || process.env.TMDB_API_KEY || '').trim();
  // What TMDB said about a key: ok | invalid | unreachable.
  const checked = { key: null, status: null };
  const status = () => {
    const key = tmdbKey();
    if (!key) return 'none';
    return checked.key === key ? checked.status : 'checking';
  };
  // A rejected key is as good as none: everything falls back to IMDb.
  const usableKey = () => (status() === 'invalid' ? '' : tmdbKey());

  // Runs a TMDB request, remembering if the key turns out to be bad.
  async function withTmdb(key, fn) {
    try {
      const value = await fn();
      Object.assign(checked, { key, status: 'ok' });
      return value;
    } catch (e) {
      if (e.status === 401) Object.assign(checked, { key, status: 'invalid' });
      throw e;
    }
  }

  async function searchOnce(q) {
    const key = usableKey();
    if (key) {
      try {
        return await cached(`search:t:${q}`, 10 * 60e3, () => withTmdb(key, () => tmdbSearch(q, key)));
      } catch (e) {
        if (e.status !== 401) throw e;
      }
    }
    return cached(`search:i:${q}`, 10 * 60e3, () => imdbSearch(q));
  }

  async function lookUp(source, id, region) {
    const key = usableKey();
    if (source === 'tmdb') {
      if (!key) throw new Error('TMDB key missing');
      return withTmdb(key, () => tmdbDetails(id, key, region));
    }
    // A movie found through IMDb still gets TMDB's details once there's a key.
    let incomplete = false;
    if (key) {
      try {
        const found = await withTmdb(key, () => tmdbRequest(`/find/${id}`, key, { external_source: 'imdb_id' }));
        const hit = found.movie_results?.[0];
        if (hit) return { ...await withTmdb(key, () => tmdbDetails(hit.id, key, region)), key: `imdb:${id}`, imdbId: id };
      } catch { incomplete = true; /* fall through to IMDb */ }
    }
    const basic = await imdbDetails(id);
    return incomplete ? { ...basic, incomplete } : basic;
  }

  return {
    status,
    hasTmdb: () => Boolean(usableKey()),

    // Asks TMDB whether the current key works.
    async checkKey() {
      const key = tmdbKey();
      if (key) {
        try { await withTmdb(key, () => tmdbRequest('/configuration', key)); } catch (e) {
          if (e.status !== 401 && key === tmdbKey()) Object.assign(checked, { key, status: 'unreachable' });
        }
      }
      return status();
    },

    async search(q) {
      q = String(q || '').trim().replace(/\s+/g, ' ').toLowerCase();
      if (q.length < 2 && !/[^\x00-\x7f]/.test(q)) return [];
      const { text, year } = splitYear(q);
      if (!year) return searchOnce(q);
      const [whole, bare] = await Promise.all([searchOnce(q), searchOnce(text)]);
      return rankByYear([...whole, ...bare], year).slice(0, 14);
    },

    async details(movieKey) {
      const [, source, id] = String(movieKey).match(/^(tmdb|imdb):(\d+|tt\d+)$/) || [];
      if (!source) throw new Error('Unknown movie source');
      const region = (getSettings().region || 'US').toUpperCase();
      const raw = await cached(`details:${usableKey() ? 't' : 'i'}:${region}:${movieKey}`, 60 * 60e3, () => lookUp(source, id, region));
      const { providersByRegion, incomplete, ...movie } = raw;
      movie.providers = shapeProviders(providersByRegion, region, movie.title, movie.year);
      movie.imdbUrl = movie.imdbId ? `https://www.imdb.com/title/${movie.imdbId}/` : null;
      return movie;
    },
  };
}

module.exports = { createMovieService, splitYear, rankByYear, bestWikiPage, pickTrailer };
