// Po-Chor-Pro-Feeder: Bereich „📱 Tablets“ – Tablet-Verbindung im WLAN, Koppeln, iPad einrichten,
// Regal je Tablet (hinschieben, zurückholen, auslagern), Register-Paket, Setlisten, Cloud-Ordner.
// Die Arbeit erledigt die App auf dem Tablet (js/tablet-link.js); hier werden nur Aufgaben eingestellt.
import { listBooks, listSetlists, getBook } from './store.js';
import { el, toast, dialog, ask } from './ui.js';

let H = null;              // { api, backupToArchive } aus feeder.js
let panel = null;
let st = null;             // /api/lan/status
let arch = null;           // /api/archiv
let timer = null;
let lastSig = '';
const selected = new Map();    // tablet-ID → Set der markierten Buch-IDs
const open = new Set();        // aufgeklappte Regale

const sizeText = (b) => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB';
const fmtTime = (s) => s ? new Date(s).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

function loadQrLib() {
  if (window.qrcode) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/qr/qrcode.js'; s.onload = () => res(); s.onerror = () => rej(new Error('QR-Bibliothek fehlt'));
    document.head.append(s);
  });
}
async function qrSvg(text, cell = 6) {
  await loadQrLib();
  const q = window.qrcode(0, 'M');
  q.addData(text);
  q.make();
  return el('div', { class: 'qr', html: q.createSvgTag({ cellSize: cell, margin: 3, scalable: true }) });
}

export async function openTablets(helpers) {
  H = helpers;
  if (!panel) {
    panel = el('div', { id: 'feeder-tablets', class: 'feeder' });
    document.body.append(panel);
  }
  panel.hidden = false;
  lastSig = '';
  await refresh(true);
  clearInterval(timer);
  timer = setInterval(() => { if (!panel.hidden) refresh(false); }, 2000);
}
function closePanel() { panel.hidden = true; clearInterval(timer); }

async function refresh(fresh) {
  try {
    st = await H.api('lan/status' + (fresh ? '?frisch=1' : ''));
    if (fresh || !arch) arch = await H.api('archiv').catch(() => ({ hefte: [] }));
  } catch (e) { toast(e.message, 4000); return; }
  // nur neu zeichnen, wenn sich etwas geändert hat (sonst springen Markierungen und Scrollstand)
  const sig = JSON.stringify(st, (k, v) => (k === 'vorSek' ? undefined : v)) + (arch.hefte || []).length;
  const finished = (st.tablets || []).some((t) => t.aufgaben.some((a) => a.status === 'fertig' && a.ende && !seenDone.has(a.id)));
  if (finished) {
    for (const t of st.tablets) for (const a of t.aufgaben) if (a.status === 'fertig') seenDone.add(a.id);
    arch = await H.api('archiv').catch(() => arch);
  }
  if (sig === lastSig && !fresh && !finished) { updateAges(); return; }
  lastSig = sig;
  render();
}
const seenDone = new Set();

function updateAges() {
  for (const t of st.tablets || []) {
    const e = panel.querySelector(`[data-age="${t.id}"]`);
    if (e) e.textContent = ageText(t);
  }
}
function ageText(t) {
  if (t.online) return 'online';
  if (t.vorSek != null) return `zuletzt vor ${t.vorSek < 120 ? t.vorSek + ' s' : Math.round(t.vorSek / 60) + ' min'}`;
  return t.zuletzt ? `zuletzt ${fmtTime(t.zuletzt)}` : 'noch nie gemeldet';
}

// ---------- Aufbau ----------
function render() {
  const scroll = panel.querySelector('.feeder-body')?.scrollTop || 0;
  panel.replaceChildren(
    el('div', { class: 'help-bar' },
      el('b', {}, '📱 Tablets'),
      el('span', { class: 'feeder-root' }, st.an ? `Tablet-Verbindung an · ${st.adressen.join(', ')}` : 'Tablet-Verbindung aus'),
      el('span', { class: 'row' }, el('button', { class: 'btn', onclick: () => closePanel() }, '✕ Schließen'))),
    el('div', { class: 'feeder-body' }, connBox(), ...(st.tablets || []).map(tabletCard),
      !(st.tablets || []).length ? el('p', { class: 'meta' }, 'Noch kein Tablet gekoppelt. Verbindung einschalten, dann „Tablet koppeln“ – beim iPad vorher „iPad einrichten“.') : null));
  panel.querySelector('.feeder-body').scrollTop = scroll;
}

function connBox() {
  const pub = (st.netzprofile || []).filter((p) => /public|öffentlich/i.test(p.kategorie));
  return el('div', { class: 'lan-conn' },
    el('div', { class: 'row lan-head' },
      el('span', { class: st.an ? 'lan-dot on' : 'lan-dot' }),
      el('b', {}, st.an ? 'Tablet-Verbindung ist an' : 'Tablet-Verbindung ist aus'),
      el('button', { class: st.an ? 'btn' : 'btn primary', onclick: () => toggle() }, st.an ? 'Ausschalten' : 'Einschalten')),
    st.an
      ? el('p', { class: 'meta' }, `Erreichbar im WLAN unter ${st.adressen.join(', ')} bzw. ${st.rechner}.local (Port ${st.port}). Prüfcode des Zertifikats: `, el('b', {}, st.pruefcode), st.test ? ' · TESTBETRIEB ohne Verschlüsselung' : '')
      : el('p', { class: 'meta' }, 'Nur wenn eingeschaltet, erreichen gekoppelte Tablets im selben WLAN den Feeder – und nur mit ihrem eigenen Schlüssel. Beim Beenden des Feeders geht sie aus.'),
    st.fehler ? el('p', { class: 'sf-warn' }, st.fehler) : null,
    pub.length ? el('p', { class: 'sf-warn' }, `Das Netzwerk „${pub.map((p) => p.name).join(', ')}“ ist in Windows als „Öffentlich“ eingestuft – dort lässt die Firewall keine Tablets herein. Abhilfe: Windows-Einstellungen → Netzwerk und Internet → WLAN → (Netzwerk) → Netzwerkprofiltyp „Privat“.`) : null,
    el('div', { class: 'row feeder-actions' },
      el('button', { class: 'btn', disabled: !st.an, onclick: () => pairDialog() }, '➕ Tablet koppeln'),
      el('button', { class: 'btn', disabled: !st.an, onclick: () => ipadDialog() }, '📲 iPad einrichten'),
      el('button', { class: 'btn', onclick: () => cloudDialog() }, '☁ An Cloud-Ordner senden …')));
}

async function toggle() {
  const on = !st.an;
  if (on && !localStorage.getItem('feeder-fw-erklaert') && !st.test) {
    const ok = await ask('Tablet-Verbindung einschalten',
      'Beim ersten Einschalten fragt Windows nach Administratorrechten: Der Feeder legt eine Firewall-Freigabe an – eingehend, nur für dieses Programm, nur in privaten Netzwerken (Heim-WLAN), Ports 8724 und 8725. Danach ist keine Abfrage mehr nötig.', 'Weiter');
    if (!ok) return;
    localStorage.setItem('feeder-fw-erklaert', '1');
  }
  toast(on ? 'Tablet-Verbindung wird eingeschaltet …' : 'Wird ausgeschaltet …', 2500);
  try { st = await H.api('lan/schalten', { method: 'POST', json: { an: on } }); }
  catch (e) { await dialog({ title: 'Tablet-Verbindung', body: el('p', {}, e.message) }); }
  lastSig = '';
  await refresh(true);
}

// ---------- Koppeln ----------
async function pairDialog() {
  let p;
  try { p = await H.api('lan/koppeln', { method: 'POST' }); } catch (e) { toast(e.message, 4000); return; }
  const qr = await qrSvg(p.qr, 7);
  const count = el('span');
  const state = el('p', { class: 'lan-pair-state' }, 'Warte auf das Tablet …');
  let poll = null;
  await dialog({
    title: 'Tablet koppeln',
    body: el('div', { class: 'lan-pair' },
      qr,
      el('div', {},
        el('p', {}, 'Auf dem Tablet in der Po-Chor-Pro-App: ', el('b', {}, 'Einstellungen → Mit Feeder verbinden → 📷 QR-Code fotografieren'), '.'),
        el('p', { class: 'meta' }, 'Oder dort von Hand eingeben:'),
        el('p', { class: 'lan-code' }, el('span', { class: 'meta' }, 'Adresse '), p.adresse, el('br'), el('span', { class: 'meta' }, 'Code '), p.code.replace(/(\d{3})(\d{3})/, '$1 $2')),
        el('p', { class: 'meta' }, 'Prüfcode (zum Vergleichen, wenn das Tablet danach fragt): ', el('b', {}, p.pruefcode)),
        el('p', { class: 'meta' }, 'Der Code gilt ', count, ' und nur für ein Tablet.'),
        state)),
    buttons: [{ label: 'Schließen', value: null }],
    onOpen: (box, close) => {
      const tick = async () => {
        const left = Math.max(0, p.bis - Date.now() / 1000);
        count.textContent = `noch ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} min`;
        try {
          const s = await H.api('lan/status');
          const k = s.kopplung;
          if (k && k.gekoppelt) {
            state.textContent = `✓ „${k.gekoppelt}“ ist gekoppelt.`; state.classList.add('ok');
            clearInterval(poll); setTimeout(() => close(true), 1800);
          } else if (!k && left <= 0) { state.textContent = 'Code abgelaufen – bitte neu öffnen.'; clearInterval(poll); }
        } catch (_) {}
      };
      poll = setInterval(tick, 1500);
      tick();
    },
  });
  clearInterval(poll);
  H.api('lan/koppeln-ende', { method: 'POST' }).catch(() => {});
  lastSig = '';
  refresh(true);
}

// ---------- iPad einrichten ----------
function step(n, title, text, svg) {
  return el('div', { class: 'lan-step' }, el('span', { class: 'lan-n' }, String(n)), el('div', {}, el('b', {}, title), el('p', {}, text), svg ? el('div', { class: 'lan-pic', html: svg }) : null));
}
const row = (y, t, on, toggle) => `<rect x="10" y="${y}" width="220" height="24" rx="6" fill="${on ? '#e8f0fe' : '#fff'}" stroke="#ddd"/><text x="20" y="${y + 16}" font-size="11" font-family="system-ui">${t}</text>`
  + (toggle != null ? `<rect x="188" y="${y + 5}" width="30" height="14" rx="7" fill="${toggle ? '#34c759' : '#ccc'}"/><circle cx="${toggle ? 211 : 195}" cy="${y + 12}" r="5.5" fill="#fff"/>` : `<text x="214" y="${y + 17}" font-size="12" fill="#999">›</text>`);
const pic = (inner) => `<svg viewBox="0 0 240 96" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="238" height="94" rx="10" fill="#fafafa" stroke="#bbb"/>${inner}</svg>`;

async function ipadDialog() {
  const url = `http://${st.adressen[0]}:${st.setupPort}/`;
  const qr = await qrSvg(url, 6);
  await dialog({
    title: 'iPad einrichten (einmalig)',
    body: el('div', { class: 'lan-ipad' },
      el('div', { class: 'lan-pair' }, qr, el('div', {},
        el('p', {}, 'Mit der ', el('b', {}, 'Kamera-App des iPads'), ' diesen Code scannen und den Link antippen – Safari öffnet die Einrichtungsseite mit derselben Anleitung.'),
        el('p', { class: 'meta' }, 'Oder in Safari eintippen: ', el('b', {}, url)),
        el('p', { class: 'meta' }, 'Wozu? Das iPad bekommt das Stammzertifikat dieses PCs, damit die App verschlüsselt mit dem Feeder sprechen kann. Es gilt nur für Adressen im eigenen WLAN; der geheime Schlüssel bleibt auf dem PC. Prüfcode: ', el('b', {}, st.pruefcode)))),
      el('div', { class: 'lan-steps' },
        step(1, 'Profil laden', 'Auf der Seite „Profil laden“ tippen → „Erlauben“ → „Schließen“.', pic(row(10, 'Konfigurationsprofil laden?', false) + '<rect x="40" y="48" width="70" height="24" rx="6" fill="#fff" stroke="#ddd"/><text x="52" y="64" font-size="11">Ignorieren</text><rect x="130" y="48" width="70" height="24" rx="6" fill="#0a84ff"/><text x="146" y="64" font-size="11" fill="#fff">Erlauben</text>')),
        step(2, 'Profil installieren', 'Einstellungen → oben „Profil geladen“ (oder Allgemein → VPN und Geräteverwaltung) → Po-Chor-Pro-Feeder → Installieren → Code → Installieren → Fertig.', pic(row(10, 'Profil geladen', true) + row(40, 'Allgemein', false) + row(66, 'VPN und Geräteverwaltung', false))),
        step(3, 'Vertrauen einschalten', 'Einstellungen → Allgemein → Info → ganz unten „Zertifikatsvertrauenseinstellungen“ → Schalter bei Po-Chor-Pro-Feeder an → Fortfahren.', pic(row(10, 'Zertifikatsvertrauenseinstellungen', true) + row(52, 'Po-Chor-Pro-Feeder …', false, true))),
        step(4, 'Prüfen und koppeln', 'Auf der Einrichtungsseite „Verbindung prüfen“: Es erscheint „✓ Verbindung klappt“. Dann hier „Tablet koppeln“ und in der App den QR-Code fotografieren.', null)),
      el('details', {}, el('summary', {}, 'Zertifikat später wieder entfernen'),
        el('p', { class: 'meta' }, 'Auf dem iPad: Einstellungen → Allgemein → VPN und Geräteverwaltung → Po-Chor-Pro-Feeder → Profil entfernen. In der App: Einstellungen → Vom Feeder trennen. Im Feeder das Tablet mit „Entfernen“ löschen.'))),
    buttons: [{ label: 'Schließen', value: null }],
  });
}

// ---------- Ein Tablet ----------
function shelfRows(t) {
  const inv = t.inventar && t.inventar.buecher ? t.inventar.buecher : null;
  const tab = new Map((inv || []).map((b) => [b.id, b]));
  const rows = [];
  for (const h of arch.hefte || []) if (!h.doppelt) rows.push({ id: h.id, name: h.name, h, t: tab.get(h.id), seiten: h.seiten, groesse: h.groesse });
  for (const b of inv || []) if (!rows.some((r) => r.id === b.id)) rows.push({ id: b.id, name: b.name, h: null, t: b, seiten: b.pages });
  for (const r of rows) {
    const s = t.sync[r.id];
    r.sync = s;
    r.tChanged = !!(r.t && s && r.t.hash !== s.tablet);
    r.aChanged = !!(r.h && s && r.h.hash && r.h.hash !== s.archiv);
    r.differs = !!(r.t && r.h && !s && r.h.hash && r.t.hash !== r.h.hash);
    r.task = t.aufgaben.find((a) => a.buch === r.id && (a.status === 'offen' || a.status === 'laeuft'));
  }
  rows.sort((a, b) => (!!b.t - !!a.t) || a.name.localeCompare(b.name, 'de'));
  return { rows, known: !!inv };
}

const TYP = { hinschieben: 'Hinschieben', zurueckholen: 'Zurückholen', auslagern: 'Auslagern', paket: 'Register-Paket', setlisten: 'Setlisten' };
const STATUS = { offen: 'wartet', laeuft: 'läuft', fertig: '✓ fertig', fehler: '✗ Fehler', abgebrochen: 'abgebrochen' };

function taskList(t) {
  const act = t.aufgaben.filter((a) => a.status === 'offen' || a.status === 'laeuft');
  const recent = t.aufgaben.filter((a) => !(a.status === 'offen' || a.status === 'laeuft')).slice(-6).reverse();
  if (!act.length && !recent.length) return null;
  const line = (a) => {
    const p = a.fortschritt && a.fortschritt.gesamt ? Math.round(100 * a.fortschritt.fertig / a.fortschritt.gesamt) : null;
    return el('li', { class: 'lan-task st-' + a.status },
      el('span', {}, `${TYP[a.typ] || a.typ}${a.name ? ': ' + a.name : ''}`),
      el('span', { class: 'meta' }, ` · ${STATUS[a.status] || a.status}${p != null && a.status === 'laeuft' ? ` ${p} %` : ''}${a.meldung ? ' · ' + a.meldung : ''}`),
      a.status === 'laeuft' && p != null ? el('div', { class: 'feeder-bar' }, el('div', { style: `width:${p}%` })) : null,
      a.status === 'offen' || a.status === 'laeuft' ? el('button', { class: 'btn small', onclick: () => taskCmd('aufgabe-weg', t, a) }, 'Abbrechen') : null,
      a.status === 'fehler' ? el('button', { class: 'btn small', onclick: () => taskCmd('aufgabe-wiederholen', t, a) }, 'Erneut') : null);
  };
  return el('div', { class: 'lan-tasks' },
    act.length && !t.online ? el('p', { class: 'meta' }, 'Die Aufträge warten, bis die App auf dem Tablet geöffnet ist (im selben WLAN).') : null,
    el('ul', {}, ...act.map(line), ...recent.map(line)),
    recent.length ? el('button', { class: 'btn small', onclick: () => H.api('lan/aufgabe-weg', { method: 'POST', json: { tablet: t.id, erledigte: true } }).then(() => refresh(true)) }, 'Erledigte ausblenden') : null);
}
async function taskCmd(cmd, t, a) {
  await H.api('lan/' + cmd, { method: 'POST', json: { tablet: t.id, id: a.id } }).catch((e) => toast(e.message));
  refresh(true);
}

function tabletCard(t) {
  const { rows, known } = shelfRows(t);
  const sel = selected.get(t.id) || new Set();
  selected.set(t.id, sel);
  const onTab = rows.filter((r) => r.t).length;
  const isOpen = open.has(t.id) || (st.tablets.length === 1 && !open.has('-' + t.id));
  const tr = (r) => {
    const cb = el('input', { type: 'checkbox', checked: sel.has(r.id), onchange: (e) => { if (e.target.checked) sel.add(r.id); else sel.delete(r.id); bulkBar.replaceWith(bulkBar = bulk()); } });
    const tabTxt = !r.t ? '–' : r.t.missing ? 'PDF fehlt' : r.tChanged ? '✓ geändert' : r.differs ? '✓ abweichend' : '✓';
    const archTxt = !r.h ? 'nur Tablet' : r.aChanged ? '✓ geändert' : '✓';
    const acts = r.task ? el('span', { class: 'meta' }, `${TYP[r.task.typ]} ${STATUS[r.task.status]}`)
      : [r.h ? el('button', { class: 'btn small', onclick: () => push(t, [r]) }, r.t ? 'Neu hinschieben' : 'Hinschieben') : null,
        r.t ? el('button', { class: 'btn small', onclick: () => fetchBack(t, [r], 'zurueckholen') }, r.h ? 'Zurückholen' : 'Ins Archiv') : null,
        r.t ? el('button', { class: 'btn small', onclick: () => fetchBack(t, [r], 'auslagern') }, 'Auslagern') : null];
    return el('tr', {},
      el('td', { class: 'c' }, cb),
      el('td', {}, el('div', { class: 'f-name' }, r.name), r.sync ? el('div', { class: 'meta' }, `abgeglichen ${fmtTime(r.sync.zeit)}`) : null),
      el('td', { class: 'num' }, r.seiten ? String(r.seiten) : ''),
      el('td', { class: r.tChanged || r.differs ? 'lan-warn' : '' }, tabTxt),
      el('td', { class: r.aChanged ? 'lan-warn' : '' }, archTxt),
      el('td', { class: 'acts' }, acts));
  };
  const bulk = () => {
    const chosen = rows.filter((r) => sel.has(r.id) && !r.task);
    return el('div', { class: 'row lan-bulk' },
      el('span', { class: 'meta' }, chosen.length ? `${chosen.length} markiert:` : 'Hefte markieren für mehrere auf einmal'),
      chosen.length ? [
        el('button', { class: 'btn small', onclick: () => push(t, chosen.filter((r) => r.h)) }, 'Hinschieben'),
        el('button', { class: 'btn small', onclick: () => fetchBack(t, chosen.filter((r) => r.t), 'zurueckholen') }, 'Zurückholen'),
        el('button', { class: 'btn small', onclick: () => fetchBack(t, chosen.filter((r) => r.t), 'auslagern') }, 'Auslagern'),
        el('button', { class: 'btn small', onclick: () => { sel.clear(); render(); } }, 'Markierung weg')] : null);
  };
  let bulkBar = bulk();
  const head = el('div', { class: 'row lan-tab-head' },
    el('span', { class: t.online ? 'lan-dot on' : 'lan-dot' }),
    el('b', { class: 'lan-tab-name' }, t.name),
    el('span', { class: 'meta', 'data-age': t.id }, ageText(t)),
    el('span', { class: 'meta' }, [t.geraet, t.version ? 'App ' + t.version : '', known ? `${onTab} Hefte auf dem Tablet` : ''].filter(Boolean).join(' · ')),
    el('span', { class: 'lan-grow' }),
    el('button', { class: 'btn small', onclick: () => pushPack(t) }, 'Register-Paket übertragen'),
    el('button', { class: 'btn small', onclick: () => setlistDialog(t) }, 'Setlisten & Notenhefte …'),
    el('button', { class: 'btn small', onclick: () => rename(t) }, 'Umbenennen'),
    el('button', { class: 'btn small danger', onclick: () => unpair(t) }, 'Entfernen'));
  return el('div', { class: 'lan-tablet' }, head, taskList(t),
    el('details', { open: isOpen, ontoggle: (e) => { if (e.target.open) { open.add(t.id); open.delete('-' + t.id); } else { open.delete(t.id); open.add('-' + t.id); } } },
      el('summary', {}, 'Regal: Tablet und Archiv'),
      !known ? el('p', { class: 'meta' }, 'Der Bestand des Tablets ist noch unbekannt – bitte die App auf dem Tablet öffnen (im selben WLAN).') : null,
      bulkBar,
      el('table', { class: 'feeder-table' },
        el('thead', {}, el('tr', {}, ...['', 'Heft', 'Seiten', 'Tablet', 'Archiv', ''].map((x) => el('th', {}, x)))),
        el('tbody', {}, rows.map(tr)))));
}

// ---------- Aufgaben einstellen (mit Rückfrage bei Konflikten) ----------
async function enqueue(t, typ, extra) {
  return H.api('lan/aufgabe', { method: 'POST', json: { tablet: t.id, typ, ...extra } });
}

async function push(t, rows) {
  if (!rows.length) return;
  const conflict = rows.filter((r) => r.t && (r.tChanged || r.differs));
  let skip = new Set();
  if (conflict.length) {
    const v = await dialog({
      title: 'Auf dem Tablet geändert',
      body: el('div', {},
        el('p', {}, `${conflict.length === 1 ? 'Dieses Heft wurde' : 'Diese Hefte wurden'} auf dem Tablet seit der letzten Übertragung geändert (Eintragungen, Register …). Beim Hinschieben würde der Stand aus dem Archiv das ersetzen:`),
        el('ul', {}, conflict.map((r) => el('li', {}, r.name))),
        el('p', { class: 'meta' }, 'Tipp: Erst „Zurückholen“ – dann ist der Stand vom Tablet im Archiv sicher.')),
      buttons: [{ label: 'Abbrechen', value: null }, { label: 'Erst zurückholen', value: 'zurueck' },
        rows.length > conflict.length ? { label: 'Diese überspringen', value: 'skip' } : null, { label: 'Trotzdem ersetzen', value: 'ersetzen', danger: true }],
    });
    if (!v) return;
    if (v === 'zurueck') { await fetchBack(t, conflict, 'zurueckholen', true); return; }
    if (v === 'skip') skip = new Set(conflict.map((r) => r.id));
  }
  let n = 0;
  for (const r of rows) {
    if (skip.has(r.id)) continue;
    await enqueue(t, 'hinschieben', { buch: r.id, name: r.name, seiten: r.seiten, kind: r.h && r.h.kind, pdf: !!(r.t && r.t.missing) });
    n++;
  }
  toast(`${n} ${n === 1 ? 'Heft wird' : 'Hefte werden'} hingeschoben${t.online ? '' : ' (sobald die App auf dem Tablet offen ist)'}`, 3000);
  refresh(true);
}

async function fetchBack(t, rows, typ, quiet = false) {
  if (!rows.length) return;
  const conflict = rows.filter((r) => r.h && r.h.hash && r.t && r.h.hash !== r.t.hash && (r.aChanged || !r.sync));
  if (conflict.length && !quiet) {
    const ok = await ask('Archiv hat einen anderen Stand',
      `Im Archiv ${conflict.length === 1 ? 'hat' : 'haben'} ${conflict.map((r) => '„' + r.name + '“').join(', ')} einen anderen Stand als auf dem Tablet (z. B. am PC bearbeitet). ${typ === 'auslagern' ? 'Beim Auslagern' : 'Beim Zurückholen'} übernimmt das Archiv die Eintragungen vom Tablet. Fortfahren?`, 'Fortfahren');
    if (!ok) return;
  }
  if (typ === 'auslagern' && !quiet) {
    const ok = await ask('Vom Tablet auslagern', `${rows.length === 1 ? `„${rows[0].name}“` : rows.length + ' Hefte'} vom Tablet entfernen? Vorher werden PDF und Eintragungen ins Archiv gesichert; entfernt wird erst, wenn die Sicherung bestätigt ist. Zurück aufs Tablet jederzeit mit „Hinschieben“.`, 'Auslagern');
    if (!ok) return;
  }
  for (const r of rows) await enqueue(t, typ, { buch: r.id, name: r.name });
  toast(`${rows.length} ${typ === 'auslagern' ? 'zum Auslagern' : 'zum Zurückholen'} eingestellt${t.online ? '' : ' (sobald die App auf dem Tablet offen ist)'}`, 3000);
  refresh(true);
}

async function pushPack(t) {
  if (!arch.paket) { toast('Im Archiv gibt es noch kein Register-Paket.'); return; }
  await enqueue(t, 'paket', { name: 'register-paket.json' });
  toast('Register-Paket wird übertragen', 2500);
  refresh(true);
}

async function rename(t) {
  const input = el('input', { type: 'text', value: t.name, maxlength: 60 });
  const ok = await dialog({ title: 'Tablet umbenennen', body: input, buttons: [{ label: 'Abbrechen', value: false }, { label: 'Speichern', value: true, primary: true }], onOpen: () => input.focus() });
  if (!ok || !input.value.trim()) return;
  await H.api('lan/tablet-umbenennen', { method: 'POST', json: { id: t.id, name: input.value.trim() } });
  refresh(true);
}

async function unpair(t) {
  if (!await ask('Tablet entfernen', `„${t.name}“ entkoppeln? Das Tablet kann sich danach nicht mehr mit dem Feeder verbinden (bis es neu gekoppelt wird). Hefte auf dem Tablet bleiben dort.`, 'Entfernen', true)) return;
  await H.api('lan/tablet-entfernen', { method: 'POST', json: { id: t.id } });
  selected.delete(t.id);
  refresh(true);
}

// ---------- Setlisten und Notenhefte ----------
async function setlistDialog(t) {
  const sls = await listSetlists();
  const books = await listBooks();
  const archIds = new Set((arch.hefte || []).filter((h) => !h.doppelt).map((h) => h.id));
  const heftIds = new Set([...books.filter((b) => b.kind === 'heft' && !b.missing).map((b) => b.id), ...(arch.hefte || []).filter((h) => h.kind === 'heft' && !h.doppelt).map((h) => h.id)]);
  const heftName = (id) => (books.find((b) => b.id === id) || (arch.hefte || []).find((h) => h.id === id) || {}).name || id;
  const inv = new Map(((t.inventar && t.inventar.buecher) || []).map((b) => [b.id, b]));
  const tabSl = new Map(((t.inventar && t.inventar.setlisten) || []).map((s) => [s.id, s]));
  if (!sls.length && !heftIds.size) { toast('Im Feeder gibt es noch keine Setlisten oder Notenhefte.'); return; }
  const slBoxes = sls.map((s) => ({ s, cb: el('input', { type: 'checkbox', checked: !tabSl.has(s.id) || (tabSl.get(s.id).updated || 0) < (s.updated || 0) }) }));
  const hBoxes = [...heftIds].map((id) => ({ id, cb: el('input', { type: 'checkbox', checked: !inv.has(id) }) }));
  const body = el('div', { class: 'lan-sl' },
    sls.length ? el('strong', {}, 'Setlisten') : null,
    el('ul', { class: 'share-list' }, slBoxes.map(({ s, cb }) => el('li', {}, el('label', { class: 'check' }, cb, s.name || 'Setliste',
      el('span', { class: 'meta' }, ` · ${(s.items || []).length} Stücke${tabSl.has(s.id) ? ((tabSl.get(s.id).updated || 0) < (s.updated || 0) ? ' · auf dem Tablet älter' : ' · schon auf dem Tablet') : ''}`))))),
    heftIds.size ? el('strong', {}, 'Notenhefte') : null,
    el('ul', { class: 'share-list' }, hBoxes.map(({ id, cb }) => el('li', {}, el('label', { class: 'check' }, cb, heftName(id),
      el('span', { class: 'meta' }, inv.has(id) ? ' · schon auf dem Tablet' : ''))))),
    el('p', { class: 'meta' }, 'Hefte, die eine Setliste braucht und die auf dem Tablet fehlen, werden mit hingeschoben. Gleichnamige Setlisten auf dem Tablet werden durch den Stand vom PC ersetzt.'));
  const ok = await dialog({ title: `Setlisten & Notenhefte → ${t.name}`, body, buttons: [{ label: 'Abbrechen', value: false }, { label: 'Übertragen', value: true, primary: true }] });
  if (!ok) return;
  const chosenSl = slBoxes.filter((x) => x.cb.checked).map((x) => x.s);
  const need = new Set(hBoxes.filter((x) => x.cb.checked).map((x) => x.id));
  for (const s of chosenSl) for (const it of s.items || []) if (it.bookId && !inv.has(it.bookId)) need.add(it.bookId);
  const missing = [];
  try {
    for (const id of need) {
      if (!archIds.has(id)) {
        const b = await getBook(id);
        if (!b || b.missing) { missing.push(heftName(id)); continue; }
        toast(`„${b.name}“ wird ins Archiv gesichert …`, 2000);
        await H.backupToArchive(b);
        archIds.add(id);
      }
      const h = (arch.hefte || []).find((x) => x.id === id);
      await enqueue(t, 'hinschieben', { buch: id, name: heftName(id), seiten: h ? h.seiten : (await getBook(id))?.pages, kind: heftIds.has(id) ? 'heft' : 'book' });
    }
    if (chosenSl.length) await enqueue(t, 'setlisten', { name: chosenSl.map((s) => s.name).join(', '), daten: chosenSl });
  } catch (e) { await dialog({ title: 'Fehler', body: el('p', {}, e.message) }); }
  toast(`Übertragung eingestellt: ${chosenSl.length} Setlisten, ${need.size} Hefte${missing.length ? ` (fehlt im Feeder: ${missing.join(', ')})` : ''}`, 4000);
  arch = await H.api('archiv').catch(() => arch);
  refresh(true);
}

// ---------- Cloud-Ordner ----------
async function cloudDialog() {
  const status = await H.api('status');
  const hefte = (arch.hefte || []).filter((h) => !h.doppelt);
  if (!hefte.length) { toast('Das Archiv ist leer.'); return; }
  const boxes = hefte.map((h) => ({ h, cb: el('input', { type: 'checkbox' }) }));
  const info = el('p', { class: 'meta' });
  const upd = () => { const s = boxes.filter((x) => x.cb.checked); info.textContent = `${s.length} Hefte · etwa ${sizeText(s.reduce((a, x) => a + x.h.groesse, 0))}`; };
  for (const x of boxes) x.cb.addEventListener('change', upd);
  upd();
  const folder = el('input', { type: 'text', class: 'feeder-path', value: status.cloudOrdner || (status.cloudVorschlaege || [])[0] || '' });
  const browse = async () => { const r = await H.api('ordner-waehlen', { method: 'POST', json: { start: folder.value, titel: 'Cloud-Ordner wählen (iCloud Drive, OneDrive …)' } }); if (r.pfad) folder.value = r.pfad; };
  const body = el('div', {},
    el('p', {}, 'Ohne WLAN-Verbindung: Die gewählten Hefte samt Register und Eintragungen kommen als Teilen-Paket (eine ZIP-Datei) in einen Ordner, den das Tablet über die Cloud sieht.'),
    el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: () => { boxes.forEach((x) => (x.cb.checked = true)); upd(); } }, 'Alle'), el('button', { class: 'btn small', onclick: () => { boxes.forEach((x) => (x.cb.checked = false)); upd(); } }, 'Keine')),
    el('ul', { class: 'share-list lan-cloud-list' }, boxes.map(({ h, cb }) => el('li', {}, el('label', { class: 'check' }, cb, h.name, el('span', { class: 'meta' }, ` · ${sizeText(h.groesse)}`))))),
    info,
    el('div', { class: 'row' }, folder, el('button', { class: 'btn', onclick: browse }, 'Durchsuchen …')),
    (status.cloudVorschlaege || []).length ? el('div', { class: 'row' }, ...(status.cloudVorschlaege || []).map((p) => el('button', { class: 'btn small', onclick: () => (folder.value = p) }, p.split(/[\\/]/).pop()))) : null);
  const ok = await dialog({ title: 'An Cloud-Ordner senden', body, buttons: [{ label: 'Abbrechen', value: false }, { label: 'Paket erstellen', value: true, primary: true }] });
  if (!ok) return;
  const ids = boxes.filter((x) => x.cb.checked).map((x) => x.h.id);
  if (!ids.length) { toast('Keine Hefte gewählt.'); return; }
  toast('Paket wird erstellt …', 6000);
  let r;
  try { r = await H.api('lan/cloud', { method: 'POST', json: { ids, ordner: folder.value } }); }
  catch (e) { await dialog({ title: 'Fehler', body: el('p', {}, e.message) }); return; }
  await dialog({ title: 'Teilen-Paket gespeichert', body: el('div', {},
    el('p', {}, `${r.anzahl} Hefte, ${sizeText(r.groesse)}:`), el('p', { class: 'meta' }, r.pfad),
    el('p', {}, 'Auf dem iPad: Dateien-App → iCloud Drive (bzw. OneDrive) → die ZIP-Datei antippen und halten → Teilen → Po-Chor-Pro. Oder in der App: Einstellungen → Teilen-Paket einlesen und die Datei wählen.'),
    el('p', { class: 'meta' }, 'Das Register-Paket des Archivs ist mit drin. Vorhandene Hefte werden nur ergänzt, nichts wird überschrieben.')) });
}
