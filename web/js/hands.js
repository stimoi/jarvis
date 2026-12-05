// Contrôle par les mains : webcam -> MediaPipe Hand Landmarker (exécuté localement, rien n'est envoyé) -> gestes -> souris.
//  • ?mode=tuto    : tutoriel interactif, curseur d'entraînement dans la page (le vrai PC ne bouge pas)
//  • ?mode=control : mini-fenêtre de l'appli de bureau, les gestes pilotent la vraie souris (via l'agent local)
import { createGestures, createDualGestures } from './gestures.js';
import { GESTURES, GESTURES_BOTH, ACTION, actionsFor, loadConfig, saveConfig, DEFAULT_MAP, DEFAULT_MAP2, DEFAULT_BOTH, DEFAULT_OPTS } from './gesture-actions.js';

const $ = (s) => document.querySelector(s);
const desktop = window.jarvisDesktop || null;
const MODE = new URLSearchParams(location.search).get('mode') === 'control' && desktop?.hands ? 'control' : 'tuto';
const VENDOR = '/vendor/mediapipe';
const CONN = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
const store = { get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

document.body.classList.toggle('control', MODE === 'control');
$(MODE === 'control' ? '#ctl' : '#tuto').hidden = false;
const view = $(MODE === 'control' ? '#ctl-view' : '#view');
const ctx = view.getContext('2d');
const video = $('#cam');
const say = (t) => { if (MODE === 'control') $('#ctl-state').textContent = t; else $('#status').textContent = t; };

// ---------------------------------------------------------------- caméra
async function listCams() {
  const sel = $('#cam-select');
  if (!sel) return;
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const cur = store.get('jv-cam', '');
  sel.replaceChildren(new Option('Par défaut', ''), ...cams.map((c, i) => new Option(c.label || `Caméra ${i + 1}`, c.deviceId)));
  sel.value = cams.some((c) => c.deviceId === cur) ? cur : '';
}
let stream = null;
async function startCam() {
  stream?.getTracks().forEach((t) => t.stop());
  const id = store.get('jv-cam', '');
  stream = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }, audio: false })
    .catch((e) => { if (id) { store.set('jv-cam', ''); return navigator.mediaDevices.getUserMedia({ video: true, audio: false }); } throw e; });
  video.srcObject = stream;
  await video.play();
  listCams().catch(() => {});
}
$('#cam-select')?.addEventListener('change', (e) => { store.set('jv-cam', e.target.value); startCam().catch((err) => say(`Caméra : ${err.message}`)); });
navigator.mediaDevices?.addEventListener?.('devicechange', () => listCams().catch(() => {}));

// ---------------------------------------------------------------- MediaPipe
async function loadModel() {
  const { FilesetResolver, HandLandmarker } = await import(`${VENDOR}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(VENDOR);
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: `${VENDOR}/hand_landmarker.task`, delegate }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5 });
  try { return await HandLandmarker.createFromOptions(files, opts('GPU')); } catch { return HandLandmarker.createFromOptions(files, opts('CPU')); }
}

// ---------------------------------------------------------------- dessin
function draw(hands, status) {
  const w = view.clientWidth; const h = view.clientHeight;
  if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w, 0); ctx.scale(-1, 1); // miroir : la main droite apparaît à droite
  if (video.videoWidth) {
    const s = Math.max(w / video.videoWidth, h / video.videoHeight);
    const vw = video.videoWidth * s; const vh = video.videoHeight * s;
    ctx.globalAlpha = MODE === 'control' ? 0.75 : 1;
    ctx.drawImage(video, (w - vw) / 2, (h - vh) / 2, vw, vh);
    ctx.globalAlpha = 1;
    const P = (p) => [(w - vw) / 2 + p.x * vw, (h - vh) / 2 + p.y * vh];
    hands.forEach((hd, i) => {
      const lm = hd.lm;
      ctx.strokeStyle = status.paused ? '#ffb62e' : status.mode === 'both' ? '#38f0a8' : i === 0 ? '#3de6ff' : '#b18cff'; ctx.lineWidth = 2;
      for (const [a, b] of CONN) { const [x1, y1] = P(lm[a]); const [x2, y2] = P(lm[b]); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
      ctx.fillStyle = status.mode === 'drag' ? '#38f0a8' : '#c4f4ff';
      for (const p of lm) { const [x, y] = P(p); ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); }
    });
    // deux mains reliées : un trait entre les deux index
    if (status.mode === 'both' && hands.length === 2) {
      const [x1, y1] = P(hands[0].lm[8]); const [x2, y2] = P(hands[1].lm[8]);
      ctx.strokeStyle = '#38f0a8'; ctx.setLineDash([6, 6]); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  ctx.restore();
}
const LABEL = { point: 'Curseur', drag: 'Clic maintenu', right: 'Clic droit', pinch: 'Pincement', move: '« V » : monte / descends', swipe: 'Balayage', hold: 'Pose tenue…', paused: 'En pause (refais le geste de pause pour reprendre)', none: 'Montre ta main' };
const GNAME = Object.fromEntries([...GESTURES, ...GESTURES_BOTH].map((g) => [g.id, g]));
const POSE_ICON = { fist: '✊', thumb_up: '👍', thumb_down: '👎', point: '☝️', rock: '🤘', shaka: '🤙', pinky: '🫰', v_move: '✌️', three: '🖖' };

// ---------------------------------------------------------------- boucle
// Configuration (localStorage partagé entre les fenêtres de l'appli) : actions choisies + sensibilité
let cfg = loadConfig();
const engineOpts = () => ({ zoneSize: cfg.opts.zoneSize, smoothing: cfg.opts.smoothing, pinch: cfg.opts.pinch, holdMs: cfg.opts.holdMs, mirror: cfg.opts.mirror, scrollGain: cfg.opts.scrollGain });
const dualOpts = () => ({ map: cfg.map, map2: cfg.map2, both: cfg.both, twoHands: cfg.opts.twoHands, primary: cfg.opts.primary, ...engineOpts() });
// contrôle : actions de l'utilisateur (deux mains) ; tutoriel : gestes par défaut, une main (les étapes les enseignent)
// + aperçu en direct des actions choisies (deux mains)
let gestures = MODE === 'control' ? createDualGestures(dualOpts()) : createDualGestures({ map: DEFAULT_MAP, twoHands: false, ...engineOpts() });
let preview = MODE === 'control' ? null : createDualGestures(dualOpts());
function rebuild() {
  if (MODE === 'control') { for (const ev of gestures.reset()) desktop.hands.input(ev); gestures = createDualGestures(dualOpts()); }
  else { gestures = createDualGestures({ map: DEFAULT_MAP, twoHands: false, ...engineOpts() }); preview = createDualGestures(dualOpts()); }
}
// réglages modifiés dans une autre fenêtre (tutoriel / configuration) : appliqués immédiatement
window.addEventListener('storage', (e) => { if (e.key === 'jv-gestures') { cfg = loadConfig(); rebuild(); if (MODE !== 'control') { renderGestureList(); renderOpts(); } } });
let model = null;
let lastVideoTime = -1;
async function boot() {
  try {
    say('Ouverture de la caméra…');
    await startCam();
    say('Chargement du suivi des mains…');
    model = await loadModel();
    say('Prêt : montre ta main ouverte');
    if (MODE === 'control') desktop.hands.ready();
    tick();
  } catch (e) {
    say(e.name === 'NotAllowedError' ? 'Accès à la caméra refusé.' : e.name === 'NotFoundError' ? 'Aucune webcam trouvée : branche-en une.' : `Erreur : ${e.message}`);
    if (MODE === 'control') desktop.hands.error(String(e.message || e.name));
  }
}
function tick() {
  // setTimeout (et non requestAnimationFrame) : continue même si la fenêtre n'est pas au premier plan
  setTimeout(tick, 33);
  if (!model || video.readyState < 2 || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  const t = performance.now();
  let res;
  try { res = model.detectForVideo(video, t); } catch { return; }
  const labels = res.handedness || res.handednesses || [];
  frame((res.landmarks || []).map((lm, i) => ({ lm, label: labels[i]?.[0]?.categoryName })), t);
}
/** Une image : `hands` = [{ lm, label }] (ou, pour les tests, les points d'une seule main / null). */
function frame(hands, t) {
  if (!Array.isArray(hands) || (hands.length && !hands[0]?.lm)) hands = hands ? [{ lm: hands }] : [];
  // le tutoriel suit la main principale (une seule main) ; le contrôle et l'aperçu utilisent les deux
  const tutoHands = MODE === 'control' ? hands : pickPrimary(hands);
  const { events, status } = gestures.update(tutoHands, t);
  draw(hands, status);
  if (MODE === 'control') control(events, status);
  else { tutorial(events, status, tutoHands[0]?.lm || null, t); livePreview(hands, t); }
}
/** Main principale (droite par défaut) quand deux mains sont visibles. */
function pickPrimary(hands) {
  if (hands.length < 2) return hands;
  const mx = (h) => { const x = (h.lm[5].x + h.lm[9].x) / 2; return cfg.opts.mirror ? 1 - x : x; };
  const sorted = [...hands].sort((a, b) => mx(a) - mx(b));
  return [cfg.opts.primary === 'left' ? sorted[0] : sorted[sorted.length - 1]];
}
if (MODE === 'tuto') window.__hands = { frame }; // tests du tutoriel avec des mains synthétiques (aucun effet sur le PC)

// ---------------------------------------------------------------- mode contrôle (vraie souris)
let firedTimer = null;
function control(events, status) {
  for (const ev of events) {
    if (ev.k === 'pause') { desktop.hands.notify(ev.paused ? 'pause' : 'resume'); continue; }
    if (ev.k === 'fired') { showFired(ev); continue; }
    desktop.hands.input(ev); // souris, raccourci (liste blanche dans l'appli), commande JARVIS, arrêt
  }
  const box = $('#ctl');
  box.classList.toggle('paused', !!status.paused);
  box.classList.toggle('nohand', !status.hand);
  say(status.hand ? LABEL[status.mode] || '' : status.paused ? LABEL.paused : 'Montre ta main');
}
desktop?.hands?.onStop?.(() => { for (const ev of gestures.reset()) desktop.hands.input(ev); });
/** Affiche brièvement l'action déclenchée (mini-fenêtre). */
function showFired(ev) {
  if (['click', 'right', 'middle'].includes(ev.a)) return; // trop fréquent pour l'afficher
  let tag = $('#ctl .ctl-fired');
  if (!tag) { tag = document.createElement('div'); tag.className = 'ctl-fired'; $('#ctl').append(tag); }
  tag.textContent = `${GNAME[ev.g]?.icon || ''} ${ACTION[ev.a]?.label || ev.a}`;
  tag.hidden = false;
  clearTimeout(firedTimer); firedTimer = setTimeout(() => { tag.hidden = true; }, 1400);
}

// ---------------------------------------------------------------- tutoriel (curseur d'entraînement)
const STEPS = [
  { t: 'Montre ta main ouverte', how: 'Paume face à la caméra, doigts écartés.' },
  { t: 'Déplace le curseur sur la cible ronde', how: 'Bouge toute la main ; le curseur suit tes jointures.' },
  { t: 'Clic : pince pouce + index', how: 'Touche le bout de l’index avec le pouce, garde les autres doigts ouverts, puis relâche. Vise « Clique-moi ».' },
  { t: 'Clic droit : pince pouce + majeur', how: 'Sur la zone « Clic droit ici ».' },
  { t: 'Défiler : fais un « V » et monte / descends la main', how: 'Index + majeur levés, autres doigts repliés. Fais défiler la liste.' },
  { t: 'Changer de page : 3 doigts et balaie', how: 'Index, majeur, annulaire levés ; balaie vers la droite (page suivante) ou la gauche (précédente).' },
  { t: 'Pause de sécurité : poing fermé 1 s', how: 'Fais un poing 1 seconde : le contrôle se met en pause. Recommence pour reprendre.' },
];
let step = 0;
let hoverSince = 0, handSince = 0, scrolled = 0, paused2 = 0;
const vc = $('#vcursor');
const stage = $('#stage');
function renderSteps() {
  $('#steps').replaceChildren(...STEPS.map((s, i) => {
    const li = document.createElement('li');
    li.className = i < step ? 'ok' : i === step ? 'cur' : '';
    li.textContent = s.t;
    if (i === step) { const h = document.createElement('span'); h.className = 'how'; h.textContent = s.how; li.append(h); }
    return li;
  }));
  $('#t-count').textContent = step < STEPS.length ? `— étape ${step + 1}/${STEPS.length}` : '— terminé !';
  const done = step >= STEPS.length;
  $('#t-skip').hidden = done;
  $('#t-start').hidden = !(done && desktop?.hands);
  $('#t-nodesk').hidden = !(done && !desktop?.hands);
}
const next = () => { step++; renderSteps(); if (step >= STEPS.length) say('Bravo ! Tu maîtrises les gestes.'); };
$('#t-skip')?.addEventListener('click', next);
$('#t-start')?.addEventListener('click', () => desktop.hands.start());
const list = $('#tg-list');
if (list) for (let i = 1; i <= 40; i++) { const li = document.createElement('li'); li.textContent = `Élément ${i}`; list.append(li); }
let page = 0;
const showPage = () => $('#tg-pages').querySelectorAll('div').forEach((d) => { d.style.transform = `translateX(${-page * 100}%)`; });
const under = (x, y) => document.elementsFromPoint(x, y).find((e) => e.matches?.('.target, .tbtn, .tlist, .pages'));

function tutorial(events, status, lm, tNow = performance.now()) {
  const r = stage.getBoundingClientRect();
  const cx = r.left + (status.cursor?.x ?? 0.5) * r.width; const cy = r.top + (status.cursor?.y ?? 0.5) * r.height;
  vc.style.left = `${cx - r.left}px`; vc.style.top = `${cy - r.top}px`;
  vc.classList.toggle('down', status.mode === 'drag');
  vc.classList.toggle('right', status.mode === 'right');
  vc.classList.toggle('paused', !!status.paused);
  document.querySelectorAll('.hot').forEach((e) => e.classList.remove('hot'));
  const el = under(cx, cy);
  el?.classList.add('hot');
  say(status.hand ? `${status.gesture && POSE_ICON[status.gesture] ? `${POSE_ICON[status.gesture]} ` : ''}${LABEL[status.mode] || ''}${status.hold != null && status.hold < 1 ? ` ${Math.round(status.hold * 100)} %` : ''}` : status.paused ? LABEL.paused : 'Montre ta main');
  // étape 1 : main visible 1 s
  if (step === 0) { if (lm) { handSince ||= tNow; if (tNow - handSince > 1000) next(); } else handSince = 0; }
  // étape 2 : survol de la cible 0,6 s
  if (step === 1) { if (el?.id === 'tg-hover') { hoverSince ||= tNow; if (tNow - hoverSince > 600) { $('#tg-hover').classList.add('done'); next(); } } else hoverSince = 0; }
  for (const ev of events) {
    if (ev.k === 'd' && ev.b === 'l' && el?.id === 'tg-click' && step === 2) { $('#tg-click').classList.add('done'); $('#tg-click').textContent = 'Cliqué ✔'; next(); }
    if (ev.k === 'd' && ev.b === 'r' && el?.id === 'tg-right' && step === 3) { $('#tg-right').classList.add('done'); next(); }
    if (ev.k === 's') { list.scrollTop -= ev.n * 24; if (step === 4 && (scrolled += Math.abs(ev.n)) >= 6) next(); }
    if (ev.k === 'p' && /^alt\+(left|right)$/.test(ev.keys)) { page = Math.max(0, Math.min(2, page + (ev.keys === 'alt+right' ? 1 : -1))); showPage(); if (step === 5) next(); }
    if (ev.k === 'pause') { if (step === 6 && ++paused2 >= 2) next(); else if (step === 6 && ev.paused) say('En pause ✔ — refais un poing 1 s pour reprendre'); }
  }
}

// ---------------------------------------------------------------- onglets
document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(id) {
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
  document.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== id; });
}

// ---------------------------------------------------------------- onglet « Gestes & actions »
const rows = {};
const SECTIONS = [
  { key: '1', map: 'map', title: 'Main principale (curseur)', list: GESTURES },
  { key: '2', map: 'map2', title: 'Deuxième main (agit là où est le curseur)', list: GESTURES },
  { key: 'b', map: 'both', title: 'Les deux mains ensemble', list: GESTURES_BOTH },
];
function renderGestureList() {
  const box = $('#g-list'); if (!box) return;
  box.replaceChildren();
  for (const sec of SECTIONS) {
    const h = document.createElement('h4'); h.className = 'g-sec'; h.textContent = sec.title; box.append(h);
    if (sec.key !== '1' && !cfg.opts.twoHands) { const p = document.createElement('p'); p.className = 'muted small'; p.textContent = 'Deuxième main désactivée (onglet Réglages).'; box.append(p); continue; }
    for (const g of sec.list) renderRow(box, sec, g);
  }
}
function renderRow(box, sec, g) {
  {
    const row = document.createElement('div'); row.className = 'g-row'; rows[`${sec.key}:${g.id}`] = row;
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = g.icon;
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = g.label;
    const how = document.createElement('small'); how.textContent = g.how; nm.append(how);
    const sel = document.createElement('select'); sel.setAttribute('aria-label', `Action pour : ${g.label}`);
    let group = null;
    for (const a of actionsFor(g)) {
      if (a.group !== group?.label) { group = document.createElement('optgroup'); group.label = a.group; sel.append(group); }
      group.append(new Option(a.label, a.id));
    }
    sel.value = cfg[sec.map][g.id];
    sel.onchange = () => { cfg[sec.map][g.id] = sel.value; saveConfig(cfg); rebuild(); };
    row.append(ic, nm, sel); box.append(row);
  }
}
$('#g-reset')?.addEventListener('click', () => { cfg.map = { ...DEFAULT_MAP }; cfg.map2 = { ...DEFAULT_MAP2 }; cfg.both = { ...DEFAULT_BOTH }; saveConfig(cfg); rebuild(); renderGestureList(); });
let fireTimer = null;
function livePreview(hands, t) {
  if (!preview) return;
  const { events, status } = preview.update(hands, t);
  const g1 = status.mode === 'both' ? `b:${status.gesture}` : status.gesture && status.gesture !== 'three' ? `1:${status.gesture}` : status.mode === 'move' ? '1:v_move' : null;
  const g2 = status.gesture2 && status.gesture2 !== 'three' ? `2:${status.gesture2}` : status.mode2 === 'move' ? '2:v_move' : null;
  for (const [id, row] of Object.entries(rows)) row.classList.toggle('live', id === g1 || id === g2);
  for (const ev of events) {
    if (ev.k !== 'fired' && ev.k !== 'pause') continue;
    const id = ev.k === 'pause' ? Object.keys(cfg.map).find((g) => cfg.map[g] === 'pause') : ev.g;
    const key = ev.k === 'pause' ? `1:${id}` : String(ev.g).startsWith('both_') ? `b:${ev.g}` : `${ev.hand === 2 ? 2 : 1}:${ev.g}`;
    const label = ev.k === 'pause' ? (ev.paused ? 'Pause' : 'Reprise') : ACTION[ev.a]?.label;
    const box = $('#g-fired'); box.hidden = false; box.textContent = `${ev.hand === 2 ? '2e main · ' : ''}${GNAME[id]?.icon || ''} ${GNAME[id]?.label || id} → ${label}`;
    rows[key]?.classList.add('fire');
    clearTimeout(fireTimer); fireTimer = setTimeout(() => { Object.values(rows).forEach((r) => r.classList.remove('fire')); }, 900);
  }
}

// ---------------------------------------------------------------- onglet « Réglages »
const OPT_UI = [
  ['o-zone', 'zoneSize', (v) => `${Math.round((0.64 / v) * 100)} %`, true],
  ['o-smooth', 'smoothing', (v) => (v < 1 ? 'fort' : v > 2.5 ? 'faible' : 'moyen')],
  ['o-pinch', 'pinch', (v) => (v > 0.4 ? 'très sensible' : v < 0.28 ? 'peu sensible' : 'normale')],
  ['o-hold', 'holdMs', (v) => `${(v / 1000).toFixed(2).replace('.', ',')} s`],
  ['o-scroll', 'scrollGain', (v) => `${Math.round((v / 40) * 100)} %`],
];
function renderOpts() {
  for (const [id, key, fmt, invert] of OPT_UI) {
    const el = $(`#${id}`); if (!el) continue;
    // vitesse du curseur : une petite zone = curseur rapide, on inverse donc le curseur visuel
    el.value = invert ? (0.3 + 0.9 - cfg.opts[key]) : cfg.opts[key];
    $(`#${id}-v`).textContent = `— ${fmt(cfg.opts[key])}`;
    el.oninput = () => { const v = Number(el.value); cfg.opts[key] = invert ? +(0.3 + 0.9 - v).toFixed(2) : v; $(`#${id}-v`).textContent = `— ${fmt(cfg.opts[key])}`; };
    el.onchange = () => { saveConfig(cfg); rebuild(); };
  }
  const m = $('#o-mirror'); if (m) { m.checked = cfg.opts.mirror; m.onchange = () => { cfg.opts.mirror = m.checked; saveConfig(cfg); rebuild(); }; }
  const two = $('#o-two'); if (two) { two.checked = cfg.opts.twoHands; two.onchange = () => { cfg.opts.twoHands = two.checked; saveConfig(cfg); rebuild(); renderGestureList(); }; }
  const pr = $('#o-primary'); if (pr) { pr.value = cfg.opts.primary; pr.onchange = () => { cfg.opts.primary = pr.value; saveConfig(cfg); rebuild(); }; }
}
$('#o-reset')?.addEventListener('click', () => { cfg.opts = { ...DEFAULT_OPTS }; saveConfig(cfg); rebuild(); renderOpts(); });

if (MODE === 'tuto') {
  renderSteps(); renderGestureList(); renderOpts(); listCams().catch(() => {});
  const tab = location.hash.slice(1);
  if (['gestes', 'reglages'].includes(tab)) showTab(tab);
}
window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (['tuto', 'gestes', 'reglages'].includes(t)) showTab(t); });
boot();
