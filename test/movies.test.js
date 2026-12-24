const test = require('node:test');
const assert = require('node:assert');
const { createMovieService, splitYear, rankByYear, bestWikiPage, pickTrailer } = require('../lib/movies');

// Replaces fetch for one test. `routes` maps part of a URL to a body, a status, or a function.
function fakeNet(t, routes) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(decodeURIComponent(url));
    const hit = Object.entries(routes).find(([part]) => decodeURIComponent(url).includes(part));
    let body = hit ? hit[1] : 404;
    if (typeof body === 'function') body = body(url);
    return typeof body === 'number' ? new Response('{}', { status: body }) : Response.json(body);
  });
  return calls;
}
const imdb = (...rows) => ({ d: rows.map(([id, l, y]) => ({ id, l, y, qid: 'movie' })) });
const service = (settings) => createMovieService(() => ({ region: 'US', tmdbKey: '', ...settings }));

test('IMDb gets the search as typed: accents, punctuation, other alphabets', async (t) => {
  const calls = fakeNet(t, { suggestion: imdb(['tt0910970', 'WALL·E', 2008]) });
  const m = service();
  for (const q of ['WALL-E', 'Léon', '千と千尋']) assert.equal((await m.search(q)).length, 1);
  assert.deepEqual(calls.map((u) => u.match(/x\/(.*)\.json/)[1]), ['wall-e', 'léon', '千と千尋']);
  assert.deepEqual(await m.search('a'), []);
  await m.search('🍿'.repeat(80)); // must not cut an emoji in half
});

test('a year narrows the search without repeating or losing movies', async (t) => {
  assert.deepEqual(splitYear('jumanji (1995)'), { text: 'jumanji', year: 1995 });
  assert.deepEqual(splitYear('1917'), { text: '1917', year: null });
  const r = (key, title, year) => ({ key, title, year });
  const ranked = rankByYear([r('a', 'X', 2010), r('b', 'X', 1999), r('b', 'X', 1999), r('c', 'X', 1998), r('d', 'X 1998', 2001)], 1998);
  assert.deepEqual(ranked.map((x) => x.key), ['c', 'd', 'b', 'a']);

  const calls = fakeNet(t, { 'class of 1984': imdb(['tt1', 'Class of 1984', 1982]), 'x/class of.json': imdb(['tt2', 'Class', 1983]) });
  assert.deepEqual((await service().search('Class of 1984')).map((x) => x.title), ['Class of 1984', 'Class']);
  assert.equal(calls.length, 2);
});

test('picks the Wikipedia article about the film itself', () => {
  assert.equal(bestWikiPage(['Knives Out (film series)', 'Knives Out', 'Glass Onion'], 'Knives Out', 2019), 'Knives Out');
  assert.equal(bestWikiPage(['It (novel)', 'It Chapter Two', 'It (2017 film)'], 'It', 2017), 'It (2017 film)');
  assert.equal(bestWikiPage(['Coco (2009 film)', 'Coco (2017 film)'], 'Coco', 2017), 'Coco (2017 film)');
  assert.equal(bestWikiPage(['Léon: The Professional'], 'Leon', 1994), 'Léon: The Professional');
  assert.equal(bestWikiPage([], 'X', 2000), null);
});

test('a failed Wikipedia lookup is tried again', async (t) => {
  let fails = 1;
  fakeNet(t, {
    suggestion: imdb(['tt8946378', 'Knives Out', 2019]),
    'list=search': () => (fails-- > 0 ? 429 : { query: { search: [{ title: 'Knives Out' }] } }),
    'page/summary': { extract: 'A detective investigates.' },
  });
  assert.equal((await service().details('imdb:tt8946378')).plot, 'A detective investigates.');
});

test('a bad TMDB key is reported, and search falls back to IMDb', async (t) => {
  const calls = fakeNet(t, { 'api.themoviedb.org': 401, suggestion: imdb(['tt0126029', 'Shrek', 2001]) });
  const m = service({ tmdbKey: 'garbage' });
  assert.equal(m.status(), 'checking');
  assert.equal(await m.checkKey(), 'invalid');
  assert.equal(m.hasTmdb(), false);
  assert.equal((await m.search('fallback shrek'))[0].key, 'imdb:tt0126029');
  assert.equal(calls.filter((u) => u.includes('themoviedb')).length, 1);
});

test('no internet is not the same as a bad key', async (t) => {
  fakeNet(t, { 'api.themoviedb.org': 503 });
  const m = service({ tmdbKey: 'fine' });
  assert.equal(await m.checkKey(), 'unreachable');
  assert.equal(m.hasTmdb(), true);
  assert.equal(await service().checkKey(), 'none');
});

test('movies picked through IMDb get TMDB details once there is a key', async (t) => {
  fakeNet(t, {
    '/find/tt0346648': { movie_results: [{ id: 346648 }] },
    '/movie/346648': {
      id: 346648, title: 'Paddington 2', release_date: '2017-11-10', imdb_id: 'tt0346648', runtime: 104,
      videos: { results: [{ site: 'YouTube', type: 'Trailer', official: true, key: 'abcdefghijk' }] },
      'watch/providers': { results: { MX: { flatrate: [{ provider_name: 'Netflix' }] } } },
    },
  });
  const d = await service({ tmdbKey: 'good', region: 'MX' }).details('imdb:tt0346648');
  assert.equal(d.key, 'imdb:tt0346648'); // votes refer to the key, so it can't change
  assert.equal(d.runtime, 104);
  assert.equal(d.trailer, 'abcdefghijk');
  assert.equal(d.providers.stream[0].name, 'Netflix');
});

test('trailers: official first, YouTube only', () => {
  const v = (key, type, official, site = 'YouTube') => ({ key, type, official, site });
  assert.equal(pickTrailer([v('teaser1', 'Teaser', true), v('trailer1', 'Trailer', false), v('trailer2', 'Trailer', true)]), 'trailer2');
  assert.equal(pickTrailer([v('vimeo11', 'Trailer', true, 'Vimeo'), v('"><script>', 'Trailer', true)]), null);
  assert.equal(pickTrailer(undefined), null);
});

test('only real movie keys are looked up', async () => {
  await assert.rejects(service({ tmdbKey: 'k' }).details('tmdb:1/../../account'), /Unknown/);
});
