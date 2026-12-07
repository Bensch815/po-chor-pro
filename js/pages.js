// Seitenmanagement: Seiten sortieren, entfernen, drehen, teilen, leere Seiten einfügen.
// Das Original bleibt unverändert; das Ergebnis wird als neues Heft (PDF) gespeichert.
import { renderPage } from './pdf.js';
import { getBands } from './lines.js';
import { getBook } from './store.js';
import { exportPages } from './export.js';
import { el, toast, dialog, promptText } from './ui.js';

const THUMB_W = 220;

export async function openPageManager(bookId, { viewer, importPdf }) {
  const book = await getBook(bookId);
  let from = 1, to = book.pages;
  if (book.pages > 60) {
    const txt = await promptText('Welche Seiten bearbeiten?', '', `z. B. 20-40 (1 bis ${book.pages})`);
    const m = txt && txt.match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
    if (!m) { if (txt) toast('Bitte Seiten als „von-bis“ angeben'); return; }
    from = Math.max(1, Number(m[1])); to = Math.min(book.pages, Number(m[2] || m[1]));
    if (to < from) return;
  }
  // Arbeitsliste: jede Kachel = eine Seite des neuen Hefts
  let items = [];
  for (let p = from; p <= to; p++) items.push({ bookId, page: p, y0: 0, y1: 1, rot: 0 });

  const grid = el('div', { class: 'pm-grid' });
  const countEl = el('span', { class: 'meta' });
  const root = el('div', { class: 'pm' },
    el('header', { class: 'pm-head' },
      el('h2', {}, 'Seiten: ' + book.name),
      countEl,
      el('div', { class: 'pm-acts' },
        el('button', { class: 'btn', onclick: () => close() }, 'Abbrechen'),
        el('button', { class: 'btn primary', onclick: () => save() }, 'Als neues Heft speichern'))),
    el('p', { class: 'pm-hint' }, '◀ ▶ verschieben · ⟳ drehen · ✂ zwischen zwei Notenzeilen teilen · ＋ leere Seite dahinter · ✕ entfernen. Notizen werden eingebrannt; das Original bleibt unverändert.'),
    grid);
  document.body.append(root);
  document.body.classList.add('pm-open');

  const close = () => { root.remove(); document.body.classList.remove('pm-open'); };

  const draw = () => {
    countEl.textContent = `${items.length} Seiten`;
    grid.replaceChildren(...items.map((it, i) => tile(it, i)));
  };

  const tile = (it, i) => {
    const thumb = el('canvas', { class: 'pm-thumb' });
    const label = it.blank ? 'leere Seite'
      : `S. ${it.page}` + (it.y0 > 0 || it.y1 < 1 ? (it.y0 > 0 ? ' (unten)' : ' (oben)') : '') + (it.rot ? ` ⟳${it.rot}°` : '');
    const act = (sym, title, fn, dis) => el('button', { class: 'btn small', title, disabled: !!dis, onclick: fn }, sym);
    const t = el('div', { class: 'pm-tile' },
      el('div', { class: 'pm-thumbbox' }, thumb),
      el('div', { class: 'pm-label' }, `${i + 1}. ${label}`),
      el('div', { class: 'pm-btns' },
        act('◀', 'nach vorne', () => { [items[i - 1], items[i]] = [items[i], items[i - 1]]; draw(); }, i === 0),
        act('▶', 'nach hinten', () => { [items[i + 1], items[i]] = [items[i], items[i + 1]]; draw(); }, i === items.length - 1),
        act('⟳', 'drehen', () => { it.rot = ((it.rot || 0) + 90) % 360; draw(); }, it.blank),
        act('✂', 'teilen', () => split(i), it.blank),
        act('＋', 'leere Seite dahinter', () => { items.splice(i + 1, 0, { blank: true }); draw(); }),
        act('✕', 'entfernen', () => { items.splice(i, 1); draw(); })));
    drawThumb(thumb, it);
    return t;
  };

  const split = async (i) => {
    const it = items[i];
    const y = await pickSplit(it);
    if (y == null) return;
    items.splice(i, 1, { ...it, y1: y }, { ...it, y0: y });
    draw();
  };

  const save = async () => {
    if (!items.length) { toast('Keine Seiten übrig.'); return; }
    const name = await promptText('Name des neuen Hefts', `${book.name} (bearbeitet)`);
    if (!name) return;
    let last = 0;
    try {
      const blob = await exportPages(items, viewer, (k, n) => {
        if (k === 0 || k === n || performance.now() - last > 1500) { last = performance.now(); toast(`Heft wird erstellt … ${k}/${n} Seiten`, 1800); }
      });
      close();
      await importPdf(blob, name + '.pdf', 'heft');
    } catch (e) {
      console.error(e);
      toast('Speichern fehlgeschlagen: ' + e.message, 4000);
    }
  };

  draw();
}

async function drawThumb(canvas, it) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(THUMB_W * dpr);
  if (it.blank) {
    canvas.width = w; canvas.height = Math.round(w * 1.414);
    const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const src = await renderPage(it.bookId, it.page, w);
  const top = Math.round(it.y0 * src.height), h = Math.max(1, Math.round((it.y1 - it.y0) * src.height));
  const turned = it.rot === 90 || it.rot === 270;
  canvas.width = turned ? h : src.width; canvas.height = turned ? src.width : h;
  const c = canvas.getContext('2d');
  c.translate(canvas.width / 2, canvas.height / 2);
  c.rotate(((it.rot || 0) * Math.PI) / 180);
  c.drawImage(src, 0, top, src.width, h, -src.width / 2, -h / 2, src.width, h);
}

// Teilungsstelle wählen: Seite antippen, die App rastet zwischen zwei Notenzeilen ein
async function pickSplit(it) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.min(480, window.innerWidth - 80);
  const src = await renderPage(it.bookId, it.page, Math.round(cssW * dpr));
  const bands = await getBands(it.bookId, it.page);
  const cuts = bands.slice(0, -1).map((b) => b.y1).filter((y) => y > it.y0 + 0.02 && y < it.y1 - 0.02);
  const top = it.y0 * src.height, h = (it.y1 - it.y0) * src.height;
  const cv = el('canvas', { class: 'pm-split' });
  cv.width = src.width; cv.height = Math.round(h);
  cv.style.width = cssW + 'px';
  let chosen = cuts.length ? cuts[Math.floor(cuts.length / 2)] : (it.y0 + it.y1) / 2;
  const paint = () => {
    const c = cv.getContext('2d');
    c.drawImage(src, 0, top, src.width, h, 0, 0, src.width, h);
    c.strokeStyle = 'rgba(0,150,80,0.5)'; c.lineWidth = 1 * dpr; c.setLineDash([6 * dpr, 6 * dpr]);
    for (const y of cuts) { const yy = (y - it.y0) * src.height; c.beginPath(); c.moveTo(0, yy); c.lineTo(cv.width, yy); c.stroke(); }
    c.setLineDash([]);
    const yy = (chosen - it.y0) * src.height;
    c.strokeStyle = '#d32f2f'; c.lineWidth = 3 * dpr;
    c.beginPath(); c.moveTo(0, yy); c.lineTo(cv.width, yy); c.stroke();
  };
  cv.addEventListener('pointerdown', (e) => {
    const r = cv.getBoundingClientRect();
    const y = it.y0 + ((e.clientY - r.top) / r.height) * (it.y1 - it.y0);
    // auf die nächste Zeilengrenze einrasten (wenn nah genug)
    const near = cuts.reduce((b, c) => (Math.abs(c - y) < Math.abs(b - y) ? c : b), Infinity);
    chosen = Math.abs(near - y) < 0.05 ? near : y;
    paint();
  });
  paint();
  const ok = await dialog({
    title: 'Seite teilen',
    body: el('div', {}, el('p', {}, 'Auf die Stelle tippen, an der geteilt werden soll (rot). Grün: erkannte Zeilengrenzen.'), el('div', { class: 'pm-splitbox' }, cv)),
    buttons: [{ label: 'Abbrechen', value: false }, { label: 'Teilen', value: true, primary: true }],
  });
  return ok ? Math.round(chosen * 10000) / 10000 : null;
}
