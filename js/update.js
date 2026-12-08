// Updates der Android-App (APK): beim Start nachsehen, ob auf GitHub eine neuere Version liegt.
// apk.json auf GitHub Pages: {version: 'v50', url: 'https://github.com/Bensch815/po-chor-pro/releases/download/v50/Po-Chor-Pro-v50.apk'}
// Installieren übernimmt die App-Hülle (PoChorNative.installUpdate); Android fragt dabei jedes Mal nach.
import { toast, ask } from './ui.js';

const INFO = 'https://bensch815.github.io/po-chor-pro/apk.json';
let busy = false;

export const canUpdate = () => !!(window.PoChorNative && window.PoChorNative.installUpdate);

// still = beim Start: ohne Netz oder ohne Update keine Meldung
export async function checkApkUpdate(still = true) {
  if (!canUpdate() || busy) return;
  let info;
  try {
    const r = await fetch(INFO + '?t=' + Date.now(), { cache: 'no-store' });
    info = await r.json();
  } catch (_) { if (!still) toast('Keine Verbindung zu GitHub – später noch einmal versuchen.'); return; }
  const want = parseInt(String(info.version || '').replace(/\D/g, ''), 10) || 0;
  const have = window.PoChorNative.versionCode();
  if (!want || want <= have) { if (!still) toast(`Po-Chor-Pro ist aktuell (v${have}).`); return; }
  if (still && sessionStorage.getItem('updLater') === info.version) return;
  const ok = await ask('Update verfügbar',
    `Po-Chor-Pro ${info.version} ist da (installiert: v${have}). Jetzt herunterladen und installieren? Bücher, Register und Setlisten bleiben erhalten.`,
    'Installieren');
  if (!ok) { sessionStorage.setItem('updLater', info.version); return; }
  busy = true;
  if (!window.PoChorNative.installUpdate(info.url)) { busy = false; toast('Update-Adresse ungültig.'); return; }
  toast('Update wird geladen …', 2000);
}

// Rückmeldungen der App-Hülle
window.poChorUpdate = (state, p) => {
  if (state === 'laden') toast(p >= 0 ? `Update wird geladen … ${p} %` : 'Update wird geladen …', 1500);
  else if (state === 'fertig') { busy = false; toast('Update geladen – bitte „Installieren“ bzw. „Aktualisieren“ antippen.', 4000); }
  else if (state === 'erlauben') toast('Einmalig: „Aus dieser Quelle zulassen“ einschalten, dann zurück – die Installation geht weiter.', 6000);
  else if (state === 'fehler') { busy = false; toast('Update konnte nicht geladen werden.', 3500); }
};
