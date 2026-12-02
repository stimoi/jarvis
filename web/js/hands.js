// Contrôle par les mains : webcam -> MediaPipe Hand Landmarker (exécuté localement, rien n'est envoyé) -> gestes -> souris.
//  • ?mode=tuto    : tutoriel interactif, curseur d'entraînement dans la page (le vrai PC ne bouge pas)
//  • ?mode=control : mini-fenêtre de l'appli de bureau, les gestes pilotent la vraie souris (via l'agent local)
import { createGestures } from './gestures.js';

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
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: `${VENDOR}/hand_landmarker.task`, delegate }, runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5 });
  try { return await HandLandmarker.createFromOptions(files, opts('GPU')); } catch { return HandLandmarker.createFromOptions(files, opts('CPU')); }
}

// ---------------------------------------------------------------- dessin
function draw(lm, status) {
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
    if (lm) {
      const P = (p) => [(w - vw) / 2 + p.x * vw, (h - vh) / 2 + p.y * vh];
      ctx.strokeStyle = status.paused ? '#ffb62e' : '#3de6ff'; ctx.lineWidth = 2;
      for (const [a, b] of CONN) { const [x1, y1] = P(lm[a]); const [x2, y2] = P(lm[b]); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
      ctx.fillStyle = status.mode === 'drag' ? '#38f0a8' : '#c4f4ff';
      for (const p of lm) { const [x, y] = P(p); ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  ctx.restore();
}
const LABEL = { point: 'Curseur', drag: 'Clic maintenu', right: 'Clic droit', scroll: 'Défilement', swipe: 'Balayage', fist: 'Poing…', paused: 'En pause (poing 1 s pour reprendre)', none: 'Montre ta main' };

// ---------------------------------------------------------------- boucle
const gestures = createGestures();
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
  frame(res.landmarks?.[0] || null, t);
}
function frame(lm, t) {
  const { events, status } = gestures.update(lm, t);
  draw(lm, status);
  if (MODE === 'control') control(events, status);
  else tutorial(events, status, lm, t);
}
if (MODE === 'tuto') window.__hands = { frame }; // tests du tutoriel avec des mains synthétiques (aucun effet sur le PC)

// ---------------------------------------------------------------- mode contrôle (vraie souris)
function control(events, status) {
  for (const ev of events) {
    if (ev.k === 'pause') { desktop.hands.notify(ev.paused ? 'pause' : 'resume'); continue; }
    desktop.hands.input(ev);
  }
  const box = $('#ctl');
  box.classList.toggle('paused', !!status.paused);
  box.classList.toggle('nohand', !status.hand);
  say(status.hand ? LABEL[status.mode] || '' : status.paused ? LABEL.paused : 'Montre ta main');
}
desktop?.hands?.onStop?.(() => { for (const ev of gestures.reset()) desktop.hands.input(ev); });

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
  say(status.hand ? `${LABEL[status.mode] || ''}${status.fist ? ` ${Math.round(status.fist * 100)} %` : ''}` : status.paused ? LABEL.paused : 'Montre ta main');
  // étape 1 : main visible 1 s
  if (step === 0) { if (lm) { handSince ||= tNow; if (tNow - handSince > 1000) next(); } else handSince = 0; }
  // étape 2 : survol de la cible 0,6 s
  if (step === 1) { if (el?.id === 'tg-hover') { hoverSince ||= tNow; if (tNow - hoverSince > 600) { $('#tg-hover').classList.add('done'); next(); } } else hoverSince = 0; }
  for (const ev of events) {
    if (ev.k === 'd' && ev.b === 'l' && el?.id === 'tg-click' && step === 2) { $('#tg-click').classList.add('done'); $('#tg-click').textContent = 'Cliqué ✔'; next(); }
    if (ev.k === 'd' && ev.b === 'r' && el?.id === 'tg-right' && step === 3) { $('#tg-right').classList.add('done'); next(); }
    if (ev.k === 's') { list.scrollTop -= ev.n * 24; if (step === 4 && (scrolled += Math.abs(ev.n)) >= 6) next(); }
    if (ev.k === 'p') { page = Math.max(0, Math.min(2, page + (ev.keys === 'alt+right' ? 1 : -1))); showPage(); if (step === 5) next(); }
    if (ev.k === 'pause') { if (step === 6 && ++paused2 >= 2) next(); else if (step === 6 && ev.paused) say('En pause ✔ — refais un poing 1 s pour reprendre'); }
  }
}

if (MODE === 'tuto') { renderSteps(); listCams().catch(() => {}); }
boot();
