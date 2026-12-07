// Kleine Bausteine für Dialoge und Hinweise.

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export function toast(msg, ms = 2200) {
  const t = el('div', { class: 'toast' }, msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

// Allgemeiner Dialog. buttons: [{label, value, primary}]
// dock: true → kein abdunkelnder Hintergrund, die Seite dahinter bleibt bedienbar (verschieben),
// der Dialog sitzt unten und lässt sich mit ⇅ nach oben holen.
export function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onOpen, dock = false }) {
  return new Promise((resolve) => {
    const back = el('div', { class: dock ? 'dlg-back dock' : 'dlg-back' });
    const box = el('div', { class: 'dlg', role: 'dialog' });
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(undefined); }
    };
    document.addEventListener('keydown', onKey, true);
    if (title) box.append(el('h2', {}, title, dock ? el('button', { class: 'btn dlg-flip', title: 'Dialog nach oben/unten', onclick: () => back.classList.toggle('up') }, '⇅') : null));
    if (body) box.append(body);
    const row = el('div', { class: 'dlg-buttons' });
    for (const b of buttons.filter(Boolean)) {
      row.append(el('button', {
        class: b.primary ? 'btn primary' : (b.danger ? 'btn danger' : 'btn'),
        onclick: () => close(typeof b.value === 'function' ? b.value() : b.value),
      }, b.label));
    }
    box.append(row);
    back.append(box);
    if (!dock) back.addEventListener('pointerdown', (e) => { if (e.target === back) close(undefined); });
    document.body.append(back);
    if (onOpen) onOpen(box, close);
  });
}

export async function ask(title, text, okLabel = 'OK', danger = false) {
  const v = await dialog({
    title, body: el('p', {}, text),
    buttons: [{ label: 'Abbrechen', value: false }, { label: okLabel, value: true, primary: !danger, danger }],
  });
  return !!v;
}

export async function promptText(title, value = '', placeholder = '') {
  const input = el('input', { type: 'text', value, placeholder, class: 'inp' });
  const v = await dialog({
    title, body: input,
    buttons: [{ label: 'Abbrechen', value: null }, { label: 'OK', value: () => input.value, primary: true }],
    onOpen: (box, close) => {
      input.focus(); input.select();
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); close(input.value); } });
    },
  });
  return v == null ? null : v.trim();
}

// Ziffernblock für Liednummern (groß, fingerfreundlich)
// Liefert die eingegebene Zahl (Text) – oder {alt: Zahl}, wenn der Zusatzknopf (altLabel) gewählt wurde.
export function keypad(title, initial = '', hint = '', okLabel = 'Springen', altLabel = null) {
  let value = initial;
  const display = el('div', { class: 'kp-display' }, value || ' ');
  const hintEl = el('div', { class: 'kp-hint' }, hint);
  const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', '⌫'];
  const grid = el('div', { class: 'kp-grid' });
  const upd = () => { display.textContent = value || ' '; };
  for (const k of keys) {
    grid.append(el('button', {
      class: 'kp-key',
      onclick: () => { value = k === '⌫' ? value.slice(0, -1) : (value + k).slice(0, 10); upd(); },
    }, k));
  }
  const body = el('div', { class: 'kp' }, display, grid, suffixRow((k) => { value = applySuffix(value, k).slice(0, 12); upd(); }), hintEl);
  return dialog({
    title, body,
    buttons: [
      { label: 'Abbrechen', value: null },
      altLabel && { label: altLabel, value: () => ({ alt: value }) },
      { label: okLabel, value: () => value, primary: true },
    ],
    onOpen: (box, close) => {
      const onKey = (e) => {
        if (/^[0-9.\/a-dA-D]$/.test(e.key)) { value += e.key.toLowerCase(); upd(); }
        else if (e.key === 'Backspace') { value = value.slice(0, -1); upd(); }
        else if (e.key === 'Enter') { close(value); }
        else return;
        e.preventDefault(); e.stopPropagation();
      };
      document.addEventListener('keydown', onKey, true);
      new MutationObserver((_, obs) => {
        if (!box.isConnected) { document.removeEventListener('keydown', onKey, true); obs.disconnect(); }
      }).observe(document.body, { childList: true });
    },
  });
}

// Zusatztasten für Nummern wie „12a“, „12b“ oder „5 I“, „5 II“
const SUFFIXES = ['a', 'b', 'c', 'I', 'II', 'III'];
export function applySuffix(v, k) {
  if (/^I+$/.test(k)) return v.replace(/\s*I+$/, '') + ' ' + k;
  return v.replace(/[a-d]$/, '') + k;
}
export function suffixRow(onKey) {
  return el('div', { class: 'kp-suffix' }, ...SUFFIXES.map((k) => el('button', { class: 'kp-key small', onclick: () => onKey(k) }, k)));
}

// Liednummern vergleichen: "178,1" == "178.1", führende Nullen egal
export function normNum(s) {
  return String(s || '').trim().replace(',', '.').replace(/\s+/g, '').replace(/^0+(?=\d)/, '').toLowerCase();
}

// Nächste Nummer vorschlagen: 12 → 13, 178.1 → 178.2
export function nextNum(s) {
  const m = String(s || '').match(/^(.*?)(\d+)$/);
  if (!m) return '';
  return m[1] + String(Number(m[2]) + 1);
}
