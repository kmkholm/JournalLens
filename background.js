// JournalLens service worker: talks only to official sources.
//   Scopus (Elsevier)        -> CiteScore, rank, percentile, quartile, coverage
//   Master Journal List      -> Web of Science Core Collection index (Clarivate)
//   Crossref                 -> author order, ISSNs, journal title (publisher deposit)
//   JCR file imported by user -> Journal Impact Factor (Clarivate's own export)
//   data/scopus-sources.tsv  -> Elsevier's official Scopus source title list, bundled: ISSN -> source id,
//                               active / inactive / discontinued, coverage, publisher (works with no network)

const SCOPUS = 'https://www.scopus.com';
const DAY = 86400000;
const TTL = { scopus: 30 * DAY, mjl: 30 * DAY, crossref: 7 * DAY, subj: 90 * DAY, paper: 30 * DAY, miss: 3 * DAY };

class NeedSession extends Error {}
class LoginRequired extends Error {}
class NoRecord extends Error {}     // Scopus answered 404: it holds no CiteScore page for this source
class BadPayload extends Error {}   // Scopus occasionally answers with another record; never shown, retried

// ---------- small helpers ----------
const normIssn = s => {
  const d = String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
  return d.length === 8 ? d.slice(0, 4) + '-' + d.slice(4) : '';
};
const digits = s => String(s || '').toUpperCase().replace(/[^0-9X]/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// One request at a time per service with a gap: Scopus throttles bursts, Crossref asks for polite use.
const lanes = {};
function serial(name, gap, fn, fromStart) {       // fromStart: the gap runs from request start (a per-second quota), not from its end
  const lane = lanes[name] || (lanes[name] = { p: Promise.resolve(), last: 0 });
  const run = lane.p.then(async () => {
    const wait = lane.last + gap - Date.now();
    if (wait > 0) await sleep(wait);
    if (fromStart) lane.last = Date.now();
    try { return await fn(); } finally { if (!fromStart) lane.last = Date.now(); }
  });
  lane.p = run.catch(() => {});
  return run;
}
// Concurrent asks for the same journal share one lookup
const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function cacheGet(key, ttl) {
  const o = (await chrome.storage.local.get(key))[key];
  return o && Date.now() - o.t < ttl ? o.v : null;
}
async function cacheSet(key, v) { await chrome.storage.local.set({ [key]: { t: Date.now(), v } }); }

const tag = (xml, name) => {
  const m = xml.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
  return m ? m[1].trim() : '';
};
const blocks = (xml, name) => {
  const out = []; const re = new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>', 'g'); let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
};
const unesc = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

// ---------- tab utilities (used when a direct request has no session) ----------
function waitTab(tabId, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); reject(new Error('timeout')); }, timeout);
    function fn(id, info, tab) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer); chrome.tabs.onUpdated.removeListener(fn); resolve(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(fn);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete' && t.url && !t.url.startsWith('about:')) { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(fn); resolve(t); } }).catch(() => {});
  });
}
async function tabGo(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await sleep(300);
  return waitTab(tabId);
}
async function tabRun(tabId, func, args = []) {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return r ? r.result : undefined;
}
const pageText = () => ({ host: location.host, href: location.href, text: document.body ? document.body.innerText : '', html: document.documentElement.outerHTML });

// ---------- bundled official Scopus source list ----------
let srcDb = null;
function sourceDb() {
  if (srcDb) return srcDb;
  srcDb = (async () => {
    const [text, meta] = await Promise.all([
      fetch(chrome.runtime.getURL('data/scopus-sources.tsv')).then(r => r.text()),
      fetch(chrome.runtime.getURL('data/scopus-meta.json')).then(r => r.json())]);
    // line layout: id, issn, eissn, flags (A/I, D, O), first year, last year, discontinuation year, type, title, publisher, ASJC codes
    const byIssn = new Map(), active = new Set();
    let pos = 0;
    while (pos < text.length) {
      let end = text.indexOf('\n', pos); if (end < 0) end = text.length;
      const t1 = text.indexOf('\t', pos), t2 = text.indexOf('\t', t1 + 1), t3 = text.indexOf('\t', t2 + 1);
      const isActive = text.charCodeAt(t3 + 1) === 65;      // 'A'
      for (const k of [text.slice(t1 + 1, t2), text.slice(t2 + 1, t3)]) {
        if (!k) continue;
        // the same ISSN can sit on an old inactive record and on its active successor: the active one wins
        if (!byIssn.has(k) || (isActive && !active.has(k))) { byIssn.set(k, pos); if (isActive) active.add(k); }
      }
      pos = end + 1;
    }
    return { text, meta, byIssn };
  })();
  srcDb.catch(() => { srcDb = null; });
  return srcDb;
}

// -> { listed: true, info } | { listed: false } | null when the bundled file could not be read
async function listedSource(issns) {
  let db;
  try { db = await sourceDb(); } catch (e) { return null; }
  for (const s of issns) {
    const p = db.byIssn.get(digits(s));
    if (p == null) continue;
    const end = db.text.indexOf('\n', p);
    const f = db.text.slice(p, end < 0 ? db.text.length : end).replace(/\r$/, '').split('\t');
    return {
      listed: true, label: db.meta.label,
      info: {
        id: f[0], title: f[8] || '', issn: f[1], eissn: f[2], active: f[3].includes('A'), discontinued: f[3].includes('D'),
        discYear: f[6] || '', coverageStart: f[4] || '', coverageEnd: f[5] || '', publisher: f[9] || '',
        openAccess: f[3].includes('O') ? 'YES' : 'NO', sourceType: f[7] || '', snip: null,
        subjects: (f[10] || '').split(',').filter(Boolean), list: db.meta.label
      }
    };
  }
  return { listed: false, label: db.meta.label };
}

// ---------- Scopus ----------
function parseSourceIds(html) {
  if (!/sourceSearchForm/.test(html)) throw new NeedSession('no scopus page');
  const m = html.match(/<input[^>]*name="sourceIds"[^>]*>/);
  if (!m) return [];
  const v = (m[0].match(/value="([^"]*)"/) || [])[1] || '';
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

const readJsonText = t => { try { return JSON.parse(t) || {}; } catch (e) { throw new BadPayload('not json'); } };

function parseSourceInfo(jsonText, id) {
  const j = readJsonText(jsonText);
  if (j.sourceTitle) {                              // plain JSON, served since December 2026
    const m = {};
    for (const x of j.metrics || []) if (+x.year > 0) m[x.name] = { value: String(x.value), year: String(x.year) };
    const cov = j.coverageList || [];
    return {
      id: String(id), title: unesc(j.sourceTitle), issn: digits(j.issn), eissn: digits(j.eissn), active: j.sourceActive !== false,
      coverageStart: cov.length ? String(cov[0].coverageStart || '') : '', coverageEnd: cov.length ? String(cov[cov.length - 1].coverageEnd || '') : '',
      publisher: unesc(j.publisher || ''), openAccess: j.openAccessIndicator || '', sourceType: '',
      snip: m.SNIP || null, rp: m.RP || null, subjects: Object.keys(j.fullSubjectAreas || {})
    };
  }
  const x = typeof j.response === 'string' ? j.response : '';
  if (!/<ns2:sourceInfo/.test(x)) throw new BadPayload('unexpected source payload');
  const ab = tag(x, 'abstracts');
  if (tag(ab, 'abstractsId') !== String(id)) throw new BadPayload('source id mismatch');
  const metrics = {};
  for (const b of blocks(ab, 'metric')) metrics[tag(b, 'name')] = { value: tag(b, 'value'), year: tag(b, 'year') };
  return {
    id: String(id),
    title: unesc(tag(ab, 'displayName')),
    issn: tag(ab, 'issn'),
    eissn: tag(ab, 'eIssn') || tag(ab, 'eissn'),
    active: tag(ab, 'active') !== 'false',
    coverageStart: tag(ab, 'coverageStartYear'),
    coverageEnd: tag(ab, 'coverageEndYear'),
    publisher: unesc(tag(ab, 'mainPublisherName')),
    openAccess: tag(ab, 'openAccessStatus'),
    sourceType: tag(ab, 'sourceType'),
    snip: metrics.SNIP || null,
    subjects: blocks(ab, 'subjectArea').map(b => tag(b, 'subjectCode'))
  };
}

function parseCiteScore(jsonText, id) {
  const j = readJsonText(jsonText);
  if (!j.response) {                                // plain JSON, served since December 2026
    if (!j.yearInfo) {
      if (Object.keys(j).length) throw new BadPayload('unexpected citescore payload');
      return { currentYear: '', years: [] };        // {} = a source that never had a CiteScore
    }
    const read = (o, status) => Object.keys(o || {}).sort().map(year => {
      const infos = o[year].metricType || [], info = infos.find(i => i.documentType === 'all') || infos[0] || {};
      return {
        year, status, calculated: info.lastCalculatedTimeStamp || '', citeScore: info.rp || '',
        citations: info.citation || '', documents: info.docCount || '', percentCited: info.percentageCitedBy || '',
        ranks: (o[year].percentiles || []).filter(r => r.subPercentage !== '' && r.subPercentage != null && !isNaN(+r.subPercentage))
          .map(r => ({ code: String(r.subCode), rank: +r.rank, total: +r.totalSourceCount, percentile: +r.subPercentage }))
          .sort((a, b) => b.percentile - a.percentile)
      };
    });
    const years = read(j.yearInfo, 'Complete');
    if (years.length && !years.some(y => y.citeScore)) throw new BadPayload('unexpected citescore payload');
    return { currentYear: String(j.lastYear || ''), years: years.concat(read(j.predictor, 'In-Progress')), unnamed: true };
  }
  const x = j.response;
  if (!/<ns2:sourceRefPoint /.test(x)) throw new BadPayload('unexpected citescore payload');
  if (tag(x, 'abstractsId') !== String(id)) throw new BadPayload('citescore id mismatch');
  const currentYear = tag(x, 'currentMetricYear');
  const years = blocks(x, 'refPointYearInfo').map(y => {
    const infos = blocks(y, 'refPointInfo');
    const info = infos.find(i => tag(i, 'docType') === 'all') || infos[0] || '';
    return {
      year: tag(y, 'year'),
      status: tag(y, 'status'),
      calculated: tag(y, 'lastCalculatedTimestamp'),
      citeScore: tag(info, 'refPoint'),
      citations: tag(info, 'citationCount'),
      documents: tag(info, 'scholarlyOutput'),
      percentCited: tag(info, 'percentCited'),
      ranks: blocks(info, 'subjectRefPointRank').map(r => ({
        code: tag(r, 'subjectCode'),
        rank: +tag(r, 'rank'),
        total: +tag(r, 'totalSourceCount'),
        percentile: +tag(r, 'percentile')
      })).sort((a, b) => b.percentile - a.percentile)
    };
  });
  return { currentYear, years };
}

function parseSubjects(xml) {
  const map = {};
  const re = /<code>(\d{4})<\/code>\s*<desc>([^<]*)<\/desc>/g; let m;
  while ((m = re.exec(xml))) map[m[1]] = unesc(m[2]);
  const re2 = /<code>(\d{2})<\/code>\s*<desc>([^<]*)<\/desc>/g;
  while ((m = re2.exec(xml))) map[m[1]] = unesc(m[2]);
  return map;
}

async function directText(url, wantJson) {
  let r;
  // A browser that has never opened Scopus gets a cross-site cookie redirect here, which a service-worker
  // fetch cannot follow ("Failed to fetch"). That is a missing session, not a broken request.
  const ask = () => serial('scopus', 400, () => fetch(url, { credentials: 'include', headers: { Accept: wantJson ? 'application/json' : 'text/html' } }));
  try {
    r = await ask();
    for (let i = 1; r.status === 429 && i <= 2; i++) { await sleep(5000 * i); r = await ask(); }   // Scopus throttles bursts
  } catch (e) { throw new NeedSession('network: ' + (e && e.message || e)); }
  if (r.status === 404 && wantJson && new URL(r.url).host === 'www.scopus.com') throw new NoRecord('404');
  if (r.status === 429) throw new Error('Scopus is limiting requests; wait a minute and press Refresh');
  const host = new URL(r.url).host;
  if (host !== 'www.scopus.com' || !r.ok) throw new NeedSession('redirect/' + r.status);
  const ct = r.headers.get('content-type') || '';
  if (wantJson && !/json|xml/.test(ct)) throw new NeedSession('not json');
  return r.text();
}

async function subjectMap() {
  try { const db = await sourceDb(); if (Object.keys(db.meta.subjects).length > 100) return db.meta.subjects; } catch (e) {}
  const c = await cacheGet('subj', TTL.subj);
  if (c) return c;
  try {
    const map = parseSubjects(await directText(SCOPUS + '/api/rest/subject-area', true));
    if (Object.keys(map).length > 100) { await cacheSet('subj', map); return map; }
  } catch (e) { /* names are cosmetic; codes still shown */ }
  return {};
}

// CiteScore + source record. The CiteScore answer no longer names its journal, and Scopus has been seen to answer with
// another title's data, so it is accepted only when it agrees with the source record (same ISSN, same CiteScore).
const readSource = (get, id, known) => withRetry(async () => {
  const cs = parseCiteScore(await get(`${SCOPUS}/source/citescore/${id}.uri`), id);
  let info = null;
  try { info = parseSourceInfo(await get(`${SCOPUS}/api/rest/sources/${id}`), id); }
  catch (e) { if (cs.unnamed) throw e; }
  if (cs.unnamed) {
    const last = cs.years.find(y => y.year === cs.currentYear && y.status === 'Complete');
    if (known) {
      const own = [known.issn, known.eissn].map(digits).filter(Boolean), got = [info.issn, info.eissn].filter(Boolean);
      if (own.length && got.length && !got.some(s => own.includes(s))) throw new BadPayload('another journal in the source record');
    }
    if (last && info.rp && info.rp.year === last.year && +info.rp.value !== +last.citeScore) throw new BadPayload('CiteScore and source record disagree');
  }
  if (known) info = { ...known, snip: (info && info.snip) || known.snip };
  return { found: true, info: info || bareInfo(id), cs };
});
const directJson = url => directText(url, true);

async function scopusDirect(issns, known) {
  if (known) return readSource(directJson, known.id, known);
  let ids = [];
  for (const s of issns) {
    ids = parseSourceIds(await directText(`${SCOPUS}/sources.uri?field=issn&issn=${s}`, false));
    if (ids.length) break;
  }
  if (!ids.length) return { found: false };
  return readSource(directJson, ids[0], null);
}

// Used when Scopus serves the CiteScore but not the source record (seen without a signed-in account)
const bareInfo = id => ({ id: String(id), partial: true, title: '', issn: '', eissn: '', active: true, coverageStart: '', coverageEnd: '',
  publisher: '', openAccess: '', sourceType: '', snip: null, subjects: [] });

// One hidden visit to the public Sources page gives the browser the Scopus cookies; after it, direct requests work.
let warmAt = 0, warmFailAt = 0, warming = null;
function scopusWarmUp() {
  if (warming) return warming;
  warming = (async () => {
    const tab = await chrome.tabs.create({ url: `${SCOPUS}/sources.uri`, active: false });
    try {
      for (let i = 0; i < 40; i++) {                 // up to ~30 s: allows for a Cloudflare check
        await sleep(750);
        let p; try { p = await tabRun(tab.id, pageText); } catch (e) { continue; }
        if (p && p.host === 'www.scopus.com' && /sourceSearchForm/.test(p.html)) { warmAt = Date.now(); return true; }
      }
      warmFailAt = Date.now();
      return false;
    } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
  })().finally(() => { warming = null; });
  return warming;
}

async function withRetry(fn, tries = 4) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) { if (!(e instanceof BadPayload) || i >= tries) throw e; await sleep(900 * i); }
  }
}

async function scopusViaTab(issns, known) {
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  try {
    let ids = known ? [known.id] : [];
    if (!known) for (const s of issns) {
      await tabGo(tab.id, `${SCOPUS}/sources.uri?field=issn&issn=${s}`);
      let p;
      for (let i = 0; i < 20; i++) {                 // wait out a Cloudflare check if one appears
        p = await tabRun(tab.id, pageText);
        if (p.host === 'www.scopus.com' && /sourceSearchForm/.test(p.html)) break;
        await sleep(700);
      }
      if (p.host !== 'www.scopus.com') throw new LoginRequired(p.href);
      ids = parseSourceIds(p.html);
      if (ids.length) break;
    }
    if (!ids.length) return { found: false };
    const id = ids[0];
    const readJson = async url => {
      await tabGo(tab.id, url);
      for (let i = 0; i < 20; i++) {           // SSO round-trips land back on scopus.com
        const p = await tabRun(tab.id, pageText);
        if (p.host === 'www.scopus.com' && /^\s*\{/.test(p.text)) return p.text;
        if (/id\.elsevier\.com/.test(p.host) && i > 6) throw new LoginRequired(p.href);
        await sleep(700);
      }
      throw new LoginRequired(url);
    };
    return await readSource(readJson, id, known);
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

let scopusLoginFailAt = 0;
async function scopusLookup(issns, force) {
  issns = [...new Set(issns.map(normIssn).filter(Boolean))].sort();
  if (!issns.length) return { error: 'noissn' };
  const key = 'sc:' + issns.join(',');
  if (!force) { const c = await cacheGet(key, TTL.scopus); if (c) return { ...c, cached: true }; }
  if (Date.now() - scopusLoginFailAt < 120000) {
    const l = await listedSource(issns);                 // Scopus was unreachable a moment ago: answer from the list
    if (l && l.listed) return { found: true, info: l.info, cs: { currentYear: '', years: [] }, offline: 'login', searched: issns, fetched: Date.now() };
    return l ? { found: false, offline: 'login', list: l.label, searched: issns, fetched: Date.now() } : { error: 'login' };
  }
  return once(key, () => scopusFetch(issns, key));
}

async function scopusFetch(issns, key) {
  // 1. The bundled official source list answers "is it in Scopus, under which id, is it still covered" at once
  let listed = await listedSource(issns);
  if (!(listed && listed.listed) && issns.length < 2) {
    // Scopus stores one ISSN per title (often the print one): complete the pair, then look again
    for (const s of [...issns]) {
      try { const j = await crossrefJournal(s); if (j) for (const x of j.issns) if (!issns.includes(x)) issns.push(x); } catch (e) {}
    }
    if (issns.length > 1) listed = await listedSource(issns);
  }
  const known = listed && listed.listed ? listed.info : null;
  const noCs = { currentYear: '', years: [] };
  // What the list alone can say when Scopus itself cannot be read (never cached, so the next try goes live again)
  const fromList = why => known ? { found: true, info: known, cs: noCs, offline: why, searched: issns, fetched: Date.now() }
    : listed ? { found: false, offline: why, list: listed.label, searched: issns, fetched: Date.now() } : null;

  // 2. Live CiteScore, rank and percentile from Scopus
  let res;
  try {
    res = await scopusDirect(issns, known);
  } catch (e) {
    if (e instanceof NoRecord) return fromList('norecord') || { error: 'fail', detail: 'Scopus has no CiteScore page for this source' };
    if (e instanceof BadPayload) return fromList('nodata') || { error: 'fail', detail: 'Scopus returned inconsistent data; try refresh' };
    if (!(e instanceof NeedSession)) return fromList('fail') || { error: 'fail', detail: String(e && e.message || e) };
    // No Scopus session in this browser yet: open the public Sources page once in a hidden tab, then ask again
    let warmed = false;
    if (Date.now() - warmAt > 60000 && Date.now() - warmFailAt > 120000) { try { warmed = await scopusWarmUp(); } catch (e0) {} }
    if (warmed) {
      try { res = await scopusDirect(issns, known); }
      catch (e1) { if (e1 instanceof NoRecord) return fromList('norecord') || { error: 'fail', detail: 'Scopus has no CiteScore page for this source' };
        if (e1 instanceof BadPayload) return fromList('nodata') || { error: 'fail', detail: 'Scopus returned inconsistent data; try refresh' }; }
    }
    if (!res) {
      try {
        res = await serial('scopusTab', 0, () => {
          if (Date.now() - scopusLoginFailAt < 120000) throw new LoginRequired('just failed');    // do not queue one tab per journal
          return scopusViaTab(issns, known);
        });
      }
      catch (e2) {
        if (e2 instanceof LoginRequired || e2 instanceof NeedSession) scopusLoginFailAt = Date.now();
        return fromList('login') || (e2 instanceof BadPayload ? { error: 'fail', detail: 'Scopus returned inconsistent data; try refresh' } : { error: 'login' });
      }
    }
  }
  if (res.found) {
    // a title Scopus added after the bundled list was issued still gets its status from the live record
    if (!known && listed) res.info.list = '';
    res.subjectNames = await subjectMap();
  }
  res.searched = issns;
  res.fetched = Date.now();
  await cacheSet(key, res);
  return res;
}

// ---------- Clarivate Master Journal List (public search page) ----------
function mjlScrape(issn) {
  const t = document.body ? document.body.innerText : '';
  const m = t.match(/Found (\d+) results?/);
  if (!m) return { ready: false };
  const n = +m[1];
  if (n > 0 && !/ISSN \/ eISSN/.test(t)) return { ready: false };
  if (n === 0 && !/No search results found/i.test(t)) return { ready: false };
  const L = t.split('\n').map(s => s.trim()).filter(Boolean);
  const out = [];
  L.forEach((line, i) => {
    if (line !== 'ISSN / eISSN:') return;
    const near = (label, from, span) => {
      for (let k = from; k < Math.min(L.length, from + span); k++) if (L[k] === label) return L[k + 1] || '';
      return '';
    };
    const pub = L[i - 2] === 'Publisher:' ? L[i - 1] : '';
    const title = L[i - 2] === 'Publisher:' ? L[i - 3] : L[i - 1];
    out.push({
      title,
      publisher: pub,
      issns: L[i + 1] || '',
      core: near('Web of Science Core Collection:', i + 2, 4),
      additional: near('Additional Web of Science Indexes:', i + 2, 6)
    });
  });
  return { ready: true, count: n, results: out };
}

// A few background MJL tabs work in parallel during a batch and close when the queue goes idle
const MJL_SLOTS = 3;
const mjlTabs = new Array(MJL_SLOTS).fill(null);
let mjlNext = 0, mjlBusy = 0, mjlIdle = null;
async function mjlTabId(slot) {
  clearTimeout(mjlIdle);
  if (mjlTabs[slot]) { try { await chrome.tabs.get(mjlTabs[slot]); return mjlTabs[slot]; } catch (e) { mjlTabs[slot] = null; } }
  mjlTabs[slot] = (await chrome.tabs.create({ url: 'about:blank', active: false })).id;
  return mjlTabs[slot];
}
function mjlRelease() {
  clearTimeout(mjlIdle);
  mjlIdle = setTimeout(() => {
    if (mjlBusy) return;
    mjlTabs.forEach((t, i) => { if (t) chrome.tabs.remove(t).catch(() => {}); mjlTabs[i] = null; });
  }, 5000);
}

async function mjlLookup(issns, force) {
  issns = [...new Set(issns.map(normIssn).filter(Boolean))].sort();
  if (!issns.length) return { error: 'noissn' };
  const key = 'mjl:' + issns.join(',');
  if (!force) { const c = await cacheGet(key, TTL.mjl); if (c) return { ...c, cached: true }; }
  const slot = mjlNext++ % MJL_SLOTS;
  return once(key, () => serial('mjl' + slot, 0, async () => {
    mjlBusy++;
    try {
      const tabId = await mjlTabId(slot);
      for (const s of issns) {
        await tabGo(tabId, `https://mjl.clarivate.com/search-results?issn=${s}`);
        let r = { ready: false };
        for (let i = 0; i < 60 && !r.ready; i++) { await sleep(300); r = await tabRun(tabId, mjlScrape, [s]) || { ready: false }; }
        if (!r.ready) return { error: 'timeout' };
        await sleep(400);                                   // confirm the page has settled
        const again = await tabRun(tabId, mjlScrape, [s]);
        if (again && again.ready) r = again;
        const want = issns.map(digits);
        const hit = r.results.find(x => want.some(w => digits(x.issns).includes(w)));
        if (hit) {
          const res = { found: true, ...hit, fetched: Date.now() };
          await cacheSet(key, res);
          return res;
        }
      }
      const res = { found: false, fetched: Date.now() };
      await cacheSet(key, res);
      return res;
    } finally {
      mjlBusy--;
      mjlRelease();
    }
  }));
}

// ---------- Crossref ----------
// Crossref paces callers by pool. Requests that carry a contact address join the "polite" pool, which has a higher
// quota; the address sent is the developer contact published in the manifest, never anything of the person using it.
// The real quota is read from every answer (x-rate-limit-* and x-concurrency-limit), so the pace follows Crossref.
const CONTACT = (chrome.runtime.getManifest().author || {}).email || '';
const crQuota = { search: { gap: 1050, lanes: 1 }, record: { gap: 220, lanes: 1 } };      // safe start: public-pool values
const crState = { search: { last: 0, active: 0, wait: [] }, record: { last: 0, active: 0, wait: [] } };
function crLearn(kind, r) {
  const lim = parseInt(r.headers.get('x-rate-limit-limit') || '', 10);
  const iv = parseInt(r.headers.get('x-rate-limit-interval') || '', 10);          // e.g. "1s"
  const conc = parseInt(r.headers.get('x-concurrency-limit') || '', 10);
  if (lim > 0 && iv > 0) crQuota[kind].gap = Math.max(120, Math.ceil(iv * 1000 / lim * 1.1));
  if (conc > 0) crQuota[kind].lanes = Math.max(1, Math.min(conc, 3));
}
async function crSlot(kind) {
  const q = crQuota[kind], st = crState[kind];
  while (st.active >= q.lanes) await new Promise(res => st.wait.push(res));
  st.active++;
  const at = Math.max(Date.now(), st.last + q.gap);      // starts are spaced, however many run at once
  st.last = at;
  if (at > Date.now()) await sleep(at - Date.now());
}
function crDone(kind) { const st = crState[kind]; st.active--; const w = st.wait.shift(); if (w) w(); }

async function crossref(path) {
  const kind = /[?&]query/.test(path) ? 'search' : 'record';
  const url = 'https://api.crossref.org' + path + (CONTACT ? (path.includes('?') ? '&' : '?') + 'mailto=' + encodeURIComponent(CONTACT) : '');
  const ask = async () => {
    await crSlot(kind);
    try { const r = await fetch(url, { headers: { Accept: 'application/json' } }); crLearn(kind, r); return r; }
    finally { crDone(kind); }
  };
  let r = await ask();
  for (let i = 1; (r.status === 429 || r.status >= 500) && i <= 4; i++) {
    if (r.status === 429) crQuota[kind] = { gap: Math.max(crQuota[kind].gap, 1050), lanes: 1 };     // told to slow down: do
    const after = parseInt(r.headers.get('retry-after') || '', 10);
    await sleep(Math.min(20000, (after > 0 ? after * 1000 : 0) + 1500 * i));
    r = await ask();
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('crossref ' + r.status);
  return (await r.json()).message;
}

async function crossrefWork(doi, force) {
  const key = 'cr:' + doi.toLowerCase();
  if (!force) { const c = await cacheGet(key, TTL.crossref); if (c) return c; }
  const m = await crossref('/works/' + encodeURIComponent(doi));
  if (!m) return { found: false };
  const res = {
    found: true,
    title: (m.title || [])[0] || '',
    journal: (m['container-title'] || [])[0] || '',
    publisher: m.publisher || '',
    type: m.type || '',
    year: ((m.issued || m.published || {})['date-parts'] || [[]])[0][0] || '',
    issns: (m['issn-type'] || []).map(x => ({ value: normIssn(x.value), type: x.type }))
      .concat((m.ISSN || []).map(v => ({ value: normIssn(v), type: '' })))
      .filter((x, i, a) => x.value && a.findIndex(y => y.value === x.value) === i),
    authors: (m.author || []).map(a => ({
      given: a.given || '', family: a.family || a.name || '',
      sequence: a.sequence || '', orcid: a.ORCID || '',
      affiliation: (a.affiliation || []).map(x => x.name).join('; ')
    }))
  };
  await cacheSet(key, res);
  return res;
}

async function crossrefJournalSearch(q) {
  const m = await crossref('/journals?rows=8&query=' + encodeURIComponent(q));
  return (m && m.items || []).map(j => ({
    title: j.title, publisher: j.publisher,
    issns: (j['issn-type'] || []).map(x => normIssn(x.value)).filter(Boolean)
  })).filter(j => j.issns.length);
}

async function crossrefJournal(issn) {
  const m = await crossref('/journals/' + issn);
  if (!m) return null;
  return { title: m.title, publisher: m.publisher, issns: (m['issn-type'] || []).map(x => normIssn(x.value)).filter(Boolean) };
}

// ---------- Google Scholar rows -> DOI (Crossref, strict title match) ----------
const normTitle = s => String(s || '').replace(/&amp;/gi, '&').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/<[^>]+>/g, ' ')
  .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ').trim();

function similarity(a, b) {                       // 1 - normalized Levenshtein distance
  if (a === b) return 1;
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m] / Math.max(n, m);
}
const yearOf = it => (((it.issued || it.published || {})['date-parts'] || [[]])[0] || [])[0] || 0;

const TYPE_RANK = { 'journal-article': 0, 'proceedings-article': 1, 'book-chapter': 1, 'posted-content': 4 };
async function resolvePaper({ title, year, owner, prefix, force }) {
  const nt = normTitle(title);
  if (nt.length < 8) return { matched: false };
  const key = 'rp:' + nt.slice(0, 200);
  if (!force) {
    const c = await cacheGet(key, TTL.paper); if (c) return c;
    const miss = await cacheGet('rpx:' + nt.slice(0, 200), TTL.miss); if (miss) return miss;
  }
  const q = '/works?rows=8&select=DOI,title,container-title,ISSN,issn-type,author,type,issued,published,event'
    + '&query.bibliographic=' + encodeURIComponent(title.replace(/&/g, ' ')) +(owner ? '&query.author=' + encodeURIComponent(owner) : '');
  const m = await crossref(q);
  let best = null;
  for (const it of (m && m.items) || []) {
    const t = normTitle((it.title || [])[0]);
    const same = t === nt || (Math.min(t.length, nt.length) > 40 && similarity(t, nt) >= 0.95)
      || (prefix && nt.length >= 40 && t.startsWith(nt));      // Scholar cut the title with "…"
    if (!same) continue;
    const y = yearOf(it);
    if (year && y && Math.abs(+year - y) > 2) continue;
    // the same title often exists as a preprint and as the published article: the published record wins
    const rank = TYPE_RANK[it.type] ?? 2;
    if (!best || rank < best.rank) best = Object.assign(it, { rank });
    if (rank === 0) break;
  }
  if (!best) { const miss = { matched: false }; await cacheSet('rpx:' + nt.slice(0, 200), miss); return miss; }  // short-lived: Crossref may index it later
  const res = {
    matched: true,
    doi: best.DOI,
    type: best.type || '',
    journal: (best['container-title'] || [])[0] || '',
    year: yearOf(best),
    issns: [...new Set((best['issn-type'] || []).map(x => normIssn(x.value)).concat((best.ISSN || []).map(normIssn)).filter(Boolean))],
    authors: (best.author || []).map(a => ({ given: a.given || '', family: a.family || a.name || '' })),
    eventName: (best.event && best.event.name) || '',
    eventAcronym: (best.event && best.event.acronym) || ''
  };
  await cacheSet(key, res);
  return res;
}

async function journalByName(name) {
  const want = normTitle(name);
  if (want.length < 3) return null;
  const key = 'jn:' + want;
  const c = await cacheGet(key, TTL.paper); if (c) return c;
  const items = await crossrefJournalSearch(name.replace(/&(amp;)?/gi, ' '));   // "&" in the query returns nothing
  const hits = items.filter(j => normTitle(j.title) === want);
  const res = hits.length === 1 ? hits[0] : null;       // ambiguous or fuzzy names are not guessed
  if (res) await cacheSet(key, res);
  return res;
}

// ---------- CORE conference ranking (portal.core.edu.au, official ICORE/CORE lists) ----------
const CORE_STOP = new Set(['the', 'of', 'on', 'and', 'in', 'for', 'a', 'an', 'to', 'with', 'at', 'proceedings', 'annual', 'ieee', 'acm', 'cvf', 'ifip', 'usenix', 'th', 'st', 'nd', 'rd',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']);
const coreWords = s => normTitle(String(s || '').replace(/\([^)]*\)/g, ' ').replace(/\/+/g, ' '))
  .split(' ').filter(w => w && !CORE_STOP.has(w) && !/^\d+(st|nd|rd|th)?$/.test(w));
const coverage = (a, b) => { const B = new Set(b); return a.length ? a.filter(w => B.has(w)).length / a.length : 0; };

function acronymOf(name) {
  const all = [...String(name || '').matchAll(/\(([A-Z][A-Za-z0-9&+\-]{1,15})(?:['’]?\s?\d{2,4})?\)/g)];
  return all.length ? all[all.length - 1][1] : '';
}

async function coreSearch(q, by) {
  const out = [];
  for (let page = 1; page <= 3; page++) {
    const url = `https://portal.core.edu.au/conf-ranks/?search=${encodeURIComponent(q)}&by=${by}&source=all&sort=arank&page=${page}`;
    const r = await serial('core', 300, () => fetch(url));
    if (!r.ok) throw new Error('core ' + r.status);
    const html = await r.text();
    const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
      .map(c => unesc(c[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())).filter(c => c.length >= 4);
    for (const c of rows) out.push({ title: c[0], acronym: c[1], source: c[2], rank: c[3] });
    if (rows.length < 50) break;
  }
  return out;
}

async function coreLookup({ name, acronym, force }) {
  acronym = (acronym || acronymOf(name) || '').trim();
  const venue = coreWords(name);
  if (!acronym && venue.length < 2) return { found: false };
  const key = 'core:' + acronym.toUpperCase() + '|' + venue.join(' ').slice(0, 150);
  if (!force) { const c = await cacheGet(key, TTL.paper); if (c) return c; }
  let pick = null;
  if (acronym) {
    const rows = (await coreSearch(acronym, 'acronym')).filter(r => r.acronym.toUpperCase() === acronym.toUpperCase());
    // the acronym must match exactly and the CORE title words must appear in the venue name
    const good = rows.filter(r => !venue.length || coverage(coreWords(r.title), venue) >= 0.6);
    if (good.length === 1) pick = good[0];
  }
  if (!pick && venue.length >= 3) {
    const q = venue.slice(0, 8).join(' ');
    const rows = await coreSearch(q, 'title');
    const good = rows.filter(r => { const t = coreWords(r.title); return coverage(t, venue) >= 0.9 && coverage(venue, t) >= 0.75; });
    if (good.length === 1) pick = good[0];
  }
  const res = pick ? { found: true, ...pick } : { found: false };
  await cacheSet(key, res);
  return res;
}

// ---------- JCR (user-imported Clarivate export) ----------
async function jcrLookup(issns) {
  const { jcrMeta } = await chrome.storage.local.get('jcrMeta');
  if (!jcrMeta) return { imported: false };
  const want = issns.map(normIssn).filter(Boolean);
  const keys = want.map(s => 'jcr:' + s);
  const got = await chrome.storage.local.get(keys);
  const rows = [];
  for (const k of keys) for (const r of got[k] || []) if (!rows.some(x => x.category === r.category && x.edition === r.edition)) rows.push(r);
  return { imported: true, meta: jcrMeta, rows };
}

// ---------- connection check (Settings page) ----------
async function selfTest(which) {
  const t0 = Date.now();
  const done = (ok, note) => ({ ok, note, ms: Date.now() - t0 });
  try {
    if (which === 'list') { const db = await sourceDb(); return done(db.byIssn.size > 40000, `${db.meta.sources} sources, list of ${db.meta.label}`); }
    if (which === 'crossref') { const j = await crossrefJournal('0028-0836'); return done(!!(j && /nature/i.test(j.title)), j ? j.title : 'no answer'); }
    if (which === 'core') { const r = await coreSearch('ICSE', 'acronym'); return done(r.length > 0, r.length ? `${r.length} rows read` : 'no rows'); }
    if (which === 'mjl') { const r = await mjlLookup(['0028-0836'], true); return done(r.found === true, r.found ? r.core : (r.error || 'not found')); }
    if (which === 'scopus') {
      scopusLoginFailAt = 0;
      const r = await scopusLookup(['0028-0836'], true);
      if (r.found && !r.offline) { const y = r.cs.years.filter(x => x.status === 'Complete').pop(); return done(true, y ? `CiteScore ${y.year}: ${y.citeScore}` : 'record read'); }
      return done(false, r.offline ? 'Scopus could not be read; only the bundled list answers' : (r.detail || r.error || 'no answer'));
    }
    return done(false, 'unknown test');
  } catch (e) { return done(false, String(e && e.message || e)); }
}

chrome.runtime.onInstalled.addListener(d => {
  if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('options.html?welcome=1') });
});

// ---------- message router ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg.type) {
      case 'crossrefWork': return crossrefWork(msg.doi, msg.force);
      case 'journalSearch': return crossrefJournalSearch(msg.q);
      case 'journalByIssn': return crossrefJournal(normIssn(msg.issn));
      case 'scopus': return scopusLookup(msg.issns, msg.force);
      case 'mjl': return mjlLookup(msg.issns, msg.force);
      case 'jcr': return jcrLookup(msg.issns);
      case 'resolvePaper': return resolvePaper(msg);
      case 'journalByName': return journalByName(msg.name);
      case 'core': return coreLookup(msg);
      case 'selfTest': return selfTest(msg.which);
      case 'crossrefPace': return { contact: !!CONTACT, quota: crQuota };
      case 'scopusReset': scopusLoginFailAt = 0; warmFailAt = 0; return { ok: true };
      case 'listInfo': { const db = await sourceDb(); return { label: db.meta.label, sources: db.meta.sources }; }
      default: return { error: 'unknown' };
    }
  })().then(reply, e => reply({ error: 'fail', detail: String(e && e.message || e) }));
  return true;
});
