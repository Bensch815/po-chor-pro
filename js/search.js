// Titelsuche über alle Bücher: Register-Titel und Inhaltsverzeichnisse.
// Fehlertolerant, weil die Texterkennung Umlaute und Leerzeichen oft verschluckt.
import { listBooks, printedPage } from './store.js';
import { el, dialog } from './ui.js';

export function normTitle(s) {
  return String(s || '').toLowerCase()
    .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// Kleinste Zahl von Fehlern, mit der q irgendwo in t vorkommt (Sellers-Algorithmus)
function approxDist(q, t) {
  const m = q.length;
  let prev = new Array(m + 1);
  for (let i = 0; i <= m; i++) prev[i] = i;
  let best = prev[m];
  for (let j = 1; j <= t.length; j++) {
    const cur = [0];
    for (let i = 1; i <= m; i++) {
      cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (q[i - 1] === t[j - 1] ? 0 : 1));
    }
    if (cur[m] < best) best = cur[m];
    prev = cur;
  }
  return best;
}

async function allTitles() {
  const out = [];
  for (const b of await listBooks()) {
    if (b.missing) continue;
    const reg = b.register.filter((e) => e.title);
    const regKeys = reg.map((e) => normTitle(e.title));
    const byNum = new Map(b.register.map((e) => [String(e.num), e]));
    for (const [i, e] of reg.entries()) out.push({ book: b, title: e.title, num: e.num, page: e.page, y: e.y || 0, key: regKeys[i] });
    // Inhaltsverzeichnis: Seitenzahlen sind abgelesen und manchmal falsch. Steht das Lied auch im
    // Register (gleiche Nummer in Klammern oder gleicher Titel), gilt die Seite aus dem Register.
    for (const e of b.toc || []) {
      const m = String(e.t).match(/\((\d{1,3})\)\s*$/);
      const key = normTitle(String(e.t).replace(/\(\d{1,3}\)\s*$/, ''));
      const hit = (m && byNum.get(m[1])) || (key.length >= 6 && reg[regKeys.findIndex((k) => k.length >= 6 && (k.startsWith(key) || key.startsWith(k)))]);
      if (hit && hit.title) continue;   // schon über das Register gefunden
      if (hit) { out.push({ book: b, title: e.t, num: hit.num, page: hit.page, y: hit.y || 0, key: normTitle(e.t) }); continue; }
      out.push({ book: b, title: e.t, page: e.page, y: e.y || 0, key: normTitle(e.t) });
    }
  }
  return out;
}

export function searchTitles(items, query, limit = 40) {
  const q = normTitle(query);
  if (q.length < 3) return [];
  const k = Math.floor(q.length / 6);
  const hits = [];
  for (const it of items) {
    const exact = it.key.indexOf(q);
    const d = exact >= 0 ? 0 : (k ? approxDist(q, it.key) : 99);
    if (d <= k) hits.push({ ...it, score: d * 10 + (exact === 0 ? 0 : 1) });
  }
  hits.sort((a, b) => a.score - b.score || a.book.name.localeCompare(b.book.name, 'de') || a.page - b.page);
  // doppelte Treffer (gleiches Buch, gleiche Seite) nur einmal
  const seen = new Set();
  return hits.filter((h) => { const s = h.book.id + '|' + h.page; if (seen.has(s)) return false; seen.add(s); return true; }).slice(0, limit);
}

// Dialog: Titel eintippen, Treffer antippen → onPick({bookId, page, y})
export async function titleSearchDialog(onPick, onlyBookIds = null) {
  let items = await allTitles();
  if (onlyBookIds) items = items.filter((i) => onlyBookIds.includes(i.book.id));
  const input = el('input', { type: 'search', class: 'inp', placeholder: 'z. B. Lobe den Herren', autocomplete: 'off' });
  const list = el('ul', { class: 'search-list' });
  const info = el('p', { class: 'meta' }, items.length
    ? `${items.length} Titel aus ${new Set(items.map((i) => i.book.id)).size} Büchern`
    : 'Noch keine Titel bekannt. Sie kommen mit dem Register-Paket (Einstellungen).');
  let closeFn = null;
  const draw = () => {
    const hits = searchTitles(items, input.value);
    list.replaceChildren(...hits.map((h) => el('li', {},
      el('button', { class: 'search-hit', onclick: () => { closeFn && closeFn(null); onPick({ bookId: h.book.id, page: h.page, y: h.y, title: h.title, num: h.num || null }); } },
        el('span', { class: 'search-title' }, (h.num ? h.num + ' · ' : '') + h.title),
        el('span', { class: 'search-meta' }, `${h.book.name} · S. ${printedPage(h.book, h.page)}`)))));
    if (!hits.length && normTitle(input.value).length >= 3) list.append(el('li', { class: 'meta' }, 'Nichts gefunden.'));
  };
  input.addEventListener('input', draw);
  await dialog({
    title: 'Titel suchen',
    body: el('div', {}, input, info, list),
    buttons: [{ label: 'Schließen', value: null }],
    onOpen: (box, close) => { closeFn = close; setTimeout(() => input.focus(), 50); },
  });
}
