{
'use strict';
const $ = s => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = localStorage.getItem('tp.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('tp.' + k, JSON.stringify(v)); } catch (e) {} }
};

// Diagnose-Protokoll (Einstellungen › Diagnose), damit sich Probleme am iPhone nachvollziehen lassen
const LOG = [];
function log(m) {
  const d = new Date();
  LOG.push(d.toLocaleTimeString('de-DE') + '.' + String(d.getMilliseconds()).padStart(3, '0') + ' ' + m);
  if (LOG.length > 400) LOG.shift();
  const el = document.getElementById('diag');
  if (el && el.offsetParent) el.textContent = LOG.slice(-120).join('\n');
}
log('Start: ' + navigator.userAgent.replace(/^Mozilla\/5\.0 /, '') + (navigator.standalone ? ' | Home-Bildschirm-App' : ' | Browser'));
log('Spracherkennung: ' + (window.SpeechRecognition ? 'ja' : window.webkitSpeechRecognition ? 'ja (webkit)' : 'nein') +
  ' | MediaRecorder: ' + (window.MediaRecorder ? ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm'].filter(t => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)).join(', ') || 'kein Format' : 'nein'));

const DEMO = {
  id: 'demo', titel: 'Demo: So funktioniert es', src: 'demo',
  text: 'Lies diesen Text einfach laut vor. Die App hört dir zu und scrollt mit deinen Wörtern mit.\n\n' +
    'Wenn du dich versprichst, fang den Satz einfach nochmal an. Nach drei Wörtern springt die Markierung zurück an die richtige Stelle.\n\n' +
    'Machst du eine Pause, bleibt der Text stehen. Mit dem Finger kannst du jederzeit selbst scrollen, danach geht es ab dieser Stelle weiter.\n\n' +
    'Neue Skripte schickt dir Claude. Tippe in der Liste auf Aktualisieren, dann sind sie da.'
};

const st = {
  scripts: LS.get('scripts', []),
  local: LS.get('local', []),
  gist: LS.get('gist', ''),
  font: LS.get('font', 36),
  line: LS.get('line', 24),
  heard: LS.get('heard', true),
  ahead: LS.get('ahead', true),
  gaze: LS.get('gaze', true),
  camBig: LS.get('camBig', false)
};

// Gist-ID aus dem Link uebernehmen: ...#gist=<id>
{
  const m = location.hash.match(/gist=([0-9a-f]+)/i);
  // Hash bleibt im Link, damit "Zum Home-Bildschirm" ihn mitnimmt (eigener Speicher dort)
  if (m) { st.gist = m[1]; LS.set('gist', st.gist); }
}

/* ---------- Liste ---------- */
const fmtWords = t => { const n = t.split(/\s+/).filter(Boolean).length; return n + ' Wörter · ca. ' + Math.max(1, Math.round(n / 2.4)) + ' s'; };
function allScripts() {
  const list = [...st.scripts.map(s => ({ ...s, src: 'claude' })), ...st.local.map(s => ({ ...s, src: 'local' }))];
  return list.length ? list : [DEMO];
}
function renderList() {
  const ul = $('#scripts');
  ul.textContent = '';
  for (const s of allScripts()) {
    const li = document.createElement('li');
    const t = document.createElement('div'); t.className = 't'; t.textContent = s.titel || 'Ohne Titel';
    if (s.src === 'claude') { const b = document.createElement('span'); b.className = 'badge'; b.textContent = 'Claude'; t.append(b); }
    const m = document.createElement('div'); m.className = 'm'; m.textContent = fmtWords(s.text || '');
    const p = document.createElement('div'); p.className = 'p'; p.textContent = (s.text || '').slice(0, 160);
    li.append(t, m, p);
    if (s.src === 'local') {
      const x = document.createElement('button'); x.className = 'x'; x.textContent = 'Löschen';
      x.addEventListener('click', e => { e.stopPropagation(); st.local = st.local.filter(l => l.id !== s.id); LS.set('local', st.local); renderList(); });
      li.append(x);
    }
    li.addEventListener('click', () => openPrompt(s));
    ul.append(li);
  }
}
async function refresh(silent) {
  const msg = $('#listMsg');
  if (!st.gist) { if (!silent) msg.textContent = 'Noch keine Skript-Quelle. Öffne den Link von Claude oder trag die Gist-ID in den Einstellungen ein.'; return; }
  msg.textContent = 'Lade Skripte …';
  try {
    const r = await fetch('https://api.github.com/gists/' + encodeURIComponent(st.gist), { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const f = Object.values(j.files || {}).find(f => /\.json$/i.test(f.filename));
    if (!f) throw new Error('keine JSON-Datei im Gist');
    let content = f.content;
    if (f.truncated) content = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
    const data = JSON.parse(content.replace(/^﻿/, ''));   // BOM am Anfang ignorieren
    st.scripts = (data.skripte || []).filter(s => s && typeof s.text === 'string').map(s => ({ id: String(s.id || s.titel), titel: String(s.titel || 'Ohne Titel'), text: s.text }));
    LS.set('scripts', st.scripts);
    msg.textContent = st.scripts.length + ' Skripte geladen, ' + new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + '.';
  } catch (e) {
    msg.textContent = 'Laden fehlgeschlagen (' + e.message + '). Gespeicherte Skripte bleiben da.';
  }
  renderList();
}

/* ---------- Text und Abgleich ---------- */
const norm = w => w.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
let tokens = [], pos = -1, current = null;

function renderText(text) {
  const box = $('#text');
  box.textContent = '';
  tokens = []; pos = -1; shown = -1; lastConf = 0;
  for (const para of text.split(/\n\s*\n/)) {
    const p = document.createElement('p');
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const sp = document.createElement('span');
      sp.textContent = w + ' ';
      p.append(sp);
      const n = norm(w);
      if (n) tokens.push({ n, el: sp, end: /[.!?…:]["»«“”')]*$/.test(w) });
    }
    box.append(p);
  }
  paint(-1, true);
}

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
function sim(a, b) {
  if (a === b) return 1;
  if (a.length <= 3 || b.length <= 3) return 0;
  if (a.startsWith(b) || b.startsWith(a)) return 0.85;
  const r = 1 - lev(a, b) / Math.max(a.length, b.length);
  return r >= 0.72 ? r : 0;
}
const wt = w => w.length >= 5 ? 1.2 : w.length >= 3 ? 0.8 : 0.5;

// Wie gut passen die zuletzt gesprochenen Woerter, wenn das letzte davon Skriptwort j ist?
function scoreAt(sp, j) {
  let i = j, s = 0, hit = 0;
  for (let t = sp.length - 1; t >= 0 && i >= 0; t--) {
    const w = sp[t];
    let m = sim(w, tokens[i].n);
    if (m) { s += m * wt(tokens[i].n); hit++; i--; continue; }
    if (t === sp.length - 1) return null;          // letztes Wort muss passen
    if (i > 0 && (m = sim(w, tokens[i - 1].n))) { s += 0.8 * m * wt(tokens[i - 1].n); hit++; i -= 2; continue; }
    s -= 0.25;                                      // Fuellwort / falsch erkannt
  }
  return { s, hit };
}

function follow(transcript) {
  if (!tokens.length || userScrolling) return;
  const sp = transcript.split(/\s+/).map(norm).filter(Boolean).slice(-7);
  if (!sp.length) return;
  let best = null;
  const lo = Math.max(0, pos - 120), hi = Math.min(tokens.length - 1, pos + 30);
  for (let j = lo; j <= hi; j++) {
    const fwd = j - pos;
    if (fwd >= -2 && fwd <= 0) continue;
    const r = scoreAt(sp, j);
    if (!r) continue;
    let ok;
    if (fwd >= 1 && fwd <= 4) ok = r.s >= 0.8;
    else if (fwd > 4) ok = r.hit >= 2 && r.s >= 1.8;
    else ok = r.hit >= 3 && r.s >= 2.4;           // zurueckspringen braucht 3 Woerter
    if (!ok) continue;
    const v = r.s - 0.02 * Math.abs(fwd - 1) - (fwd < 0 ? 0.3 : 0);
    if (!best || v > best.v) best = { j, v };
  }
  if (best) setPos(best.j, true);
}

// pos = von der Erkennung bestaetigt, shown = angezeigt (darf per Vorlauf etwas voraus sein)
let shown = -1, rate = 2.6, lastConf = 0, lastVoice = 0;
function paint(n, all) {
  const a = all ? 0 : Math.min(shown, n) + 1, b = all ? tokens.length - 1 : Math.max(shown, n);
  for (let i = Math.max(0, a); i <= b && i < tokens.length; i++) tokens[i].el.classList.toggle('done', i <= n);
  if (current) current.classList.remove('cur');
  current = tokens[n + 1] ? tokens[n + 1].el : null;
  if (current) current.classList.add('cur');
  shown = n;
}
function setPos(j, scroll, exact) {
  j = Math.max(-1, Math.min(tokens.length - 1, j));
  const now = Date.now();
  if (!exact && j > pos && lastConf) {
    // Sprechtempo messen (Woerter pro Sekunde), geglaettet
    const dt = (now - lastConf) / 1000, r = (j - pos) / dt;
    if (dt > 0.12 && dt < 3) rate = rate * 0.75 + Math.min(4.5, Math.max(1.2, r)) * 0.25;
  }
  lastConf = now;
  const back = j < pos;
  pos = j;
  let t = exact || back ? j : Math.max(shown, j);
  if (t - j > 3) t = j + 1;                       // Vorlauf zu weit -> zurueckholen
  if (t !== shown) { paint(t, false); if (scroll) scrollToPos(); }
}
// Vorlauf: waehrend du sprichst, im gemessenen Tempo bis zu 2 Woerter vorauslaufen
// Die Erkennung liefert jedes Wort spaet; LEAD gleicht das aus (in Woertern).
const LEAD = 0.8;
setInterval(() => {
  if (!st.ahead || !listening || userScrolling || !tokens.length || pos < 0) return;
  const now = Date.now();
  if (now - lastVoice > 650) return;              // Pause -> stehen bleiben
  const want = Math.min(pos + 2, tokens.length - 1, Math.floor(pos + LEAD + (now - lastConf) / 1000 * rate));
  let n = shown;
  while (n < want && !(n > pos && tokens[n].end)) n++;  // nicht ueber ein Satzende raten
  if (n > shown) { paint(n, false); scrollToPos(); }
}, 50);

/* ---------- Scrollen ---------- */
const scroller = $('#scroller');
let progScroll = 0, userScrolling = false, scrollTimer = 0;
// Leselinie ab Unterkante Notch/Dynamic Island gemessen (0 % = direkt unter der Linse)
const safeProbe = document.createElement('div');
safeProbe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none';
document.body.append(safeProbe);
const lineY = () => safeProbe.offsetHeight + 6 + scroller.clientHeight * st.line / 100;
function layout() {
  $('#text').style.paddingTop = lineY() + 'px';
  $('#text').style.fontSize = st.font + 'px';
  $('#mark').style.top = (lineY() + st.font * 0.62) + 'px';
}
function scrollToPos() {
  const el = tokens[Math.min(shown + 1, tokens.length - 1)]?.el;
  if (!el) return;
  const y = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - lineY();
  progScroll = Date.now();
  scroller.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
}
function posFromScroll() {
  const y = scroller.getBoundingClientRect().top + lineY() + st.font * 0.5;
  let j = -1;
  for (let i = 0; i < tokens.length; i++) { if (tokens[i].el.getBoundingClientRect().bottom <= y) j = i; else break; }
  // an den Zeilenanfang setzen
  while (j >= 0 && tokens[j + 1] && Math.abs(tokens[j].el.getBoundingClientRect().top - tokens[j + 1].el.getBoundingClientRect().top) < 4) j--;
  setPos(j, false, true);
}
scroller.addEventListener('touchstart', () => { userScrolling = true; }, { passive: true });
scroller.addEventListener('wheel', () => { progScroll = 0; userScrolling = true; }, { passive: true });
scroller.addEventListener('scroll', () => {
  if (!userScrolling) return;                     // nur echtes Anfassen zaehlt, nie das Auto-Scrollen
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { userScrolling = false; posFromScroll(); }, 500);
}, { passive: true });
scroller.addEventListener('touchend', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => { userScrolling = false; posFromScroll(); }, 600);
}, { passive: true });

function sentenceBack() {
  // an den Anfang des aktuellen Satzes; steht man schon dort, einen Satz weiter zurueck
  let j = pos;
  const startOf = k => { while (k >= 0 && !tokens[k].end) k--; return k; };
  let s = startOf(j);
  if (pos - s <= 1 && s >= 0) s = startOf(s - 1);
  setPos(s, true, true);
}

/* ---------- Spracherkennung ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, listening = false, hearTimer = 0;
function setMicUi(on, txt) {
  $('#mic').classList.toggle('on', on);
  $('#micTxt').textContent = txt || (on ? 'Hört zu' : 'Mikro aus');
  $('#btnMic').classList.toggle('on', on);
}
function startListen() {
  if (!SR) { warn('Dieser Browser kann keine Sprache erkennen. Öffne die App in Safari.'); return; }
  if (listening) return;
  listening = true;
  const r = rec = new SR();                       // r: alte Erkennung darf die neue nicht stoeren
  rec.lang = 'de-DE';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = e => {
    let t = '';
    for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript + ' ';
    const words = t.trim().split(/\s+/);
    lastVoice = Date.now();
    if (st.heard) $('#heard').textContent = words.slice(-10).join(' ');
    $('#mic').classList.add('hear');
    clearTimeout(hearTimer);
    hearTimer = setTimeout(() => $('#mic').classList.remove('hear'), 400);
    follow(words.slice(-12).join(' '));
  };
  let nRes = 0;
  rec.onstart = () => log('Sprache: start');
  rec.onaudiostart = () => log('Sprache: Ton kommt an');
  rec.onspeechstart = () => log('Sprache: Stimme erkannt');
  rec.addEventListener('result', e => { if (++nRes <= 3 || nRes % 25 === 0) log('Sprache: Ergebnis #' + nRes + ': ' + e.results[e.results.length - 1][0].transcript.slice(-40)); });
  rec.onerror = e => {
    if (rec !== r) return;
    log('Sprache: Fehler ' + e.error + (e.message ? ' ' + e.message : ''));
    if (e.error === 'audio-capture' && !stream) warn('Spracherkennung kommt nicht ans Mikro (audio-capture). Schick mir bitte das Diagnose-Protokoll aus den Einstellungen.');
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      listening = false; setMicUi(false, 'Kein Zugriff');
      warn('Spracherkennung nicht erlaubt. iPhone-Einstellungen › Safari › Mikrofon und Einstellungen › Siri: Diktierfunktion einschalten.');
    }
  };
  rec.onend = () => {
    if (rec !== r) return;
    log('Sprache: ende' + (listening ? ', starte neu' : ''));
    if (listening) setTimeout(() => { if (listening && rec === r) { try { rec.start(); } catch (e) { log('Sprache: Neustart-Fehler ' + e.message); } } }, 120);
    else setMicUi(false);
  };
  try { rec.start(); setMicUi(true); } catch (e) { listening = false; warn('Mikro startet nicht: ' + e.message); }
}
function stopListen() {
  listening = false;
  if (rec) { try { rec.stop(); } catch (e) {} }
  setMicUi(false);
}

/* ---------- Kamera und Aufnahme ---------- */
let stream = null, mr = null, chunks = [], takes = [], recStart = 0, recTick = 0, wake = null, curScript = null;
const cam = $('#cam');
// Nie zwei Kamera-Anfragen gleichzeitig
let camBusy = null, camOffAt = 0, idleTimer = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function camOn() {
  if (!camBusy) camBusy = camOpen().finally(() => { camBusy = null; });
  return camBusy;
}
async function camOpen() {
  if (stream) {
    if (stream.getTracks().every(t => t.readyState === 'live')) return true;
    camOff();                                     // Mikro oder Kamera ist tot -> frisch verbinden
  }
  // iOS braucht nach dem Abschalten kurz Luft, sonst liefert das neue Mikro keinen Ton
  const wait = 1200 - (Date.now() - camOffAt);
  if (wait > 0) await sleep(wait);
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
  } catch (e) {
    log('Kamera-Fehler: ' + e.name + ' ' + e.message);
    warn('Kamera/Mikro nicht erlaubt: ' + e.message);
    return false;
  }
  log('Kamera an: ' + stream.getTracks().map(t => t.kind + '="' + t.label + '"').join(', '));
  cam.srcObject = stream;
  cam.classList.add('live');
  try { await cam.play(); } catch (e) {}
  const a = stream.getAudioTracks()[0];
  if (a) {
    a.onmute = () => { log('Tonspur stumm'); warn('Achtung: Die Tonspur ist gerade stumm. Wenn das bleibt, Mikro (Sprach-Folgen) ausschalten und nur filmen.'); };
    a.onunmute = () => { log('Tonspur wieder da'); warn(''); };
    a.onended = () => {
      log('Tonspur beendet');
      if (mr && mr.state === 'recording') warn('Das Mikro ist gerade ausgefallen, ab hier fehlt der Ton. Stopp die Aufnahme und nimm neu auf.');
      else recoverMic();
    };
  }
  showMic();
  $('#btnRec').disabled = false;
  return true;
}
// Mikro ausgefallen: selbst neu verbinden, hoechstens 3x pro Minute (keine Endlosschleife)
let recoverTimes = [], recovering = false;
async function recoverMic() {
  if (recovering) return;
  if (!$('#prompt').classList.contains('on')) { camOff(); return; }   // in der Liste: beim naechsten Start frisch
  recoverTimes = recoverTimes.filter(t => Date.now() - t < 60000);
  if (recoverTimes.length >= 3) { warn('Das Mikro fällt immer wieder aus. Steck den DJI-Empfänger neu an und tippe auf "Kamera".'); return; }
  recoverTimes.push(Date.now());
  recovering = true;
  log('Mikro ausgefallen, verbinde neu');
  warn('Mikro kurz weg, verbinde neu …');
  stopListen(); camOff();
  const ok = await camOn();
  recovering = false;
  if (!ok) return;
  if (!$('#prompt').classList.contains('on')) { parkCam(); return; }
  warn(''); startListen();
}
// Zurueck in der Liste: Kamera + Mikro noch 3 Minuten anlassen. Aus- und sofort wieder Einschalten beim
// Skriptwechsel hat auf iOS ein totes Mikro ergeben ("audio-capture Source is stopped").
function parkCam() { clearTimeout(idleTimer); idleTimer = setTimeout(camOff, 180000); }
// Welches Mikro nimmt gerade auf?
function micName() {
  const a = stream && stream.getAudioTracks()[0];
  if (!a) return '';
  const l = a.label || 'unbekannt';
  return /iphone|built-?in|integriert|default|standard/i.test(l) && !/dji/i.test(l) ? 'iPhone-Mikro' : l;
}
let toastTimer = 0;
function toast(t, ms) {
  const el = $('#toast'); el.textContent = t; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms || 4000);
}
function showMic() {
  const n = micName();
  $('#micDev').textContent = n || 'kein Mikro';
  $('#micDev').hidden = !n;
  if (n) toast('Mikro: ' + n + (n === 'iPhone-Mikro' ? '  (DJI-Empfänger steckt nicht?)' : ''), 4500);
}
// iOS meldet "devicechange" auch, wenn Spracherkennung startet oder der Ton umschaltet.
// Frueher wurde dann jedes Mal die Kamera neu verbunden -> Endlosschleife, Aufnahme-Knopf tot,
// Spracherkennung abgewuergt. Jetzt nur protokollieren; neu verbinden nur, wenn die Tonspur wirklich weg ist.
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    const a = stream && stream.getAudioTracks()[0];
    log('devicechange, Tonspur: ' + (a ? a.readyState + (a.muted ? '/stumm' : '') : 'keine'));
    if (!a || a.readyState !== 'ended') return;
    if (mr && mr.state === 'recording') { warn('Mikro wurde während der Aufnahme getrennt. Prüf den Ton dieses Takes.'); return; }
    recoverMic();
  });
}
function camOff() {
  clearTimeout(idleTimer);
  if (stream) { log('Kamera aus'); camOffAt = Date.now(); }
  if (mr && mr.state !== 'inactive') mr.stop();
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; cam.srcObject = null; cam.classList.remove('live');
  $('#btnRec').disabled = true;
  $('#micDev').hidden = true;
}
function pickType() {
  if (!window.MediaRecorder) return null;
  // Ton-Codec IMMER mit angeben: ohne "mp4a" kann Opus in der MP4 landen, das spielen Fotos-App & Co. oft stumm ab
  for (const t of ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'])
    if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t;
  return '';
}
// Prueft die FERTIGE Datei: Tonspur da, richtiger Codec, wirklich etwas zu hoeren?
// Bewusst kein Live-Pegel: ein zusaetzlicher AudioContext am Mikro koennte auf iOS selbst den Ton stoeren.
async function checkAudio(blob, durMs) {
  const r = { ok: false, text: '', codec: '?', peak: null };
  try {
    const dec = new TextDecoder('latin1');
    const head = dec.decode(await blob.slice(0, 262144).arrayBuffer());
    const tail = dec.decode(await blob.slice(Math.max(0, blob.size - 2097152)).arrayBuffer());
    const has = s => head.includes(s) || tail.includes(s);
    r.codec = has('mp4a') ? 'AAC' : has('Opus') || has('A_OPUS') ? 'Opus' : 'unbekannt';
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const buf = await new OAC(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
    const d = buf.getChannelData(0), sr = buf.sampleRate;
    let peak = 0, last = -1;
    for (let i = 0; i < d.length; i++) { const x = Math.abs(d[i]); if (x > peak) peak = x; if (x > 0.004) last = i; }
    r.peak = peak;
    const lastSec = last / sr, dur = durMs / 1000;
    if (peak < 0.004) r.text = 'KEIN TON, der Take ist stumm';
    else if (lastSec < dur * 0.6) r.text = 'Ton bricht bei ' + fmtTime(lastSec * 1000) + ' ab';
    else if (peak < 0.03) r.text = 'Ton sehr leise';
    else if (r.codec !== 'AAC') r.text = 'Ton da, aber als ' + r.codec + ' (evtl. stumm in Fotos)';
    else { r.ok = true; r.text = 'Ton ok'; }
  } catch (e) {
    r.text = 'Ton nicht prüfbar, bitte anhören';
    log('Ton-Pruefung Fehler: ' + e.name + ' ' + e.message);
  }
  log('Ton-Pruefung: ' + r.text + ' | Codec ' + r.codec + ' | Spitze ' + (r.peak == null ? '?' : r.peak.toFixed(3)));
  return r;
}
function makeRecorder(s) {
  const type = pickType();
  if (type === null) throw new Error('Aufnehmen wird hier nicht unterstützt');
  const opt = { videoBitsPerSecond: 12000000, audioBitsPerSecond: 192000 };
  if (type) opt.mimeType = type;
  return new MediaRecorder(s, opt);
}
const fmtTime = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function recUi(on) {
  $('#btnRec').classList.toggle('on', on);
  $('#prompt').classList.toggle('recording', on);
  $('#rec').hidden = !on;
  $('#recBadge').hidden = !on;
  clearInterval(recTick);
  if (on) {
    const upd = () => { const t = fmtTime(Date.now() - recStart); $('#recTime').textContent = t; $('#recBadgeTime').textContent = t; };
    upd(); recTick = setInterval(upd, 250);
  }
}
function toggleRec() {
  log('Aufnahme-Knopf: Zustand ' + (mr ? mr.state : 'kein Recorder') + ', Kamera ' + (stream ? 'an' : 'aus'));
  if (mr && mr.state !== 'inactive') {
    try { mr.stop(); } catch (e) { log('stop-Fehler: ' + e.message); recUi(false); }
    return;
  }
  if (!stream) { warn('Kamera ist aus. Tippe unten auf "Kamera", dann nochmal auf Aufnahme.'); return; }
  chunks = [];
  try { mr = makeRecorder(stream); } catch (e) { log('Recorder-Fehler: ' + e.message); warn('Aufnahme startet nicht: ' + e.message); return; }
  log('Recorder: ' + (mr.mimeType || 'Standardformat') + ', Spuren: ' + stream.getTracks().map(t => t.kind + ':' + t.readyState).join(' '));
  mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onerror = e => { const m = (e.error && (e.error.name + ' ' + e.error.message)) || 'unbekannt'; log('Recorder onerror: ' + m); warn('Aufnahme-Fehler: ' + m); };
  mr.onstart = () => log('Aufnahme laeuft');
  mr.onstop = () => {
    recUi(false);
    const at = stream && stream.getAudioTracks()[0];
    if (at && at.readyState === 'ended') recoverMic();
    const dur = Date.now() - recStart;
    const type = mr.mimeType || 'video/mp4';
    const blob = new Blob(chunks, { type });
    log('Aufnahme gestoppt: ' + fmtTime(dur) + ', ' + chunks.length + ' Teile, ' + Math.round(blob.size / 1e5) / 10 + ' MB');
    if (!blob.size) { warn('Die Aufnahme ist leer (0 Byte). Schick mir bitte das Diagnose-Protokoll aus den Einstellungen.'); return; }
    const n = takes.length + 1;
    const ext = /webm/.test(type) ? 'webm' : 'mp4';
    const base = (curScript?.titel || 'take').replace(/[^\wäöüÄÖÜß-]+/g, '-').slice(0, 40);
    const take = { blob, url: URL.createObjectURL(blob), dur, name: base + '-take' + n + '.' + ext, saved: false, audio: null };
    takes.push(take);
    $('#btnTakes').hidden = false;
    $('#takeN').textContent = takes.length;
    toast('Take ' + n + ' fertig, prüfe Ton …', 8000);
    checkAudio(blob, dur).then(a => {
      take.audio = a;
      if (a.ok) toast('Take ' + n + ': Ton ok. Oben unter "Takes" sichern.', 5000);
      else { $('#toast').hidden = true; warn('Take ' + n + ': ' + a.text + '. Nicht weiterdrehen, erst anhören.'); }
      if (!$('#sheetTakes').hidden) renderTakes();
    });
  };
  try { mr.start(1000); } catch (e) { log('start-Fehler: ' + e.name + ' ' + e.message); warn('Aufnahme startet nicht: ' + e.message); return; }
  recStart = Date.now();
  recUi(true);
}
async function saveTake(t, btn) {
  const file = new File([t.blob], t.name, { type: t.blob.type });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
      t.saved = true; btn.textContent = 'Gesichert'; return;
    }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = t.url; a.download = t.name; document.body.append(a); a.click(); a.remove();
  t.saved = true; btn.textContent = 'Gesichert';
}
function renderTakes() {
  const ul = $('#takes');
  ul.textContent = '';
  if (!takes.length) { const li = document.createElement('li'); li.textContent = 'Noch keine Takes.'; ul.append(li); }
  takes.forEach((t, i) => {
    const li = document.createElement('li');
    const v = document.createElement('video'); v.src = t.url; v.playsInline = true; v.preload = 'metadata';
    v.addEventListener('click', () => { v.controls = true; v.play(); });
    const b = document.createElement('b'); b.textContent = 'Take ' + (i + 1) + ' · ' + fmtTime(t.dur) + ' · ' + Math.round(t.blob.size / 1e6) + ' MB';
    const au = document.createElement('small'); au.className = t.audio ? (t.audio.ok ? 'ok' : 'bad') : ''; au.textContent = t.audio ? t.audio.text : 'prüfe Ton …';
    b.append(au);
    const s = document.createElement('button'); s.className = 'chip primary'; s.textContent = t.saved ? 'Gesichert' : 'Sichern';
    s.addEventListener('click', () => saveTake(t, s));
    const d = document.createElement('button'); d.className = 'chip'; d.textContent = 'Weg';
    d.addEventListener('click', () => { URL.revokeObjectURL(t.url); takes.splice(i, 1); $('#takeN').textContent = takes.length; renderTakes(); });
    li.append(v, b, s, d);
    ul.append(li);
  });
}
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && $('#prompt').classList.contains('on')) keepAwake(); });

/* ---------- Ansichten ---------- */
function show(id) { for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.id === id); }
function warn(t) { const w = $('#warn'); w.textContent = t; w.hidden = !t; }
function openPrompt(s) {
  curScript = s;
  show('prompt');
  warn('');
  $('#heard').textContent = '';
  $('#heard').hidden = !st.heard;
  $('#prompt').classList.toggle('big', st.camBig);
  $('#btnCam').classList.toggle('on', st.camBig);
  $('#btnRec').disabled = !stream;
  $('#prompt').classList.toggle('gaze', st.gaze);
  $('#prompt').classList.remove('focus', 'showbar');
  layout();
  renderText(s.text || '');
  scroller.scrollTop = 0;
  $('#startOv').hidden = false;
}
// Blick-Modus: obere Leiste weg, Tippen auf den Text holt sie fuer 4 s zurueck
let barTimer = 0;
function peekBar() {
  const p = $('#prompt');
  if (!p.classList.contains('focus')) return;
  p.classList.add('showbar');
  clearTimeout(barTimer); barTimer = setTimeout(() => p.classList.remove('showbar'), 4000);
}
scroller.addEventListener('click', peekBar);
async function start(withCam) {
  $('#startOv').hidden = true;
  if (st.gaze) $('#prompt').classList.add('focus');
  keepAwake();
  clearTimeout(idleTimer);
  if (withCam) await camOn(); else camOff();
  if ($('#prompt').classList.contains('on')) startListen(); else parkCam();
}
function closePrompt() {
  if (mr && mr.state === 'recording') { warn('Erst die Aufnahme stoppen.'); return; }
  if (takes.some(t => !t.saved)) {
    if (!closePrompt.armed) { closePrompt.armed = true; warn('Es gibt ungesicherte Takes. Nochmal tippen zum Verlassen, oder oben auf Takes.'); setTimeout(() => { closePrompt.armed = false; }, 4000); return; }
  }
  closePrompt.armed = false;
  stopListen();
  if (stream) parkCam();
  if (wake) { wake.release().catch(() => {}); wake = null; }
  show('list');
}

/* ---------- Sheets ---------- */
function openSheet(id) {
  $('#sheet').hidden = false;
  for (const c of document.querySelectorAll('.card')) c.hidden = c.id !== id;
}
function closeSheet() { $('#sheet').hidden = true; $('#testVid').pause(); }
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet' || e.target.classList.contains('close')) closeSheet(); });

function syncSettings() {
  $('#inGist').value = st.gist;
  $('#inFont').value = st.font; $('#outFont').textContent = st.font + ' px';
  $('#inLine').value = st.line; $('#outLine').textContent = st.line + ' %';
  $('#inHeard').checked = st.heard;
  $('#inAhead').checked = st.ahead;
  $('#inGaze').checked = st.gaze;
  $('#diag').textContent = LOG.slice(-120).join('\n');
}
$('#diagBox').addEventListener('toggle', () => { $('#diag').textContent = LOG.slice(-120).join('\n'); });
$('#btnCopyDiag').addEventListener('click', async () => {
  const txt = LOG.join('\n');
  try { await navigator.clipboard.writeText(txt); $('#btnCopyDiag').textContent = 'Kopiert'; }
  catch (e) {
    const r = document.createRange(); r.selectNodeContents($('#diag'));
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    $('#btnCopyDiag').textContent = 'Markiert, jetzt Kopieren';
  }
  setTimeout(() => { $('#btnCopyDiag').textContent = 'Protokoll kopieren'; }, 2500);
});
$('#inGaze').addEventListener('change', e => {
  st.gaze = e.target.checked; LS.set('gaze', st.gaze);
  $('#prompt').classList.toggle('gaze', st.gaze);
  if (!st.gaze) $('#prompt').classList.remove('focus', 'showbar');
  layout(); scrollToPos();
});
$('#inAhead').addEventListener('change', e => { st.ahead = e.target.checked; LS.set('ahead', st.ahead); });
// Nimmt die nackte ID, den Prompter-Link (#gist=...) oder einen gist.github.com-Link
$('#inGist').addEventListener('change', e => {
  const v = e.target.value.trim(), m = v.match(/gist=([0-9a-f]{20,})/i) || v.match(/([0-9a-f]{20,})\/?$/i);
  st.gist = m ? m[1] : v; e.target.value = st.gist; LS.set('gist', st.gist); refresh();
});
$('#inFont').addEventListener('input', e => { st.font = +e.target.value; LS.set('font', st.font); $('#outFont').textContent = st.font + ' px'; layout(); });
$('#inLine').addEventListener('input', e => { st.line = +e.target.value; LS.set('line', st.line); $('#outLine').textContent = st.line + ' %'; layout(); });
$('#inHeard').addEventListener('change', e => { st.heard = e.target.checked; LS.set('heard', st.heard); $('#heard').hidden = !st.heard; });

// Ton-Test: filmt 6 s mit laufender Spracherkennung und spielt ab, damit man hoert, ob der Ton bleibt
$('#btnTest').addEventListener('click', async () => {
  const msg = $('#testMsg'), vid = $('#testVid');
  msg.textContent = 'Starte Kamera …';
  const had = !!stream;
  if (!(await camOn())) { msg.textContent = 'Kein Zugriff auf Kamera/Mikro.'; return; }
  const wasListening = listening;
  startListen();
  let heardAny = false;
  const prev = rec && rec.onresult;
  if (rec) rec.onresult = e => { heardAny = true; if (prev) prev(e); };
  let m;
  try { m = makeRecorder(stream); } catch (e) { msg.textContent = e.message; return; }
  const ch = [];
  m.ondataavailable = e => e.data.size && ch.push(e.data);
  m.onstop = () => {
    const blob = new Blob(ch, { type: m.mimeType || 'video/mp4' });
    vid.src = URL.createObjectURL(blob); vid.hidden = false;
    const s = stream?.getVideoTracks()[0]?.getSettings() || {};
    const info = ' Sprache erkannt: ' + (heardAny ? 'ja' : 'nein') +
      '. Mikro: ' + (micName() || '?') + '. Video: ' + (s.width || '?') + '×' + (s.height || '?') + ', ' + (m.mimeType || '?') + '.';
    msg.textContent = 'Prüfe Ton …';
    checkAudio(blob, 6000).then(a => { msg.textContent = 'Ergebnis: ' + a.text + '. Zur Sicherheit einmal abspielen.' + info; });
    if (!wasListening) stopListen();
    if (!had && !$('#prompt').classList.contains('on')) camOff();
  };
  m.start(500);
  let left = 6;
  msg.textContent = 'Sprich jetzt normal … ' + left;
  const iv = setInterval(() => { left--; msg.textContent = 'Sprich jetzt normal … ' + left; if (left <= 0) { clearInterval(iv); m.stop(); } }, 1000);
});

$('#btnSavePaste').addEventListener('click', () => {
  const text = $('#inText').value.trim();
  if (!text) return;
  st.local.unshift({ id: 'l' + Date.now(), titel: $('#inTitle').value.trim() || text.split(/\s+/).slice(0, 5).join(' '), text });
  LS.set('local', st.local);
  $('#inTitle').value = ''; $('#inText').value = '';
  closeSheet(); renderList();
});

/* ---------- Knoepfe ---------- */
$('#btnRefresh').addEventListener('click', () => refresh());
$('#btnPaste').addEventListener('click', () => openSheet('sheetPaste'));
$('#btnSettings').addEventListener('click', () => { syncSettings(); openSheet('sheetSettings'); });
$('#btnBack').addEventListener('click', closePrompt);
$('#btnStart').addEventListener('click', () => start(true));
$('#btnStartNoCam').addEventListener('click', () => start(false));
$('#btnMic').addEventListener('click', () => listening ? stopListen() : startListen());
$('#btnRec').addEventListener('click', toggleRec);
$('#btnSent').addEventListener('click', sentenceBack);
$('#btnSmaller').addEventListener('click', () => { st.font = Math.max(22, st.font - 3); LS.set('font', st.font); layout(); scrollToPos(); });
$('#btnBigger').addEventListener('click', () => { st.font = Math.min(64, st.font + 3); LS.set('font', st.font); layout(); scrollToPos(); });
$('#btnCam').addEventListener('click', async () => {
  if (!stream || stream.getTracks().some(t => t.readyState !== 'live')) { if (await camOn()) { warn(''); startListen(); } return; }
  st.camBig = !st.camBig; LS.set('camBig', st.camBig);
  $('#prompt').classList.toggle('big', st.camBig);
  $('#btnCam').classList.toggle('on', st.camBig);
});
$('#btnTakes').addEventListener('click', () => { renderTakes(); openSheet('sheetTakes'); });
window.addEventListener('resize', () => { layout(); });
window.addEventListener('beforeunload', e => { if (takes.some(t => !t.saved)) { e.preventDefault(); e.returnValue = ''; } });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});

renderList();
refresh(true);

// fuer Tests am PC
window.__tp = {
  follow, get pos() { return pos; }, get shown() { return shown; }, get rate() { return rate; }, tokens: () => tokens.map(t => t.n),
  voice(t) { listening = true; lastVoice = Date.now(); follow(t); },
  // Kunst-Kamera fuer Tests am PC (Canvas + Testton), ersetzt getUserMedia
  fakeCam(stumm) {
    const c = document.createElement('canvas'); c.width = 270; c.height = 480;
    const g = c.getContext('2d'); let f = 0;
    setInterval(() => { g.fillStyle = 'hsl(' + (f++ * 7 % 360) + ',60%,40%)'; g.fillRect(0, 0, 270, 480); }, 33);
    const ac = new AudioContext(), o = ac.createOscillator(), dst = ac.createMediaStreamDestination(); if (!stumm) o.connect(dst); o.start();
    stream = new MediaStream([...c.captureStream(30).getVideoTracks(), ...dst.stream.getAudioTracks()]);
    cam.srcObject = stream; cam.classList.add('live'); $('#btnRec').disabled = false; log('Kunst-Kamera an');
  },
  get takes() { return takes.map(t => ({ dur: t.dur, size: t.blob.size, name: t.name, audio: t.audio })); },
  log: () => LOG.slice()
};
}
