// Moteur de gestes « à la Meta Quest » : 21 points de la main (MediaPipe) -> actions souris / clavier.
// Pur (aucune dépendance au navigateur) : testé par scripts/test-gestures.js.
//
//  • main ouverte ............... déplace le curseur (repère : les jointures, stables pendant un pincement)
//  • pincer pouce + index ....... clic gauche ; garder pincé et bouger = glisser-déposer
//  • pincer pouce + majeur ...... clic droit
//  • « V » (index + majeur) ..... monter / descendre la main = défiler
//  • 3 doigts (index→annulaire) . balayer à gauche / à droite = page précédente / suivante
//  • poing fermé 1 s ............ pause / reprise du contrôle (sécurité)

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
  return [d2(lm[4], lm[17]) / scale > 1.1, up(8, 6), up(12, 10), up(16, 14), up(20, 18)];
}

export function createGestures(opts = {}) {
  const o = {
    zone: { x0: 0.18, x1: 0.82, y0: 0.12, y1: 0.72 }, // partie de l'image caméra qui couvre tout l'écran
    mirror: true,
    pinchIn: 0.34, pinchOut: 0.5, // distance pouce-doigt / taille de la main (hystérésis)
    freezeMs: 180, // curseur figé juste après un pincement (le clic ne « glisse » pas)
    scrollGain: 40, // crans de molette par unité d’image (main déplacée de 20 % de l’image ≈ 8 crans)
    swipeDist: 0.16, swipeMs: 450, swipeCooldown: 900,
    fistMs: 1000, lostMs: 350,
    ...opts,
  };
  const fx = new OneEuro(); const fy = new OneEuro();
  const s = {
    paused: false, left: false, right: false, freezeUntil: 0, lastSeen: 0, cursor: null, lastSent: null,
    fistSince: 0, fistDone: false, scrollRef: null, scrollAcc: 0, swipe: null, swipeBlock: 0, mode: 'none',
  };

  function release(out) {
    if (s.left) { out.push({ k: 'u', b: 'l' }); s.left = false; }
    if (s.right) { out.push({ k: 'u', b: 'r' }); s.right = false; }
  }

  /** Une image : `lm` = 21 points normalisés (ou null si aucune main) ; renvoie { events, status }. */
  function update(lm, t) {
    const out = [];
    if (!lm) {
      if (s.lastSeen && t - s.lastSeen > o.lostMs) { release(out); fx.reset(); fy.reset(); s.scrollRef = null; s.swipe = null; s.mode = 'none'; s.fistSince = 0; }
      return { events: out, status: { hand: false, paused: s.paused, mode: s.mode, cursor: s.cursor } };
    }
    s.lastSeen = t;
    const scale = d2(lm[0], lm[9]) || 1e-6;
    const f = fingersUp(lm);
    const pinchI = d2(lm[4], lm[8]) / scale;
    const pinchM = d2(lm[4], lm[12]) / scale;
    // Poing : les 4 doigts repliés. Un pincement exige au moins un autre doigt tendu (sinon un poing, où le pouce
    // touche souvent l'index, provoquerait un clic).
    const fist = !f[1] && !f[2] && !f[3] && !f[4];
    const canPinchI = f[2] || f[3] || f[4];
    const canPinchM = f[1] || f[3] || f[4];

    // ---- pause / reprise : poing fermé maintenu
    if (fist && !s.left && !s.right) {
      if (!s.fistSince) { s.fistSince = t; s.fistDone = false; }
      if (!s.fistDone && t - s.fistSince >= o.fistMs) { s.paused = !s.paused; s.fistDone = true; out.push({ k: 'pause', paused: s.paused }); }
      s.mode = 'fist';
      return { events: out, status: { hand: true, paused: s.paused, mode: s.mode, cursor: s.cursor, fist: Math.min(1, (t - s.fistSince) / o.fistMs) } };
    }
    s.fistSince = 0;
    if (s.paused) { release(out); s.mode = 'paused'; return { events: out, status: { hand: true, paused: true, mode: s.mode, cursor: s.cursor } }; }

    // ---- position du curseur (jointures index/majeur/annulaire)
    const px = (lm[5].x + lm[9].x + lm[13].x) / 3;
    const py = (lm[5].y + lm[9].y + lm[13].y) / 3;
    const rx = clamp01(((o.mirror ? 1 - px : px) - o.zone.x0) / (o.zone.x1 - o.zone.x0));
    const ry = clamp01((py - o.zone.y0) / (o.zone.y1 - o.zone.y0));
    const cx = fx.filter(rx, t); const cy = fy.filter(ry, t);

    // ---- pincements (avec hystérésis)
    // Le pouce touche le doigt dont il est le plus proche (index et majeur sont voisins : les deux distances sont petites).
    const leftNow = s.left ? pinchI < o.pinchOut : !s.right && canPinchI && pinchI < o.pinchIn && pinchI <= pinchM;
    const rightNow = !leftNow && (s.right ? pinchM < o.pinchOut : canPinchM && pinchM < o.pinchIn && pinchM < pinchI);
    const vPose = f[1] && f[2] && !f[3] && !f[4] && !leftNow && !rightNow;
    const threePose = f[1] && f[2] && f[3] && !f[4] && !leftNow && !rightNow;

    // ---- défilement (« V »)
    if (vPose) {
      if (s.mode !== 'scroll') { s.scrollRef = py; s.scrollAcc = 0; }
      s.mode = 'scroll';
      const step = (s.scrollRef - py) * o.scrollGain; // main qui monte = défiler vers le haut
      if (step * s.scrollAcc < 0) s.scrollAcc = 0; // changement de sens : on oublie le reste de l'ancien sens
      s.scrollAcc += step;
      s.scrollRef = py;
      const n = Math.trunc(s.scrollAcc);
      if (n) { out.push({ k: 's', n: Math.max(-10, Math.min(10, n)) }); s.scrollAcc -= n; }
      s.swipe = null;
      return { events: out, status: { hand: true, paused: false, mode: s.mode, cursor: s.cursor } };
    }

    // ---- balayage (3 doigts) : page précédente / suivante
    if (threePose) {
      const mx = o.mirror ? 1 - px : px;
      if (s.mode !== 'swipe' || !s.swipe) s.swipe = { x: mx, t };
      s.mode = 'swipe';
      if (t - s.swipe.t > o.swipeMs) s.swipe = { x: mx, t };
      const dx = mx - s.swipe.x;
      if (t > s.swipeBlock && Math.abs(dx) >= o.swipeDist) {
        out.push({ k: 'p', keys: dx > 0 ? 'alt+right' : 'alt+left' }); // main vers la droite = page suivante
        s.swipeBlock = t + o.swipeCooldown; s.swipe = null;
      }
      return { events: out, status: { hand: true, paused: false, mode: s.mode, cursor: s.cursor } };
    }
    s.swipe = null;

    // ---- clics
    if (leftNow && !s.left) { s.left = true; s.freezeUntil = t + o.freezeMs; out.push({ k: 'd', b: 'l' }); }
    if (!leftNow && s.left) { s.left = false; out.push({ k: 'u', b: 'l' }); }
    if (rightNow && !s.right) { s.right = true; s.freezeUntil = t + o.freezeMs; out.push({ k: 'd', b: 'r' }); }
    if (!rightNow && s.right) { s.right = false; out.push({ k: 'u', b: 'r' }); }
    s.mode = s.left ? 'drag' : s.right ? 'right' : 'point';

    // ---- déplacement (figé un court instant après un pincement)
    if (t >= s.freezeUntil) {
      s.cursor = { x: cx, y: cy };
      if (!s.lastSent || Math.hypot(cx - s.lastSent.x, cy - s.lastSent.y) > 0.0015) {
        out.unshift({ k: 'm', x: +cx.toFixed(5), y: +cy.toFixed(5) }); // le déplacement avant le clic
        s.lastSent = s.cursor;
      }
    }
    return { events: out, status: { hand: true, paused: false, mode: s.mode, cursor: s.cursor, pinch: Math.max(0, Math.min(1, (o.pinchOut - pinchI) / (o.pinchOut - o.pinchIn * 0.5))) } };
  }

  return {
    update,
    get paused() { return s.paused; },
    setPaused(p) { s.paused = !!p; },
    /** Relâche tout (arrêt du contrôle). */
    reset() { const out = []; release(out); fx.reset(); fy.reset(); s.lastSent = null; s.mode = 'none'; return out; },
  };
}
