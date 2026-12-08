// EG-Nummer quer über alle Bücher.
//
// Bücher, deren Nummern EG-Nummern sind (Choralbuch, Vorspiele …), erkennt die App selbst: ihre Titel
// stimmen bei gleicher Nummer mit denen des Bezugsbuchs (Hauptbuch bzw. Choralbuch) überein.
// In allen anderen Heften wird das Lied über den Titel gefunden (die Hefte haben eigene Nummern).
import { listBooks, getSettings, printedPage } from './store.js';
import { normTitle } from './search.js';
import { el, dialog } from './ui.js';

const normNum = (n) => String(n || '').toLowerCase().replace(/\s+/g, '');
// „36a“, „36 II“, „316/317“ → „36“, „36“, „316“
export const baseNum = (n) => normNum(n).split('/')[0].replace(/([a-d]|i{1,3}|v)$/, '').replace(/[.\-]+$/, '');

function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// gleicher Liedanfang (Texterkennung verschluckt Leerzeichen und Umlaute: kleine Abweichungen erlaubt)
export function sameTitle(a, b) {
  const x = normTitle(a), y = normTitle(b);
  if (x.length < 6 || y.length < 6) return false;
  const k = Math.min(16, x.length, y.length);
  return lev(x.slice(0, k), y.slice(0, k)) <= Math.floor(k / 6);
}

// Index: Bezugsbuch, EG-nummerierte Bücher, EG-Nummer → Titel
export async function egIndex() {
  // auch Hefte, die nur ein Inhaltsverzeichnis haben (Bläserklänge, Töne der Hoffnung …)
  const books = (await listBooks()).filter((b) => !b.missing && ((b.register && b.register.length) || (b.toc && b.toc.length)));
  for (const b of books) if (!b.register) b.register = [];
  if (!books.length) return null;
  const s = await getSettings();
  // Bezugsbuch: ein EG-Buch (Choralbuch, Vorspiele, Hauptbuch) mit möglichst vielen Titeln
  const byName = (b) => /choral|zum eg|vorspiel/i.test(b.name) || b.id === s.mainBook;
  const nTitles = (b) => b.register.filter((e) => e.title).length;
  const ref = books.filter(byName).sort((a, b) => nTitles(b) - nTitles(a))[0] || null;
  if (!ref || !nTitles(ref)) return null;
  const titles = new Map();          // EG-Nummer → [Titel]
  for (const e of ref.register) {
    if (!e.title) continue;
    const n = baseNum(e.num);
    if (!titles.has(n)) titles.set(n, []);
    titles.get(n).push(e.title);
  }
  const egBooks = new Set([ref.id]);
  for (const b of books) {
    if (b === ref) continue;
    if (/choral|zum eg/i.test(b.name) && b.register.length) { egBooks.add(b.id); continue; }
    let cmp = 0, ok = 0;
    for (const e of b.register) {
      const t = e.title && titles.get(baseNum(e.num));
      if (!t) continue;
      cmp++;
      if (t.some((x) => sameTitle(x, e.title))) ok++;
    }
    if (cmp >= 5 && ok / cmp >= 0.5) egBooks.add(b.id);
  }
  // Titel aus allen EG-Büchern zusammennehmen (das Bezugsbuch hat nicht jede Nummer)
  for (const b of books) {
    if (b === ref || !egBooks.has(b.id)) continue;
    for (const e of b.register) {
      if (!e.title) continue;
      const n = baseNum(e.num), t = titles.get(n);
      if (!t) titles.set(n, [e.title]);
      else if (!t.some((x) => sameTitle(x, e.title))) t.push(e.title);
    }
  }
  return { books, ref, titles, egBooks };
}

// EG-Nummer zu einem Titel (für Hefte mit eigener Zählung)
export function egOfTitle(idx, title) {
  if (!title) return null;
  for (const [n, ts] of idx.titles) if (ts.some((t) => sameTitle(t, title))) return n;
  return null;
}

// Alle Sätze zu EG n: [{book, page, y, num, title, how:'nr'|'titel'}], Bezugsbuch zuerst
export function egHits(idx, n) {
  const want = baseNum(n);
  const ts = idx.titles.get(want) || [];
  const out = [];
  for (const b of [idx.ref, ...idx.books.filter((x) => x !== idx.ref)]) {
    if (idx.egBooks.has(b.id)) {
      for (const e of b.register) if (baseNum(e.num) === want) out.push({ book: b, page: e.page, y: e.y || 0, num: e.num, title: e.title || '', how: 'nr' });
    } else {
      // Hefte mit eigener Zählung: über die EG-Angabe unter dem Titel („EG 369“) oder über den Liedanfang
      const seen = new Set();
      const cand = [...b.register.filter((e) => e.title || e.eg).map((e) => ({ title: e.title || '', page: e.page, y: e.y || 0, num: e.num, eg: e.eg })),
        ...(b.toc || []).map((e) => ({ title: e.t, page: e.page, y: e.y || 0, num: null, eg: e.eg }))];
      for (const c of cand) {
        const byEg = c.eg && baseNum(c.eg) === want;
        if (!byEg && !(ts.length && ts.some((t) => sameTitle(t, c.title)))) continue;
        const k = c.page + '|' + Math.round(c.y * 20);
        if (seen.has(k)) continue;
        seen.add(k);
        delete c.eg;
        out.push({ book: b, ...c, how: 'titel' });
      }
    }
  }
  return out;
}

// Auswahlliste anzeigen; onPick({bookId, page, y})
export async function egDialog(title, hits, onPick, extra = null) {
  let closeFn = null;
  const item = (h) => el('li', {},
    el('button', { class: 'search-hit', onclick: () => { closeFn && closeFn(null); onPick({ bookId: h.book.id, page: h.page, y: h.y }); } },
      el('span', { class: 'search-title' }, `${h.book.name}${h.num ? ' · Nr. ' + h.num : ''}`),
      el('span', { class: 'search-meta' }, `${h.title ? h.title + ' · ' : ''}S. ${printedPage(h.book, h.page)}`)));
  const body = el('div', {}, el('ul', { class: 'search-list' }, ...hits.map(item)));
  if (extra && extra.hits.length) body.append(el('p', { class: 'meta' }, extra.label), el('ul', { class: 'search-list' }, ...extra.hits.map(item)));
  await dialog({ title, body, buttons: [{ label: 'Schließen', value: null }], onOpen: (box, close) => { closeFn = close; } });
}
