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
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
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

async function tmdbDetails(id, key, region) {
  const m = await tmdbRequest(`/movie/${id}`, key, {
    append_to_response: 'credits,images,release_dates,watch/providers',
    include_image_language: 'en,null',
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
  const clean = q.trim().toLowerCase().replace(/[^a-z0-9 ]/g, '').slice(0, 60);
  if (!clean) return [];
  const data = await getJson(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(clean)}.json?includeVideos=0`);
  return (data.d || []).filter((d) => d.id?.startsWith('tt') && ['movie', 'tvMovie', 'video'].includes(d.qid));
}

async function imdbSearch(q) {
  const results = await imdbSuggest(q);
  return results.slice(0, 12).map((d) => ({
    key: `imdb:${d.id}`,
    title: d.l,
    year: d.y || null,
    poster: imdbImg(d.i?.imageUrl, 185),
    subtitle: d.s || '',
  }));
}

async function wikipediaPlot(title, year) {
  try {
    const search = await getJson(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=1&srsearch=${encodeURIComponent(`${title} ${year || ''} film`)}`,
    );
    const page = search.query?.search?.[0]?.title;
    if (!page) return '';
    const summary = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(page)}`);
    return summary.extract || '';
  } catch {
    return '';
  }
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
    plot,
    runtime: null,
    genres: [],
    rating: null,
    certification: null,
    director: '',
    cast: (d.s || '').split(',').map((s) => s.trim()).filter(Boolean),
    poster,
    posters: poster ? [poster] : [],
    backdrop: null,
    providersByRegion: null,
  };
}

// ---------- public API ----------

function createMovieService(getSettings) {
  const tmdbKey = () => (getSettings().tmdbKey || process.env.TMDB_API_KEY || '').trim();

  return {
    hasTmdb: () => Boolean(tmdbKey()),

    async search(q) {
      q = String(q || '').trim();
      if (q.length < 2) return [];
      const key = tmdbKey();
      return cached(`search:${key ? 't' : 'i'}:${q.toLowerCase()}`, 10 * 60e3, () => (key ? tmdbSearch(q, key) : imdbSearch(q)));
    },

    async details(movieKey) {
      const [source, id] = String(movieKey).split(':');
      const region = (getSettings().region || 'US').toUpperCase();
      const key = tmdbKey();
      const raw = await cached(`details:${movieKey}`, 60 * 60e3, () => {
        if (source === 'tmdb') {
          if (!key) throw new Error('TMDB key missing');
          return tmdbDetails(id, key, region);
        }
        if (source === 'imdb') return imdbDetails(id);
        throw new Error('Unknown movie source');
      });
      const { providersByRegion, ...movie } = raw;
      movie.providers = shapeProviders(providersByRegion, region, movie.title, movie.year);
      movie.imdbUrl = movie.imdbId ? `https://www.imdb.com/title/${movie.imdbId}/` : null;
      return movie;
    },
  };
}

module.exports = { createMovieService };
