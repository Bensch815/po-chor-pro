// Tablet-Verbindung zum Po-Chor-Pro-Feeder auf dem PC (iPad-Web-App und Android-App).
//
// Koppeln: Einstellungen → „Mit Feeder verbinden“ → QR-Code aus „Tablet koppeln“ im Feeder fotografieren
// (oder Adresse und Code eintippen). Danach hat das Tablet einen eigenen Schlüssel und fragt, solange die
// App offen ist, alle paar Sekunden beim Feeder nach Aufgaben: Hefte hinschieben, Eintragungen
// zurückholen, auslagern, Register-Paket, Setlisten. PDFs gehen stückweise (mit Wiederaufnahme) und
// werden über die SHA-256-Prüfsumme kontrolliert.
//
// Verschlüsselung: Der Feeder ist seine eigene kleine Zertifizierungsstelle (nur fürs Heimnetz).
//   iPad: Stammzertifikat einmal als Profil installieren (Feeder → „iPad einrichten“).
//   Android: Die App lädt das Stammzertifikat beim Koppeln und prüft dessen Fingerabdruck aus dem
//   QR-Code; danach nimmt sie nur Server-Zertifikate an, die davon unterschrieben sind.
import { db } from './db.js';
import { getBook, saveBook, emptyBook, listBooks, listSetlists, saveSetlist, getSettings, saveSettings, bookHash } from './store.js';
import { el, toast, dialog, ask } from './ui.js';
import { forgetDoc } from './pdf.js';
import { forgetBands } from './lines.js';

const KEY = 'feederLink';
const DOWN_CHUNK = 4 << 20;
const UP_CHUNK = 2 << 20;
let app = null;            // { applyPack, refresh }
let link = null;           // gespeicherte Verbindung
let timer = null;
let running = false;
let fails = 0;
let lastOk = 0;
let lastErr = '';
let banner = null;
const partial = new Map(); // Buch-ID → schon geladene Stücke (Wiederaufnahme nach Abbruch)

export async function initTabletLink(hooks) {
  app = hooks;
  link = (await db.get('settings', KEY)) || null;
  if (link && !link.getrennt) schedule(2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && link && !link.getrennt) schedule(400); });
}

function schedule(ms) {
  clearTimeout(timer);
  timer = setTimeout(tick, ms);
}

// ---------- Netz ----------
const fmtHost = (h) => (h.includes(':') ? `[${h}]` : h);
const baseOf = (l, h) => `${l.proto || 'https'}://${fmtHost(h)}:${l.port}`;

class NetError extends Error {}
class HttpError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }

async function fetchT(url, opts, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal, cache: 'no-store', credentials: 'omit' }); }
  catch (e) { throw new NetError(e.name === 'AbortError' ? 'Zeitüberschreitung' : (e.message || 'keine Verbindung')); }
  finally { clearTimeout(t); }
}

// Anfrage an den Feeder: zuerst die zuletzt funktionierende Adresse, dann die übrigen (IP, NAME.local)
async function call(path, { method = 'GET', json, body, headers = {}, raw = false, timeout = 20000, l = link } = {}) {
  const h = { ...headers, 'X-App-Version': self.APP_VERSION || '' };
  if (l.token) h.Authorization = 'Bearer ' + l.token;
  if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  const hosts = [l.aktiv, ...l.hosts.filter((x) => x !== l.aktiv)].filter(Boolean);
  let lastNet = null;
  for (const host of hosts) {
    let r;
    try { r = await fetchT(baseOf(l, host) + '/t/' + path, { method, headers: h, body }, timeout); }
    catch (e) { lastNet = e; continue; }
    if (l.aktiv !== host) { l.aktiv = host; if (l === link) db.put('settings', KEY, link); }
    if (raw && r.ok) return r;
    const t = await r.text();
    let d = null;
    try { d = t ? JSON.parse(t) : null; } catch (_) { d = { fehler: t }; }
    if (!r.ok) throw new HttpError((d && d.fehler) || 'HTTP ' + r.status, r.status, d);
    return d;
  }
  throw lastNet || new NetError('keine Adresse');
}

// Wiederholen bei Netzfehlern und Serverfehlern (1 s, 3 s, 8 s)
async function retry(fn) {
  const waits = [1000, 3000, 8000];
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const again = e instanceof NetError || (e instanceof HttpError && e.status >= 500);
      if (!again || i >= waits.length) throw e;
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}

// ---------- Nachfragen ----------
async function tick() {
  if (!link || link.getrennt) return;
  if (document.hidden) { schedule(20000); return; }
  if (running) return;
  let next = 5000;
  try {
    const r = await call('hallo', { timeout: 8000 });
    fails = 0; lastOk = Date.now(); lastErr = '';
    if (r.feeder && r.feeder !== link.feeder) { link.feeder = r.feeder; await db.put('settings', KEY, link); }
    if (r.inventar) await sendInventory();
    if (r.aufgaben) { await runTasks(); next = 800; }
  } catch (e) {
    lastErr = e.message;
    if (e instanceof HttpError && e.status === 401) {
      link.getrennt = true;
      await db.put('settings', KEY, link);
      toast('Der Feeder kennt dieses Tablet nicht mehr – unter Einstellungen neu verbinden.', 5000);
      return;
    }
    fails++;
    next = Math.min(30000, 5000 * fails);   // Feeder aus oder Tablet unterwegs: seltener nachfragen
  }
  schedule(next);
}

async function inventoryEntry(b) {
  return { id: b.id, name: b.name, pages: b.pages, kind: b.kind || 'book', hash: await bookHash(b), missing: !!b.missing };
}

async function sendInventory() {
  const buecher = [];
  for (const b of await listBooks()) buecher.push(await inventoryEntry(b));
  const setlisten = (await listSetlists()).map((s) => ({ id: s.id, name: s.name, updated: s.updated || 0, stuecke: (s.items || []).length }));
  await call('inventar', { method: 'POST', json: { version: self.APP_VERSION, geraet: deviceKind(), buecher, setlisten } });
}

// ---------- Aufgaben ----------
const TASKS = { hinschieben: doPush, zurueckholen: doFetchBack, auslagern: doOffload, paket: doPack, setlisten: doSetlists };

async function runTasks() {
  running = true;
  let done = 0, errors = 0, changed = false;
  try {
    const list = await call('aufgaben');
    for (const a of list) {
      const fn = TASKS[a.typ];
      if (!fn) { await report(a, { status: 'fehler', meldung: 'Diese App-Fassung kennt die Aufgabe nicht – bitte App aktualisieren' }); continue; }
      const r = await report(a, { status: 'laeuft', fortschritt: null });
      if (r && r.abgebrochen) continue;
      showBanner(a, null);
      try {
        const res = await fn(a, (got, total) => progress(a, got, total));
        await report(a, { status: 'fertig', meldung: res.meldung || null, hash: res.hash, eintrag: res.eintrag, fortschritt: null });
        done++; changed = true;
      } catch (e) {
        console.warn('Feeder-Aufgabe', a, e);
        if (e.abgebrochen) continue;
        const net = e instanceof NetError || (e instanceof HttpError && e.status >= 500);
        // Netzfehler: später noch einmal (bis zu 3 Versuche), sonst gleich als Fehler melden
        const status = net && (a.versuche || 0) < 2 ? 'offen' : 'fehler';
        await report(a, { status, meldung: e.message }).catch(() => {});
        errors++;
        if (net) break;
      }
    }
  } finally {
    running = false;
    hideBanner();
  }
  if (changed) {
    await sendInventory().catch(() => {});
    await app.refresh();
  }
  if (done || errors) toast(`Feeder: ${done} ${done === 1 ? 'Aufgabe' : 'Aufgaben'} erledigt${errors ? `, ${errors} mit Fehler` : ''}`, 3500);
}

async function report(a, data) {
  return call('aufgabe', { method: 'POST', json: { id: a.id, ...data } });
}

let lastProg = 0;
function progress(a, got, total) {
  showBanner(a, total ? got / total : null);
  if (performance.now() - lastProg < 1500) return;
  lastProg = performance.now();
  report(a, { fortschritt: { fertig: got, gesamt: total } }).then((r) => { if (r && r.abgebrochen) a.abgebrochen = true; }).catch(() => {});
}
function checkCancel(a) {
  if (a.abgebrochen) { const e = new Error('im Feeder abgebrochen'); e.abgebrochen = true; throw e; }
}

const TITLES = { hinschieben: 'Hefte vom PC', zurueckholen: 'Eintragungen zum PC', auslagern: 'Auslagern', paket: 'Register-Paket', setlisten: 'Setlisten' };
function showBanner(a, frac) {
  if (!banner) {
    banner = el('div', { class: 'link-banner' }, el('div', { class: 'link-text' }), el('div', { class: 'feeder-bar' }, el('div')));
    document.body.append(banner);
  }
  banner.hidden = false;
  banner.firstChild.textContent = `Feeder · ${TITLES[a.typ] || a.typ}${a.name ? ': ' + a.name : ''}${frac != null ? ` · ${Math.round(frac * 100)} %` : ' …'}`;
  banner.lastChild.firstChild.style.width = frac != null ? Math.round(frac * 100) + '%' : '100%';
  banner.lastChild.classList.toggle('busy', frac == null);
}
function hideBanner() { if (banner) banner.hidden = true; }

async function sha256Hex(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// PDF stückweise laden (Range), bei Abbruch dort weitermachen; am Ende Prüfsumme vergleichen
async function downloadPdf(a, id, onProg) {
  let parts = partial.get(id) || [];
  let got = parts.reduce((s, p) => s + p.byteLength, 0);
  let size = null, sha = null;
  while (size === null || got < size) {
    checkCancel(a);
    const r = await retry(() => call(`pdf?id=${encodeURIComponent(id)}`, { raw: true, timeout: 90000, headers: { Range: `bytes=${got}-${got + DOWN_CHUNK - 1}` } }));
    const s = Number(r.headers.get('X-Groesse')), h = r.headers.get('X-Sha256');
    if (sha && h && h !== sha) { parts = []; got = 0; }       // Datei am PC inzwischen geändert: neu anfangen
    size = s; sha = h || sha;
    const buf = await r.arrayBuffer();
    if (r.status === 200) { parts = [buf]; got = buf.byteLength; } else { parts.push(buf); got += buf.byteLength; }
    partial.set(id, parts);
    onProg(got, size);
    if (!buf.byteLength) throw new NetError('leere Antwort');
  }
  const all = new Uint8Array(got);
  let o = 0;
  for (const p of parts) { all.set(new Uint8Array(p), o); o += p.byteLength; }
  partial.delete(id);
  if (sha && await sha256Hex(all) !== sha) throw new Error('Prüfsumme der PDF stimmt nicht – bitte erneut senden');
  return new Blob([all], { type: 'application/pdf' });
}

// PDF stückweise ins Archiv; der Feeder sagt, wie viel er schon hat (Wiederaufnahme)
async function uploadPdf(a, book, onProg) {
  const st = await retry(() => call(`heft-stand?id=${encodeURIComponent(book.id)}`));
  if (st.imArchiv) return false;
  const f = await db.get('files', book.id);
  if (!f) throw new Error(`„${book.name}“: Die PDF-Datei fehlt auf dem Tablet`);
  const total = f.size;
  let off = st.erhalten > total ? 0 : st.erhalten;
  while (off < total) {
    checkCancel(a);
    const chunk = f.slice(off, off + UP_CHUNK);
    try {
      const r = await retry(() => call(`heft?id=${encodeURIComponent(book.id)}&name=${encodeURIComponent(book.name)}&offset=${off}&groesse=${total}`,
        { method: 'POST', body: chunk, headers: { 'Content-Type': 'application/octet-stream' }, timeout: 90000 }));
      off = r.fertig ? total : r.erhalten;
    } catch (e) {
      if (e instanceof HttpError && e.status === 409 && e.data && e.data.erhalten != null) { off = e.data.erhalten; continue; }
      throw e;
    }
    onProg(off, total);
  }
  return true;
}

// Heft vom PC: PDF (falls nötig) und die Buchdaten aus dem Archiv übernehmen
async function doPush(a, onProg) {
  const id = a.buch;
  const sc = await retry(() => call(`buch?id=${encodeURIComponent(id)}`));
  const hadFile = await db.has('files', id);
  if (!hadFile || a.pdf) {
    const pdf = await downloadPdf(a, id, onProg);
    await db.put('files', id, pdf);
    forgetDoc(id);
    if (hadFile) await forgetBands(id);
  }
  const old = await getBook(id);
  let book;
  if (sc && sc.buch && sc.buch.id === id) {
    book = { ...sc.buch };
    if (old) { book.lastPos = old.lastPos; if (old.cover) book.cover = old.cover; else delete book.cover; }
  } else if (old) book = old;
  else { book = emptyBook(id, a.name || 'Heft', a.seiten || 1); book.kind = a.kind === 'heft' ? 'heft' : 'book'; }
  book.missing = false;
  await saveBook(book);
  await app.applyPack(book);
  const s = await getSettings();
  if (!s.mainBook && book.kind !== 'heft') await saveSettings({ mainBook: book.id });
  const fin = await getBook(id);
  const eintrag = await inventoryEntry(fin);
  return { hash: eintrag.hash, eintrag };
}

// Eintragungen zum PC: Buchdaten (und, wenn das Archiv sie noch nicht hat, die PDF) ins Archiv
async function doFetchBack(a, onProg) {
  const book = await getBook(a.buch);
  if (!book) throw new Error('Dieses Heft ist nicht (mehr) auf dem Tablet');
  const sent = await uploadPdf(a, book, onProg);
  const hash = await bookHash(book);
  await retry(() => call(`buch?id=${encodeURIComponent(book.id)}`, { method: 'PUT', json: { buch: book, hash } }));
  return { hash, eintrag: await inventoryEntry(book), meldung: sent ? 'PDF und Eintragungen im Archiv' : null };
}

// Auslagern: erst sichern, die Sicherung bestätigen lassen, dann vom Tablet entfernen
async function doOffload(a, onProg) {
  const r = await doFetchBack(a, onProg);
  const sc = await retry(() => call(`buch?id=${encodeURIComponent(a.buch)}`));
  if (!sc || !sc.buch || sc.hash !== r.hash) throw new Error('Sicherung im Archiv nicht bestätigt – das Heft bleibt auf dem Tablet');
  const id = a.buch;
  await db.del('files', id); await db.del('books', id);
  forgetDoc(id); forgetBands(id);
  for (const x of await db.all('bands')) if (String(x.key).startsWith(id + '|')) await db.del('bands', x.key);
  const s = await getSettings();
  if (s.mainBook === id) await saveSettings({ mainBook: null });
  return { hash: r.hash };
}

async function doPack() {
  const pack = await retry(() => call('paket', { timeout: 60000 }));
  if (!pack || !pack.buecher) throw new Error('Im Archiv gibt es noch kein Register-Paket');
  await db.put('settings', 'registerPack', pack);
  let n = 0;
  for (const b of await listBooks()) if (await app.applyPack(b, pack)) n++;
  return { meldung: `${Object.keys(pack.buecher).length} Bücher im Paket, ${n} ergänzt` };
}

async function doSetlists(a) {
  const full = await retry(() => call(`aufgabe?id=${encodeURIComponent(a.id)}`));
  const list = (full && full.daten) || [];
  for (const sl of list) await saveSetlist(sl);
  return { meldung: `${list.length} ${list.length === 1 ? 'Setliste' : 'Setlisten'} übernommen` };
}

// ---------- Koppeln ----------
function deviceKind() {
  const ua = navigator.userAgent;
  if (window.PoChorNative) return 'Android-App';
  if (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  return 'Browser';
}
const defaultName = () => ({ 'Android-App': 'Android-Tablet', iPad: 'iPad', iPhone: 'iPhone', Android: 'Android-Tablet' }[deviceKind()] || 'Tablet');

// Inhalt des QR-Codes: POCHOR1;h=IP,NAME.local;p=8724;c=123456;f=<SHA-256 des Stammzertifikats>;n=NAME
export function parsePairing(text) {
  if (!text || !text.startsWith('POCHOR1;')) return null;
  const o = {};
  for (const part of text.slice(8).split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i)] = part.slice(i + 1); }
  const hosts = (o.h || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!hosts.length || !o.c) return null;
  return { hosts, port: Number(o.p) || 8724, code: o.c, fp: (o.f || '').toLowerCase(), feeder: o.n || '', proto: o.t === 'http' ? 'http' : 'https' };
}

function loadScript(src, global) {
  if (window[global]) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error(src + ' fehlt'));
    document.head.append(s);
  });
}

// QR-Code im Foto suchen (verschiedene Größen, auch hell auf dunkel)
export async function readQr(file) {
  await loadScript('vendor/qr/jsQR.js', 'jsQR');
  let img;
  try { img = await createImageBitmap(file); } catch (_) {
    img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Bild lässt sich nicht lesen')); i.src = URL.createObjectURL(file); });
  }
  const W = img.width, H = img.height;
  for (const max of [1200, 1800, 800, 2600]) {
    const k = Math.min(1, max / Math.max(W, H));
    const w = Math.round(W * k), h = Math.round(H * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const r = window.jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
    if (r && r.data) return r.data;
    if (k === 1) break;
  }
  return null;
}

// Android: Stammzertifikat holen und am Fingerabdruck prüfen (in der App, Java); ohne QR-Code liefert
// die App den Fingerabdruck zum Vergleichen mit dem Prüfcode im Feeder
function nativeTrust(info) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { delete window.__pochorTrust; reject(new Error('Keine Antwort vom PC (Zeitüberschreitung)')); }, 25000);
    window.__pochorTrust = (json) => {
      clearTimeout(t); delete window.__pochorTrust;
      let r; try { r = JSON.parse(json); } catch (_) { r = { ok: false, fehler: 'unklare Antwort' }; }
      if (r.ok) resolve(r); else reject(new Error(r.fehler || 'Zertifikat nicht angenommen'));
    };
    window.PoChorNative.feederTrust(info.hosts.join(','), info.port, info.fp || '');
  });
}

const checkCode = (fp) => (fp || '').slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-');

async function pair(info, name, setMsg) {
  if (info.proto === 'https' && window.PoChorNative && window.PoChorNative.feederTrust) {
    setMsg('Zertifikat des PCs wird geprüft …');
    const r = await nativeTrust(info);
    if (!info.fp) {
      const ok = await ask('Prüfcode vergleichen', `Der PC meldet den Prüfcode ${checkCode(r.fp)}. Steht im Feeder unter „Tablet koppeln“ derselbe Code?`, 'Ja, gleich');
      if (!ok) throw new Error('Abgebrochen – der Prüfcode stimmt nicht überein');
      info.fp = r.fp;
    }
  }
  setMsg('Verbinde …');
  const tmp = { hosts: info.hosts, port: info.port, proto: info.proto, token: null };
  let r;
  try {
    r = await call('koppeln', { method: 'POST', json: { code: info.code, name, geraet: deviceKind() }, l: tmp, timeout: 12000 });
  } catch (e) {
    if (e instanceof NetError) {
      const ipad = deviceKind() === 'iPad' || deviceKind() === 'iPhone';
      throw new Error('Der PC ist nicht erreichbar. Bitte prüfen: Ist im Feeder „Tablet-Verbindung“ eingeschaltet? Sind PC und Tablet im selben WLAN?'
        + (ipad ? ' Ist das iPad eingerichtet (Feeder → „iPad einrichten“, Zertifikat installiert und vertraut)?' : ''));
    }
    throw e;
  }
  if (info.fp && r.fingerabdruck && r.fingerabdruck !== info.fp) throw new Error('Der Fingerabdruck des Zertifikats passt nicht zum QR-Code');
  link = { hosts: info.hosts, aktiv: tmp.aktiv, port: info.port, proto: info.proto, token: r.token, tablet: r.tablet,
    feeder: r.feeder || info.feeder, fp: r.fingerabdruck || info.fp, name, seit: new Date().toISOString() };
  await db.put('settings', KEY, link);
  fails = 0;
  schedule(300);
  return link;
}

// Koppeln mit dem Text eines QR-Codes (auch für Tests am PC)
export async function pairFromText(text, name) {
  const info = parsePairing(text);
  if (!info) throw new Error('Kein QR-Code vom Feeder');
  return pair(info, name || defaultName(), () => {});
}

export async function connectDialog() {
  const nameIn = el('input', { type: 'text', value: (link && link.name) || defaultName(), maxlength: 60 });
  const hostIn = el('input', { type: 'text', placeholder: 'z. B. 192.168.178.20', inputmode: 'decimal', autocapitalize: 'off' });
  const codeIn = el('input', { type: 'text', placeholder: '6 Ziffern', inputmode: 'numeric', maxlength: 6 });
  const msg = el('p', { class: 'meta' });
  const setMsg = (t, warn = false) => { msg.textContent = t; msg.className = warn ? 'sf-warn' : 'meta'; };
  const cam = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  let closeFn = null, busy = false;
  const go = async (info) => {
    if (busy) return;
    busy = true;
    try {
      const l = await pair(info, nameIn.value.trim() || defaultName(), setMsg);
      closeFn && closeFn(true);
      toast(`Mit dem Feeder „${l.feeder}“ verbunden`, 3500);
    } catch (e) { setMsg(e.message, true); }
    finally { busy = false; }
  };
  cam.addEventListener('change', async () => {
    const f = cam.files[0];
    cam.value = '';
    if (!f) return;
    setMsg('QR-Code wird gesucht …');
    let text = null;
    try { text = await readQr(f); } catch (e) { setMsg(e.message, true); return; }
    const info = parsePairing(text);
    if (!info) { setMsg(text ? 'Das ist kein QR-Code vom Feeder.' : 'Kein QR-Code erkannt. Bitte näher heran und gerade von vorn fotografieren.', true); return; }
    go(info);
  });
  const manual = () => {
    const h = hostIn.value.trim(), c = codeIn.value.trim();
    if (!h || !/^\d{6}$/.test(c)) { setMsg('Bitte Adresse und den 6-stelligen Code aus dem Feeder eingeben.', true); return; }
    go({ hosts: [h], port: 8724, code: c, fp: '', feeder: '', proto: 'https' });
  };
  const body = el('div', { class: 'link-connect' },
    el('p', {}, 'Am PC im Feeder: „📱 Tablets“ → „Tablet-Verbindung“ einschalten → „Tablet koppeln“. Dann hier den QR-Code fotografieren.'),
    deviceKind() === 'iPad' || deviceKind() === 'iPhone' ? el('p', { class: 'meta' }, 'Beim iPad vorher einmal „iPad einrichten“ im Feeder durchgehen (Zertifikat installieren).') : null,
    el('label', {}, 'Name dieses Tablets', nameIn),
    el('button', { class: 'btn primary big', onclick: () => cam.click() }, '📷 QR-Code fotografieren'), cam,
    el('details', {}, el('summary', {}, 'oder Adresse und Code eintippen'),
      el('label', {}, 'Adresse des PCs', hostIn), el('label', {}, 'Code', codeIn),
      el('button', { class: 'btn', onclick: manual }, 'Verbinden')),
    msg);
  await dialog({ title: 'Mit Feeder verbinden', body, buttons: [{ label: 'Schließen', value: false }], onOpen: (box, close) => { closeFn = close; } });
}

async function disconnect() {
  if (!await ask('Vom Feeder trennen', 'Die Verbindung zum Feeder löschen? Hefte und Eintragungen auf dem Tablet bleiben. Zum erneuten Verbinden wieder den QR-Code fotografieren.', 'Trennen', true)) return false;
  if (link && !link.getrennt) await call('trennen', { method: 'POST', timeout: 5000 }).catch(() => {});
  if (window.PoChorNative && window.PoChorNative.feederForget) window.PoChorNative.feederForget();
  link = null;
  clearTimeout(timer);
  await db.del('settings', KEY);
  toast('Vom Feeder getrennt');
  return true;
}

// Abschnitt im Einstellungen-Fenster
export function linkSettings() {
  const box = el('div', { class: 'link-settings' });
  const draw = () => {
    const ago = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
    const state = !link ? null : link.getrennt ? 'Der Feeder kennt dieses Tablet nicht mehr.'
      : ago != null && ago < 30 ? '✓ erreichbar' : lastErr ? `gerade nicht erreichbar (${lastErr})` : 'wird gesucht …';
    box.replaceChildren(
      el('strong', {}, 'Feeder (PC)'),
      link
        ? el('p', { class: 'meta' }, `Verbunden mit „${link.feeder}“ als „${link.name}“ · ${state}. Solange die App offen ist und der PC die Tablet-Verbindung eingeschaltet hat, holt sie Aufträge vom Feeder ab.`)
        : el('p', { class: 'meta' }, 'Hefte, Eintragungen, Register und Setlisten im WLAN mit dem Po-Chor-Pro-Feeder am PC abgleichen.'),
      el('div', { class: 'row' },
        link && !link.getrennt ? el('button', { class: 'btn', onclick: () => { schedule(0); toast('Frage beim Feeder nach …'); setTimeout(draw, 2500); } }, 'Jetzt abgleichen') : null,
        el('button', { class: 'btn', onclick: async () => { await connectDialog(); draw(); } }, link ? 'Neu verbinden …' : 'Mit Feeder verbinden …'),
        link ? el('button', { class: 'btn', onclick: async () => { if (await disconnect()) draw(); } }, 'Vom Feeder trennen') : null));
  };
  draw();
  return box;
}
