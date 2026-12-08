// Po-Chor-Pro-Feeder: Zusatz-Bereiche am PC – Archiv (Sicherung und Auslagerung) und Register erstellen.
// Wird nur geladen, wenn die App im Feeder-Fenster läuft: Der Feeder-Server setzt window.PoChorFeeder
// in die Seite. Auf Tablet und Web ändert sich nichts.
import { db } from './db.js';
import { listBooks, getBook, saveBook, emptyBook, listSetlists, getSettings, saveSettings, bookHash } from './store.js';
import { el, toast, dialog, ask } from './ui.js';
import { forgetDoc } from './pdf.js';
import { forgetBands } from './lines.js';

const F = window.PoChorFeeder;
let app = null;            // { importPdf, applyPack, refresh } aus app.js
let data = null;           // Antwort von /api/archiv
let panel = null;
let pollTimer = null;
let handledJob = null;     // Startzeit des Register-Laufs, dessen Ergebnis schon übernommen ist
let hiddenJob = null;      // Startzeit des Laufs, dessen Bericht ausgeblendet wurde
let busy = false;

// ---------- Verbindung zum Feeder-Server ----------
async function api(path, { method = 'GET', json, body, raw } = {}) {
  const headers = { 'X-Feeder-Token': F.token };
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  let r;
  try { r = await fetch('/api/' + path, { method, headers, body, cache: 'no-store' }); } catch (e) {
    throw new Error('Feeder antwortet nicht (Programm beendet?)');
  }
  if (raw) {
    if (!r.ok) { let m = 'HTTP ' + r.status; try { m = (await r.json()).fehler || m; } catch (_) {} throw new Error(m); }
    return r;
  }
  const t = await r.text();
  let d = null;
  try { d = t ? JSON.parse(t) : null; } catch (_) { d = { fehler: t }; }
  if (!r.ok) throw new Error((d && d.fehler) || ('HTTP ' + r.status));
  return d;
}
const q = encodeURIComponent;


export async function initFeeder(hooks) {
  app = hooks;
  document.title = 'Po-Chor-Pro-Feeder';
  document.body.classList.add('is-feeder');
  const settingsBtn = document.getElementById('btn-settings');
  settingsBtn.before(el('button', { class: 'btn', id: 'btn-feeder', onclick: () => openPanel() }, '🗄 Archiv'),
    el('button', { class: 'btn', id: 'btn-tablets', onclick: () => openTabletsPanel() }, '📱 Tablets'));
  // Lebenszeichen: daran merkt der Feeder, dass das Fenster noch offen ist
  setInterval(() => api('lebt').catch(() => {}), 5000);
  api('lebt').catch(() => {});
  let st;
  try { st = await api('status'); } catch (e) { toast(e.message, 5000); return; }
  if (!st.archiv) {
    if (await chooseArchive(st, true)) openPanel();
    return;
  }
  await syncPaket();
  if (st.register && st.register.laeuft) openPanel();
}

// Bereich „Tablets“ (eigene Datei, wird erst bei Bedarf geladen)
async function openTabletsPanel() {
  try {
    const m = await import('./feeder-tablets.js');
    await m.openTablets({
      api,
      async backupToArchive(book) { if (!data) data = await api('archiv'); await backupBook(book); },
    });
  } catch (e) { toast('Tablets: ' + e.message, 5000); }
}

// Register-Paket aus dem Archiv als Paket der App merken: neu geholte Hefte bekommen ihr Register
async function syncPaket() {
  try {
    const p = await api('register/paket');
    if (p && p.buecher) await db.put('settings', 'registerPack', p);
  } catch (e) { console.warn('Register-Paket', e); }
}

// ---------- Archiv-Ordner ----------
async function chooseArchive(st, first) {
  st = st || await api('status');
  const input = el('input', { type: 'text', class: 'feeder-path', value: st.archiv || st.vorschlag || '' });
  const err = el('p', { class: 'sf-warn', hidden: true });
  const browse = async () => {
    const r = await api('ordner-waehlen', { method: 'POST', json: { start: input.value, titel: 'Archiv-Ordner wählen' } });
    if (r.pfad) input.value = r.pfad;
    else if (r.fehler) { err.textContent = 'Ordner-Auswahl geht nicht: ' + r.fehler; err.hidden = false; }
  };
  // Optional: vorhandenes Archiv (z. B. von einem früheren Ort) hierher kopieren – das Original bleibt
  const takeCb = el('input', { type: 'checkbox' });
  const src = el('input', { type: 'text', class: 'feeder-path', placeholder: 'Ordner des vorhandenen Archivs' });
  const browseSrc = async () => {
    const r = await api('ordner-waehlen', { method: 'POST', json: { start: src.value, titel: 'Vorhandenes Archiv wählen' } });
    if (r.pfad) { src.value = r.pfad; takeCb.checked = true; }
  };
  const body = el('div', {},
    first ? el('p', {}, 'Willkommen im Po-Chor-Pro-Feeder. Wähle zuerst den Archiv-Ordner: Dort liegen alle Hefte als PDF-Dateien mit ihren Registern und Eintragungen – als Sicherung und zum Auslagern selten gebrauchter Hefte.') : null,
    el('p', { class: 'meta' }, 'Im Ordner entstehen „buecher“ (PDFs, auch in Unterordnern), „register“ (Texterkennung) und „register-paket.json“. Ein vorhandener Ordner mit diesen Teilen wird einfach weiterbenutzt.'),
    el('div', { class: 'row' }, input, el('button', { class: 'btn', onclick: browse }, 'Durchsuchen …')),
    el('label', { class: 'check' }, takeCb, 'Vorhandenes Archiv übernehmen … (wird in diesen Ordner kopiert, das Original bleibt unverändert)'),
    el('div', { class: 'row' }, src, el('button', { class: 'btn', onclick: browseSrc }, 'Durchsuchen …')),
    err);
  for (;;) {
    const ok = await dialog({ title: first ? 'Archiv-Ordner wählen' : 'Archiv-Ordner wechseln', body,
      buttons: [{ label: 'Abbrechen', value: false }, { label: 'Übernehmen', value: true, primary: true }] });
    if (!ok) return false;
    try {
      if (takeCb.checked && src.value.trim()) await copyArchive(src.value, input.value);
      else await api('archiv/ordner', { method: 'POST', json: { pfad: input.value } });
      await syncPaket();
      toast('Archiv: ' + input.value, 3000);
      return true;
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  }
}

// Kopieren mit Fortschritt; danach ist das Ziel das Archiv
async function copyArchive(quelle, ziel) {
  await api('archiv/uebernehmen', { method: 'POST', json: { quelle, ziel } });
  const text = el('p', {}, 'Wird kopiert …');
  const bar = el('div', { class: 'feeder-bar' }, el('div', { style: 'width:0%' }));
  let result = null;
  await dialog({
    title: 'Vorhandenes Archiv übernehmen', body: el('div', {}, text, bar), buttons: [],
    onOpen: (box, close) => {
      const tick = async () => {
        let u;
        try { u = await api('archiv/uebernahme'); } catch (e) { u = { laeuft: false, fehler: e.message }; }
        if (u.gesamt) {
          bar.firstChild.style.width = Math.round(100 * u.kopiert / u.gesamt) + '%';
          text.textContent = `${Math.round(u.kopiert / 1e6)} von ${Math.round(u.gesamt / 1e6)} MB · ${u.datei}`;
        }
        if (u.laeuft) { setTimeout(tick, 700); return; }
        result = u; close(true);
      };
      tick();
    },
  });
  if (!result) throw new Error('Das Kopieren läuft im Hintergrund weiter. Bitte „Übernehmen“ erneut drücken, wenn es fertig ist (schon Kopiertes wird übersprungen).');
  if (result.fehler) throw new Error('Übernahme fehlgeschlagen: ' + result.fehler);
  toast(`Archiv übernommen: ${result.ergebnis.dateien} Dateien kopiert`, 4000);
}

// ---------- Archiv-Fenster ----------
async function openPanel() {
  if (!panel) {
    panel = el('div', { id: 'feeder', class: 'feeder' });
    document.body.append(panel);
  }
  panel.hidden = false;
  await reload();
  const st = await api('register/status').catch(() => null);
  if (st) { if (st.laeuft) startPolling(); else renderJob(st); }
}
function closePanel() { if (panel) panel.hidden = true; app.refresh(); }

async function reload() {
  try { data = await api('archiv'); } catch (e) { toast(e.message, 4000); if (/Archiv-Ordner/.test(e.message)) await chooseArchive(null, true); return; }
  await render();
}

const fmtDate = (s) => s ? new Date(s).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
const sizeText = (b) => b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB';

function registerText(h) {
  switch (h.register) {
    case 'fertig': return [h.nummern ? `${h.nummern} Nr.` : '', h.titel ? `${h.titel} Titel` : ''].filter(Boolean).join(' · ') || 'im Paket';
    case 'ohne': return 'ohne Register';
    case 'leer': return 'nichts gefunden';
    case 'eigenes': return 'eigenes (aus der App)';
    case 'angefangen': return `angefangen (${h.erkannt}/${h.seiten} S.)`;
    default: return 'neu';
  }
}
const isNew = (h) => !h.doppelt && (h.register === 'neu' || h.register === 'angefangen');

async function render() {
  const books = await listBooks();
  const inApp = new Map(books.map((b) => [b.id, b]));
  const hashes = new Map();
  for (const b of books) hashes.set(b.id, await bookHash(b));
  const ids = new Set(data.hefte.map((h) => h.id));
  const onlyApp = books.filter((b) => !ids.has(b.id) && !b.missing);
  const neu = data.hefte.filter(isNew);
  const job = el('div', { id: 'feeder-job', class: 'feeder-job', hidden: true });
  const allNew = el('input', { type: 'checkbox', id: 'feeder-allesneu' });
  const rows = data.hefte.map((h) => {
    const b = inApp.get(h.id);
    let sich = '–';
    if (h.doppelt) sich = 'doppelt';
    else if (h.gesichert) sich = b && h.hash && hashes.get(h.id) !== h.hash ? `⚠ geändert seit ${fmtDate(h.gesichert)}` : fmtDate(h.gesichert);
    else if (b) sich = 'noch nicht';
    const cb = el('input', { type: 'checkbox', checked: h.ohneRegister, disabled: h.ohneFest || !!h.doppelt,
      title: h.ohneFest ? 'fest eingestellt (OHNE_REGISTER in tools/register_paket.py)' : 'Heft ohne Register (keine Nummern, kein Inhaltsverzeichnis)',
      onchange: (e) => toggleOhne(h, e.target.checked) });
    return el('tr', { class: h.doppelt ? 'dup' : '' },
      el('td', {}, el('div', { class: 'f-name' }, h.name), el('div', { class: 'meta' }, h.datei + (h.doppelt ? ` · gleiche Datei wie „${h.doppelt}“` : ''))),
      el('td', { class: 'num' }, String(h.seiten)),
      el('td', { class: 'c', title: b ? 'in der App' : 'nur im Archiv' }, b ? '✓' : '–'),
      el('td', {}, sich),
      el('td', { class: 'reg-' + h.register }, registerText(h)),
      el('td', { class: 'c' }, cb),
      el('td', { class: 'acts' },
        h.doppelt ? null : b
          ? [el('button', { class: 'btn small', onclick: () => run(() => backupBook(b), `„${b.name}“ gesichert`) }, 'Sichern'),
            el('button', { class: 'btn small', onclick: () => removeFromApp(b) }, 'Auslagern')]
          : el('button', { class: 'btn small', onclick: () => run(() => fetchBook(h).then(() => app.refresh()), `„${h.name}“ ist in der App`) }, 'In die App'),
        isNew(h) || (h.register === 'leer' && !h.doppelt) ? el('button', { class: 'btn small', onclick: () => startRegister([h.id]) }, 'Register erstellen') : null));
  });
  panel.replaceChildren(
    el('div', { class: 'help-bar' },
      el('b', {}, '🗄 Archiv'),
      el('span', { class: 'feeder-root', title: data.archiv }, data.archiv),
      el('span', { class: 'row' },
        el('button', { class: 'btn', onclick: async () => { if (await chooseArchive(null, false)) reload(); } }, 'Ordner wechseln'),
        el('button', { class: 'btn', onclick: () => closePanel() }, '✕ Schließen'))),
    el('div', { class: 'feeder-body' },
      el('div', { class: 'row feeder-actions' },
        el('button', { class: 'btn', onclick: () => readFolder() }, '📂 Noten-Ordner einlesen …'),
        el('button', { class: 'btn', onclick: () => run(backupAll, 'Alles gesichert') }, '💾 Alles sichern'),
        el('button', { class: 'btn', onclick: () => fetchAll() }, '⬇ Alle in die App holen'),
        el('button', { class: 'btn primary', onclick: () => (allNew.checked ? startRegister(null, true) : startRegister(neu.map((h) => h.id))) },
          `Register für neue Hefte erstellen (${neu.length})`),
        el('label', { class: 'check', title: 'Alle Hefte neu auswerten. Ersetzt auch Einträge mit Handkorrekturen; das alte Paket wird vorher gesichert.' },
          allNew, 'alles neu')),
      el('p', { class: 'meta' }, `${data.hefte.length} Hefte im Archiv · App-Sicherung: ${data.sicherung ? fmtDate(data.sicherung) : 'noch keine'} · „Auslagern“ entfernt ein Heft aus der App, PDF und Eintragungen bleiben im Archiv.`),
      job,
      onlyApp.length ? el('div', { class: 'sf-warn' },
        el('b', {}, `Nur in der App (${onlyApp.length}): `), onlyApp.map((b) => b.name).join(', '), ' ',
        el('button', { class: 'btn small', onclick: () => run(async () => { for (const b of onlyApp) await backupBook(b); }, 'Ins Archiv gesichert') }, 'Ins Archiv sichern')) : null,
      el('table', { class: 'feeder-table' },
        el('thead', {}, el('tr', {}, ...['Heft', 'Seiten', 'App', 'Gesichert', 'Register', 'Ohne Reg.', ''].map((t) => el('th', {}, t)))),
        el('tbody', {}, rows))));
}

// Aktion mit Sperre, Fehlermeldung und Neuaufbau
async function run(fn, done) {
  if (busy) { toast('Bitte warten – es läuft noch etwas.'); return; }
  busy = true;
  document.body.classList.add('feeder-busy');
  try { await fn(); if (done) toast(done, 2500); } catch (e) { console.error(e); await dialog({ title: 'Fehler', body: el('p', {}, e.message) }); }
  finally { busy = false; document.body.classList.remove('feeder-busy'); }
  await reload();
}

// ---------- Sichern, Holen, Auslagern ----------
async function backupBook(book) {
  const inArch = data.hefte.some((h) => h.id === book.id);
  if (!inArch) {
    const f = await db.get('files', book.id);
    if (!f) throw new Error(`„${book.name}“: Die PDF-Datei fehlt in der App.`);
    await api(`archiv/heft?id=${q(book.id)}&name=${q(book.name)}`, { method: 'POST', body: f });
    data.hefte.push({ id: book.id });
  }
  await api(`archiv/buch?id=${q(book.id)}`, { method: 'PUT', json: { buch: book, hash: await bookHash(book) } });
}

async function backupAll() {
  const books = (await listBooks()).filter((b) => !b.missing);
  for (const [i, b] of books.entries()) {
    toast(`Sichern … ${i + 1}/${books.length}`, 1200);
    await backupBook(b);
  }
  // App-Sicherung im Format von „Einstellungen → Sicherung speichern“ (lässt sich dort auch einlesen)
  await api('archiv/sicherung', { method: 'PUT', json: {
    app: 'posaunenchor-noten', version: 1, exported: new Date().toISOString(),
    settings: await getSettings(), books: (await db.all('books')).map((r) => r.value), setlists: await listSetlists(),
  } });
}

// Heft aus dem Archiv in die App: PDF und gesicherte Buchdaten; sonst neues Buch (Register aus dem Paket)
async function fetchBook(h) {
  const r = await api(`archiv/pdf?id=${q(h.id)}`, { raw: true });
  const pdf = new Blob([await r.arrayBuffer()], { type: 'application/pdf' });
  const sc = await api(`archiv/buch?id=${q(h.id)}`).catch(() => null);
  await db.put('files', h.id, pdf);
  forgetDoc(h.id);
  let book = await getBook(h.id);
  if (!book) {
    if (sc && sc.buch && sc.buch.id === h.id) book = { ...sc.buch };
    else { book = emptyBook(h.id, h.name, h.seiten); book.kind = 'book'; }
  }
  book.missing = false;
  await saveBook(book);
  await app.applyPack(book);
  const s = await getSettings();
  if (!s.mainBook && book.kind !== 'heft' && /choral/i.test(book.name)) await saveSettings({ mainBook: book.id });
  return book;
}

async function fetchAll() {
  const todo = [];
  for (const h of data.hefte) if (!h.doppelt && !(await getBook(h.id))) todo.push(h);
  if (!todo.length) { toast('Alle Hefte sind schon in der App.'); return; }
  const mb = Math.round(todo.reduce((s, h) => s + h.groesse, 0) / 1e6);
  if (!await ask('Alle in die App holen', `${todo.length} Hefte (${mb} MB) in die App holen?`, 'Holen')) return;
  await run(async () => {
    for (const [i, h] of todo.entries()) { toast(`In die App … ${i + 1}/${todo.length}: ${h.name}`, 1500); await fetchBook(h); }
    const s = await getSettings();
    if (!s.mainBook) { const b = (await listBooks()).find((x) => x.kind !== 'heft'); if (b) await saveSettings({ mainBook: b.id }); }
    await app.refresh();
  }, `${todo.length} Hefte in die App geholt`);
}

async function removeFromApp(book) {
  if (!await ask('Auslagern', `„${book.name}“ aus der App entfernen? PDF, Register und Eintragungen werden vorher ins Archiv gesichert und lassen sich jederzeit mit „In die App“ zurückholen.`, 'Auslagern')) return;
  await run(async () => {
    await backupBook(book);
    // erst entfernen, wenn die Sicherung im Archiv steht
    const sc = await api(`archiv/buch?id=${q(book.id)}`);
    if (!sc || !sc.buch || sc.hash !== await bookHash(book)) throw new Error('Sicherung im Archiv nicht bestätigt – das Heft bleibt in der App.');
    await db.del('files', book.id); await db.del('books', book.id);
    forgetDoc(book.id); forgetBands(book.id);
    for (const r of await db.all('bands')) if (String(r.key).startsWith(book.id + '|')) await db.del('bands', r.key);
    const s = await getSettings();
    if (s.mainBook === book.id) await saveSettings({ mainBook: null });
    await app.refresh();
  }, `„${book.name}“ ausgelagert (bleibt im Archiv)`);
}

async function readFolder() {
  const r = await api('ordner-waehlen', { method: 'POST', json: { titel: 'Noten-Ordner mit PDFs wählen' } });
  if (r.fehler) { toast('Ordner-Auswahl geht nicht: ' + r.fehler, 4000); return; }
  if (!r.pfad) return;
  let res = null;
  await run(async () => {
    toast('Ordner wird eingelesen …', 4000);
    res = await api('archiv/einlesen', { method: 'POST', json: { pfad: r.pfad } });
  });
  if (!res) return;
  await dialog({ title: 'Noten-Ordner eingelesen', body: el('div', {},
    el('p', {}, res.neu.length ? `${res.neu.length} neue Hefte ${res.kopiert ? 'ins Archiv kopiert' : 'gefunden'}.` : 'Keine neuen Hefte.'),
    res.neu.length ? el('ul', {}, res.neu.map((n) => el('li', {}, n))) : null,
    res.vorhanden.length ? el('p', { class: 'meta' }, `${res.vorhanden.length} schon im Archiv (gleiche Datei, evtl. anderer Name) – übersprungen.`) : null,
    res.neu.length ? el('p', { class: 'meta' }, 'Für neue Hefte: „Register für neue Hefte erstellen“. Danach sind sie auch in der App.') : null) });
}

// ---------- Ohne Register ----------
async function toggleOhne(h, on) {
  await run(async () => {
    const r = await api('archiv/ohne-register', { method: 'POST', json: { name: h.regName, wert: on } });
    await syncPaket();
    const book = await getBook(h.id);
    if (book) {
      if (!on) { delete book.ohneRegister; await saveBook(book); }
      if (r.eintrag) await app.applyPack(book, { buecher: { [book.name]: r.eintrag } });
    }
  }, on ? `„${h.name}“: ohne Register` : `„${h.name}“: Register wieder erlaubt`);
}

// ---------- Register erstellen ----------
async function startRegister(ids, allesNeu = false) {
  if (!allesNeu && (!ids || !ids.length)) { toast('Keine neuen Hefte im Archiv.'); return; }
  if (allesNeu && !await ask('Alle Register neu erstellen?', 'Alle Hefte werden neu ausgewertet; auch Einträge mit Handkorrekturen im Register-Paket werden ersetzt. Das alte Paket wird vorher als Sicherheitskopie gespeichert. In der App kommen nur fehlende Nummern und Titel dazu.', 'Alles neu', true)) return;
  try {
    await api('register/start', { method: 'POST', json: { ids: ids || [], allesNeu } });
    startPolling();
  } catch (e) { toast(e.message, 4000); }
}

function startPolling() {
  clearInterval(pollTimer);
  const tick = async () => {
    let st;
    try { st = await api('register/status'); } catch (e) { return; }
    if (!st) { clearInterval(pollTimer); return; }
    renderJob(st);
    if (!st.laeuft) {
      clearInterval(pollTimer);
      if (st.ergebnis && handledJob !== st.gestartet) { handledJob = st.gestartet; await takeOver(st); }
      else await reload();
      renderJob(st);
    }
  };
  pollTimer = setInterval(tick, 1000);
  tick();
}

function renderJob(st) {
  const box = document.getElementById('feeder-job');
  if (!box || !st) return;
  box.hidden = !st.laeuft && hiddenJob === st.gestartet;
  if (box.hidden) return;
  const pct = st.seiten ? Math.round(100 * st.seite / st.seiten) : 0;
  const head = st.laeuft
    ? `${st.schritt}${st.anzahl > 1 ? ` · Heft ${st.nr}/${st.anzahl}` : ''}: ${st.heft}${st.seiten ? ` – Seite ${st.seite}/${st.seiten}` : ''}`
    : st.fehler ? `Fehler: ${st.fehler}` : st.abgebrochen ? 'Abgebrochen – schon erkannte Seiten bleiben gespeichert, beim nächsten Mal geht es dort weiter.' : 'Register-Erstellung fertig.';
  const logEl = el('pre', { class: 'feeder-log' }, st.log.slice(-60).join('\n'));
  box.replaceChildren(
    el('div', { class: 'row' }, el('b', {}, head),
      st.laeuft ? el('button', { class: 'btn small danger', onclick: () => api('register/abbrechen', { method: 'POST' }) }, 'Abbrechen')
        : el('button', { class: 'btn small', onclick: () => { box.hidden = true; hiddenJob = st.gestartet; } }, 'Ausblenden')),
    ...(st.laeuft && st.seiten ? [el('div', { class: 'feeder-bar' }, el('div', { style: `width:${pct}%` }))] : []),
    el('details', { open: !st.laeuft && !!st.fehler }, el('summary', {}, 'Bericht'), logEl));
  logEl.scrollTop = logEl.scrollHeight;
}

// Ergebnis direkt in die App: Paket merken, Hefte (falls nötig) holen, Register ergänzen
async function takeOver(st) {
  await syncPaket();
  data = await api('archiv');
  const lines = [];
  for (const [name, entry] of Object.entries(st.ergebnis.buecher || {})) {
    const h = data.hefte.find((x) => x.regName === name && !x.doppelt);
    if (!h) continue;
    let book = await getBook(h.id);
    if (!book) book = await fetchBook(h);
    await app.applyPack(book, { buecher: { [book.name]: entry } });
    book = await getBook(h.id);
    lines.push(`${h.name}: ${entry.ohneRegister ? 'ohne Register' : `${book.register.length} Liednummern, ${(book.toc || []).length} Titel`}`);
  }
  await app.refresh();
  await render();
  const none = st.ergebnis.ohneEintrag || [];
  await dialog({ title: 'Register übernommen', body: el('div', {},
    lines.length ? el('ul', {}, lines.map((t) => el('li', {}, t))) : el('p', {}, 'Keine neuen Register.'),
    none.length ? el('p', { class: 'meta' }, `Nichts Verwertbares gefunden (bzw. schon im Paket): ${none.join(', ')}`) : null,
    el('p', { class: 'meta' }, 'Das Register-Paket im Archiv (register-paket.json) ist ebenfalls aktualisiert – für Tablets über „Einstellungen → Register-Paket einlesen“ oder ein Teilen-Paket.')) });
}
