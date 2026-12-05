// Moteur de gestes « à la Meta Quest » : 21 points de la main (MediaPipe) -> gestes reconnus -> actions configurables.
// Pur (aucune dépendance au navigateur) : testé par scripts/test-gestures.js.
//
//  • main ouverte : déplace le curseur (repère : les jointures, stables pendant un pincement)
//  • 18 gestes reconnus (voir gesture-actions.js) : pincements (4 doigts), poses tenues (poing, pouce haut/bas, index,
//    cornes, shaka, auriculaire), balayages à 3 doigts (4 directions), pousser / tirer, « V » + mouvement.
//  • chaque geste déclenche l'action choisie par l'utilisateur (souris, raccourci, multimédia, JARVIS…).
//
// Sorties (events) : {k:'m',x,y} curseur · {k:'d'|'u',b} bouton · {k:'s',n} molette · {k:'p',keys} raccourci
//                    {k:'jarvis',a} commande JARVIS · {k:'pause',paused} · {k:'stop'} · {k:'fired',g,a} (pour l'affichage)
import { ACTION, DEFAULT_MAP, DEFAULT_MAP2, DEFAULT_BOTH } from './gesture-actions.js';

const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Filtre « One Euro » : lisse le tremblement à l'arrêt sans ajouter de retard quand la main bouge vite. */
class OneEuro {
  constructor(minCutoff = 1.2, beta = 8, dCutoff = 1) { Object.assign(this, { minCutoff, beta, dCutoff }); this.x = null; this.dx = 0; this.t = 0; }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(v, t) {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    const dx = (v - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x);
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}

/** Doigts tendus : [pouce, index, majeur, annulaire, auriculaire]. */
export function fingersUp(lm) {
  const w = lm[0];
  const up = (tip, pip) => d2(lm[tip], w) > d2(lm[pip], w) * 1.12;
  const scale = d2(lm[0], lm[9]) || 1e-6;
  return [d2(lm[4], lm[5]) / scale > 0.75, up(8, 6), up(12, 10), up(16, 14), up(20, 18)];
}

/** Pose de la main (hors pincement) : palm, fist, thumb_up, thumb_down, point, v, three, rock, shaka, pinky, other. */
export function poseOf(lm, f = fingersUp(lm)) {
  const [t, i, m, r, p] = f;
  const scale = d2(lm[0], lm[9]) || 1e-6;
  if (!i && !m && !r && !p) {
    if (t && (lm[2].y - lm[4].y) / scale > 0.55) return 'thumb_up';
    if (t && (lm[4].y - lm[2].y) / scale > 0.55) return 'thumb_down';
    return 'fist';
  }
  if (i && m && r && p) return 'palm';
  if (i && !m && !r && !p) return 'point';
  if (i && m && !r && !p) return 'v';
  if (i && m && r && !p) return 'three';
  if (i && !m && !r && p) return 'rock';
  if (!i && !m && !r && p) return t ? 'shaka' : 'pinky';
  return 'other';
}

const TIPS = { pinch_index: 8, pinch_middle: 12, pinch_ring: 16, pinch_pinky: 20 };
const FINGER = { pinch_index: 1, pinch_middle: 2, pinch_ring: 3, pinch_pinky: 4 };
const HOLD_POSES = ['fist', 'thumb_up', 'thumb_down', 'point', 'rock', 'shaka', 'pinky'];

export function createGestures(options = {}) {
  const { map: userMap, ...rest } = options;
  const map = { ...DEFAULT_MAP, ...(userMap || {}) };
  const o = {
    zoneSize: 0.64, // largeur de l'image caméra qui couvre tout l'écran (plus petit = curseur plus rapide)
    mirror: true,
    pinch: 0.34, // distance pouce-doigt / taille de la main pour « pincé » (relâché au-dessus de pinch × 1,47)
    freezeMs: 180, // curseur figé juste après un pincement (le clic ne « glisse » pas)
    scrollGain: 40, // crans de molette par unité d'image
    holdMs: 600, fistMs: 1000, repeatMs: 350,
    swipeDist: 0.16, swipeMs: 450, swipeCooldown: 900,
    pushRatio: 1.22, pushMs: 350,
    lostMs: 350,
    smoothing: 1.2,
    ...rest,
  };
  const zx0 = 0.5 - o.zoneSize / 2; const zx1 = 0.5 + o.zoneSize / 2;
  const zy0 = 0.42 - o.zoneSize * 0.47; const zy1 = 0.42 + o.zoneSize * 0.47;
  const pinchOut = o.pinch * 1.47;
  const fx = new OneEuro(o.smoothing); const fy = new OneEuro(o.smoothing);
  const s = {
    paused: false, held: null, heldBtn: null, freezeUntil: 0, lastSeen: 0, cursor: null, lastSent: null,
    pose: null, poseSince: 0, fired: false, lastRepeat: 0,
    moveRef: null, moveAcc: 0, swipe: null, swipeBlock: 0, scaleHist: [], mode: 'none',
  };
  const actionOf = (g) => ACTION[map[g]] || ACTION.none;

  function release(out) {
    if (s.heldBtn) { out.push({ k: 'u', b: s.heldBtn }); s.heldBtn = null; }
    s.held = null;
  }
  /** Exécute l'action liée au geste `g` (pour un appui : `phase` = 'down' | 'up'). */
  function fire(g, out, phase = 'once') {
    const a = actionOf(g);
    if (a.id === 'none') return;
    if (a.special === 'pause') { if (phase !== 'up') { s.paused = !s.paused; out.push({ k: 'pause', paused: s.paused }); } return; }
    if (s.paused) return;
    if (phase === 'up') { if (a.mouse && !a.double && s.heldBtn) { out.push({ k: 'u', b: s.heldBtn }); s.heldBtn = null; } return; }
    out.push({ k: 'fired', g, a: a.id });
    if (a.mouse) {
      if (a.double) out.push({ k: 'd', b: 'l' }, { k: 'u', b: 'l' }, { k: 'd', b: 'l' }, { k: 'u', b: 'l' });
      else if (phase === 'down') { out.push({ k: 'd', b: a.mouse }); s.heldBtn = a.mouse; }
      else out.push({ k: 'd', b: a.mouse }, { k: 'u', b: a.mouse });
    } else if (a.keys) out.push({ k: 'p', keys: a.keys });
    else if (a.jarvis) out.push({ k: 'jarvis', a: a.jarvis });
    else if (a.special === 'stop') out.push({ k: 'stop' });
  }
  const status = (extra = {}) => ({ hand: true, paused: s.paused, mode: s.mode, cursor: s.cursor, gesture: s.held || (s.pose && s.pose !== 'palm' ? s.pose : null), ...extra });

  /** Une image : `lm` = 21 points normalisés (ou null si aucune main) ; renvoie { events, status }. */
  function update(lm, t) {
    const out = [];
    if (!lm) {
      if (s.lastSeen && t - s.lastSeen > o.lostMs) { release(out); fx.reset(); fy.reset(); s.moveRef = null; s.swipe = null; s.mode = 'none'; s.pose = null; s.scaleHist = []; }
      return { events: out, status: { hand: false, paused: s.paused, mode: s.mode, cursor: s.cursor } };
    }
    s.lastSeen = t;
    const scale = d2(lm[0], lm[9]) || 1e-6;
    const f = fingersUp(lm);
    const pose = poseOf(lm, f);
    const px = (lm[5].x + lm[9].x + lm[13].x) / 3;
    const py = (lm[5].y + lm[9].y + lm[13].y) / 3;
    const mx = o.mirror ? 1 - px : px;

    // ---- pincements : le pouce touche le doigt le plus proche ; il faut au moins un AUTRE doigt tendu
    // (sinon un poing, où le pouce touche souvent l'index, provoquerait un clic)
    const dist = Object.fromEntries(Object.entries(TIPS).map(([g, tip]) => [g, d2(lm[4], lm[tip]) / scale]));
    let pinch = null;
    if (s.held) pinch = dist[s.held] < pinchOut ? s.held : null;
    else {
      const [best, bd] = Object.entries(dist).sort((a, b) => a[1] - b[1])[0];
      const others = [1, 2, 3, 4].filter((k) => k !== FINGER[best]).some((k) => f[k]);
      // Doigt replié DANS la paume (bout plus près du poignet que sa jointure) : c'est le pouce qui le tient
      // (poing, « V », 3 doigts…), pas un pincement. Pour pincer, le doigt se plie VERS le pouce, au-dessus de sa jointure.
      const tip = TIPS[best];
      const curled = d2(lm[tip], lm[0]) < d2(lm[tip - 3], lm[0]) * 1.05;
      if (bd < o.pinch && others && !curled) pinch = best;
    }

    // ---- poses tenues (hors pincement) : se déclenchent après holdMs (poing : fistMs), certaines se répètent
    if (!pinch && !s.held && HOLD_POSES.includes(pose)) {
      if (s.pose !== pose) { s.pose = pose; s.poseSince = t; s.fired = false; }
      const need = pose === 'fist' ? o.fistMs : o.holdMs;
      const a = actionOf(pose);
      if (!s.fired && t - s.poseSince >= need) { s.fired = true; s.lastRepeat = t; fire(pose, out); }
      else if (s.fired && a.repeat && !s.paused && t - s.lastRepeat >= o.repeatMs) { s.lastRepeat = t; fire(pose, out); }
      s.mode = s.paused && a.special !== 'pause' ? 'paused' : 'hold';
      s.moveRef = null; s.swipe = null; s.scaleHist = [];
      return { events: out, status: status({ hold: Math.min(1, (t - s.poseSince) / need) }) };
    }
    if (s.pose !== pose) { s.pose = pose; s.poseSince = t; s.fired = false; }
    if (s.paused) {
      // en pause, seul un pincement associé à « Pause / reprise » agit
      if (pinch && !s.held && actionOf(pinch).special === 'pause') { s.held = pinch; fire(pinch, out, 'down'); }
      if (!pinch && s.held) s.held = null;
      if (s.paused) {
        if (s.heldBtn) { out.push({ k: 'u', b: s.heldBtn }); s.heldBtn = null; } // jamais de bouton coincé pendant la pause
        if (s.held && actionOf(s.held).special !== 'pause') s.held = null;
        s.mode = 'paused';
        return { events: out, status: status() };
      }
    }

    // ---- « V » + mouvement vertical : défilement / volume / zoom
    if (pose === 'v' && !pinch && !s.held) {
      if (s.mode !== 'move') { s.moveRef = py; s.moveAcc = 0; }
      s.mode = 'move';
      const a = actionOf('v_move');
      const gain = a.id === 'scroll' ? o.scrollGain : o.scrollGain / 3;
      const step = (s.moveRef - py) * gain; // main qui monte = vers le haut
      if (step * s.moveAcc < 0) s.moveAcc = 0; // changement de sens : on oublie le reste de l'ancien sens
      s.moveAcc += step; s.moveRef = py;
      const n = Math.trunc(s.moveAcc);
      if (n && a.id !== 'none') {
        s.moveAcc -= n;
        if (a.id === 'scroll') out.push({ k: 's', n: Math.max(-10, Math.min(10, n)) });
        else for (let i = 0; i < Math.min(5, Math.abs(n)); i++) out.push({ k: 'p', keys: a.id === 'volume' ? (n > 0 ? 'volumeup' : 'volumedown') : (n > 0 ? 'ctrl+=' : 'ctrl+-') });
      }
      s.swipe = null; s.scaleHist = [];
      return { events: out, status: status({ gesture: 'v_move' }) };
    }

    // ---- balayages à 3 doigts (4 directions)
    if (pose === 'three' && !pinch && !s.held) {
      if (s.mode !== 'swipe' || !s.swipe) s.swipe = { x: mx, y: py, t };
      s.mode = 'swipe';
      if (t - s.swipe.t > o.swipeMs) s.swipe = { x: mx, y: py, t };
      const dx = mx - s.swipe.x; const dy = py - s.swipe.y;
      if (t > s.swipeBlock && Math.max(Math.abs(dx), Math.abs(dy)) >= o.swipeDist) {
        const g = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'three_right' : 'three_left') : (dy > 0 ? 'three_down' : 'three_up');
        fire(g, out);
        s.swipeBlock = t + o.swipeCooldown; s.swipe = null;
      }
      s.scaleHist = [];
      return { events: out, status: status({ gesture: 'three' }) };
    }
    s.swipe = null;

    // ---- pousser / tirer (main ouverte qui grossit / rapetisse vite)
    if (pose === 'palm' && !pinch && !s.held) {
      s.scaleHist.push({ t, v: scale });
      while (s.scaleHist.length && t - s.scaleHist[0].t > o.pushMs) s.scaleHist.shift();
      const first = s.scaleHist[0];
      if (first && t > s.swipeBlock && t - first.t > 120) {
        const r = scale / first.v;
        if (r >= o.pushRatio || r <= 1 / o.pushRatio) {
          const g = r > 1 ? 'push' : 'pull';
          if (actionOf(g).id !== 'none') { fire(g, out); s.freezeUntil = t + 400; }
          s.swipeBlock = t + o.swipeCooldown; s.scaleHist = [];
        }
      }
    } else s.scaleHist = [];

    // ---- pincements -> action (appui / relâché)
    if (pinch && !s.held) { s.held = pinch; s.freezeUntil = t + o.freezeMs; fire(pinch, out, 'down'); }
    if (!pinch && s.held) { const g = s.held; s.held = null; fire(g, out, 'up'); }
    s.mode = s.held ? (s.heldBtn === 'l' ? 'drag' : s.heldBtn === 'r' ? 'right' : 'pinch') : 'point';

    // ---- curseur : main ouverte ou pincée (figé un court instant après un pincement)
    if (o.cursor !== false && (pose === 'palm' || pose === 'other' || s.held) && t >= s.freezeUntil) {
      const rx = clamp01((mx - zx0) / (zx1 - zx0));
      const ry = clamp01((py - zy0) / (zy1 - zy0));
      const cx = fx.filter(rx, t); const cy = fy.filter(ry, t);
      s.cursor = { x: cx, y: cy };
      if (!s.lastSent || Math.hypot(cx - s.lastSent.x, cy - s.lastSent.y) > 0.0015) {
        out.unshift({ k: 'm', x: +cx.toFixed(5), y: +cy.toFixed(5) }); // le déplacement avant le clic
        s.lastSent = s.cursor;
      }
    }
    return { events: out, status: status({ pinch: s.held ? 1 : 0 }) };
  }

  return {
    update,
    get paused() { return s.paused; },
    setPaused(p) { s.paused = !!p; },
    /** Relâche tout (arrêt du contrôle). */
    reset() { const out = []; release(out); fx.reset(); fy.reset(); s.lastSent = null; s.mode = 'none'; return out; },
  };
}

// ======================================================================= deux mains
/** Pincement pouce + index franc (mêmes règles que le moteur une main). */
function pinchingIndex(lm, f, pinch) {
  const scale = d2(lm[0], lm[9]) || 1e-6;
  const curled = d2(lm[8], lm[0]) < d2(lm[5], lm[0]) * 1.05;
  return d2(lm[4], lm[8]) / scale < pinch && (f[2] || f[3] || f[4]) && !curled;
}
/** Événements d'une action (gestes à deux mains). */
function actionEvents(id) {
  const a = ACTION[id];
  if (!a || a.id === 'none') return [];
  if (a.mouse) return a.double ? [{ k: 'd', b: 'l' }, { k: 'u', b: 'l' }, { k: 'd', b: 'l' }, { k: 'u', b: 'l' }] : [{ k: 'd', b: a.mouse }, { k: 'u', b: a.mouse }];
  if (a.keys) return [{ k: 'p', keys: a.keys }];
  if (a.jarvis) return [{ k: 'jarvis', a: a.jarvis }];
  if (a.special === 'stop') return [{ k: 'stop' }];
  return [];
}

/**
 * Deux mains : la main principale (droite par défaut) tient le curseur et ses gestes ; la deuxième main a ses propres
 * actions (sans curseur : elle agit là où est le curseur, comme sur un Meta Quest) ; les gestes « reliés » utilisent les deux.
 * `hands` : [{ lm, label }] (label MediaPipe 'Left' / 'Right', facultatif).
 */
export function createDualGestures(options = {}) {
  const { map, map2, both, twoHands = true, primary: primarySide = 'right', ...rest } = options;
  const o = { pinch: 0.34, holdMs: 600, fistMs: 1000, mirror: true, bothGain: 25, ...rest };
  const bothMap = { ...DEFAULT_BOTH, ...(both || {}) };
  const one = createGestures({ map: map || DEFAULT_MAP, ...rest });
  const two = createGestures({ map: map2 || DEFAULT_MAP2, ...rest, cursor: false });
  const s = { combo: null, since: 0, fired: false, ref: 0, acc: 0 };
  // côté réel de la main (image miroir : la main droite de l'utilisateur apparaît à droite)
  const sideOf = (h) => {
    if (h.label === 'Left' || h.label === 'Right') return (h.label === 'Left') === o.mirror ? 'right' : 'left';
    return null;
  };
  const mxOf = (lm) => { const x = (lm[5].x + lm[9].x + lm[13].x) / 3; return o.mirror ? 1 - x : x; };

  function update(hands, t) {
    const list = (hands || []).filter((h) => h && h.lm);
    if (!twoHands) return one.update(list[0]?.lm || null, t);
    let prim = null; let sec = null;
    if (list.length >= 2) {
      const [a, b] = list.slice(0, 2).sort((x, y) => mxOf(x.lm) - mxOf(y.lm)); // a = gauche, b = droite (pour l'utilisateur)
      [prim, sec] = primarySide === 'right' ? [b, a] : [a, b];
    } else if (list.length === 1) {
      const side = sideOf(list[0]);
      if (!side || side === primarySide) prim = list[0]; else sec = list[0];
    }
    const out = [];
    // ---- gestes reliés (les deux mains), seulement s'ils ont une action
    if (prim && sec && !one.paused) {
      const fa = fingersUp(prim.lm); const fb = fingersUp(sec.lm);
      const pa = poseOf(prim.lm, fa); const pb = poseOf(sec.lm, fb);
      let combo = null;
      if (pinchingIndex(prim.lm, fa, o.pinch) && pinchingIndex(sec.lm, fb, o.pinch)) combo = 'both_pinch';
      else if (pa === 'fist' && pb === 'fist') combo = 'both_fist';
      else if (pa === 'thumb_up' && pb === 'thumb_up') combo = 'both_thumbs_up';
      else if (pa === 'palm' && pb === 'palm') combo = 'both_palms';
      else if (pa === 'point' && pb === 'point') combo = 'both_point';
      if (combo && bothMap[combo] !== 'none') {
        const tipDist = d2(prim.lm[8], sec.lm[8]);
        if (s.combo !== combo) { s.combo = combo; s.since = t; s.fired = false; s.ref = tipDist; s.acc = 0; out.push(...one.reset(), ...two.reset()); }
        if (combo === 'both_pinch') {
          const a = bothMap.both_pinch;
          const step = (tipDist - s.ref) * o.bothGain; s.ref = tipDist; // mains qui s'écartent = agrandir
          if (step * s.acc < 0) s.acc = 0;
          s.acc += step;
          const n = Math.trunc(s.acc);
          if (n) {
            s.acc -= n;
            for (let i = 0; i < Math.min(5, Math.abs(n)); i++) {
              if (a === 'zoom') out.push({ k: 'p', keys: n > 0 ? 'ctrl+=' : 'ctrl+-' });
              else if (a === 'volume') out.push({ k: 'p', keys: n > 0 ? 'volumeup' : 'volumedown' });
            }
            if (a === 'scroll') out.push({ k: 's', n: Math.max(-10, Math.min(10, n)) });
          }
        } else {
          const need = combo === 'both_fist' ? o.fistMs : o.holdMs;
          if (!s.fired && t - s.since >= need) {
            s.fired = true;
            const a = bothMap[combo];
            if (a === 'pause') { const p = !one.paused; one.setPaused(p); two.setPaused(p); out.push({ k: 'pause', paused: p }); }
            else { out.push({ k: 'fired', g: combo, a }, ...actionEvents(a)); }
          }
        }
        return { events: out, status: { hand: true, hands: 2, paused: one.paused, mode: 'both', gesture: combo, cursor: null, hold: combo === 'both_pinch' ? null : Math.min(1, (t - s.since) / (combo === 'both_fist' ? o.fistMs : o.holdMs)) } };
      }
    }
    s.combo = null;
    // ---- chaque main indépendamment
    const r1 = one.update(prim?.lm || null, t);
    const r2 = one.paused ? { events: two.reset(), status: { hand: !!sec } } : two.update(sec?.lm || null, t);
    out.push(...r1.events, ...r2.events.map((e) => (e.k === 'fired' ? { ...e, hand: 2 } : e)));
    // une pause demandée par l'une des mains s'applique aux deux
    const p = [...r1.events, ...r2.events].filter((e) => e.k === 'pause').pop();
    if (p) { one.setPaused(p.paused); two.setPaused(p.paused); }
    return { events: out, status: { ...r1.status, hand: !!(prim || sec), hands: list.length, gesture2: r2.status?.gesture || null, mode2: r2.status?.mode } };
  }
  return {
    update,
    get paused() { return one.paused; },
    reset() { return [...one.reset(), ...two.reset()]; },
  };
}
