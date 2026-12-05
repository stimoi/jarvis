// Test du moteur de gestes (web/js/gestures.js + gesture-actions.js) avec des mains synthétiques : npm run test:gestures
// Ne remplace pas un essai devant une vraie webcam (les vraies mains sont moins « propres »).
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createGestures, createDualGestures, fingersUp, poseOf } from '../web/js/gestures.js';
import { GESTURES, ACTIONS, DEFAULT_MAP, actionsFor, loadConfig, saveConfig } from '../web/js/gesture-actions.js';

/**
 * Main synthétique : centre des jointures (x, y), taille k (1 = main à distance normale),
 * doigts tendus [pouce, index, majeur, annulaire, auriculaire], pincement, pouce vers le haut / bas.
 */
function hand({ x = 0.5, y = 0.42, k = 1, up = [1, 1, 1, 1, 1], pinch = null, thumb = null }) {
  const p = (dx, dy) => ({ x: x + dx * k, y: y + dy * k, z: 0 });
  const lm = new Array(21);
  lm[0] = p(0, 0.1);
  const finger = (base, bx, ext) => {
    lm[base] = p(bx, 0);
    if (ext) { lm[base + 1] = p(bx, -0.04); lm[base + 2] = p(bx, -0.06); lm[base + 3] = p(bx, -0.08); }
    else { lm[base + 1] = p(bx, -0.03); lm[base + 2] = p(bx, -0.01); lm[base + 3] = p(bx, 0.01); }
  };
  finger(5, -0.03, up[1]); finger(9, -0.01, up[2]); finger(13, 0.01, up[3]); finger(17, 0.03, up[4]);
  lm[1] = p(-0.04, 0.07); lm[2] = p(-0.06, 0.04); lm[3] = p(-0.07, 0.01);
  lm[4] = up[0] ? p(-0.12, -0.02) : p(-0.02, 0.02);
  if (thumb === 'up') { lm[3] = p(-0.055, -0.04); lm[4] = p(-0.05, -0.12); }
  if (thumb === 'down') { lm[3] = p(-0.055, 0.12); lm[4] = p(-0.05, 0.2); }
  const tip = { index: 8, middle: 12, ring: 16, pinky: 20 }[pinch];
  if (tip) lm[4] = { x: lm[tip].x + 0.008 * k, y: lm[tip].y, z: 0 };
  return lm;
}

let failures = 0;
const test = (name, fn) => { try { fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.message}`); } };
const run = (g, frames) => frames.flatMap(([lm, t]) => g.update(lm, t).events);
const seq = (from, to, make, step = 33) => { const out = []; for (let t = from; t <= to; t += step) out.push([make(t), t]); return out; };
const kinds = (ev) => ev.filter((e) => e.k !== 'm' && e.k !== 'fired').map((e) => `${e.k}${e.b ? `:${e.b}` : ''}${e.keys ? `:${e.keys}` : ''}${e.a ? `:${e.a}` : ''}${e.n ? `:${Math.sign(e.n)}` : ''}${e.k === 'pause' ? `:${e.paused}` : ''}`);
const warm = (g) => run(g, seq(0, 200, () => hand({})));
console.log('\nGestes de la main\n');

test('reconnaissance des doigts et des poses', () => {
  assert.deepEqual(fingersUp(hand({})).slice(1), [true, true, true, true]);
  const P = (o) => poseOf(hand(o));
  assert.equal(P({}), 'palm');
  assert.equal(P({ up: [0, 0, 0, 0, 0] }), 'fist');
  assert.equal(P({ up: [1, 0, 0, 0, 0], thumb: 'up' }), 'thumb_up');
  assert.equal(P({ up: [1, 0, 0, 0, 0], thumb: 'down' }), 'thumb_down');
  assert.equal(P({ up: [0, 1, 0, 0, 0] }), 'point');
  assert.equal(P({ up: [0, 1, 1, 0, 0] }), 'v');
  assert.equal(P({ up: [0, 1, 1, 1, 0] }), 'three');
  assert.equal(P({ up: [0, 1, 0, 0, 1] }), 'rock');
  assert.equal(P({ up: [1, 0, 0, 0, 1] }), 'shaka');
  assert.equal(P({ up: [0, 0, 0, 0, 1] }), 'pinky');
});
test('main ouverte au centre : curseur au centre de l’écran, image miroir', () => {
  const g = createGestures();
  const m = run(g, seq(0, 300, () => hand({ x: 0.5 }))).filter((e) => e.k === 'm').at(-1);
  assert.ok(Math.abs(m.x - 0.5) < 0.03 && m.y > 0.3 && m.y < 0.7, JSON.stringify(m));
  const m2 = run(createGestures(), seq(0, 300, () => hand({ x: 0.3 }))).filter((e) => e.k === 'm').at(-1);
  assert.ok(m2.x > 0.75, 'main à gauche de l’image = droite de l’écran (miroir)');
  const m3 = run(createGestures({ mirror: false }), seq(0, 300, () => hand({ x: 0.3 }))).filter((e) => e.k === 'm').at(-1);
  assert.ok(m3.x < 0.25, 'sans miroir');
});
test('zone plus petite = curseur plus rapide (même main, plus près du bord)', () => {
  const a = run(createGestures({ zoneSize: 0.8 }), seq(0, 300, () => hand({ x: 0.35 }))).filter((e) => e.k === 'm').at(-1).x;
  const b = run(createGestures({ zoneSize: 0.4 }), seq(0, 300, () => hand({ x: 0.35 }))).filter((e) => e.k === 'm').at(-1).x;
  assert.ok(b > a, `${b} > ${a}`);
});
test('pincer pouce + index = clic gauche (appui puis relâché), curseur figé pendant le pincement', () => {
  const g = createGestures(); warm(g);
  const ev = run(g, [...seq(233, 330, () => hand({ pinch: 'index' })), ...seq(363, 500, () => hand({}))]);
  assert.deepEqual(kinds(ev), ['d:l', 'u:l']);
  const iD = ev.findIndex((e) => e.k === 'd'); const iU = ev.findIndex((e) => e.k === 'u');
  assert.ok(!ev.slice(iD, iU).some((e) => e.k === 'm'));
});
test('glisser-déposer : pincé + déplacement = appui, mouvements, relâché', () => {
  const g = createGestures(); warm(g);
  const ev = run(g, [...seq(233, 900, (t) => hand({ x: 0.5 - (t - 233) / 4000, pinch: 'index' })), ...seq(933, 1000, () => hand({ x: 0.33 }))]);
  assert.deepEqual(kinds(ev), ['d:l', 'u:l']);
  const iD = ev.findIndex((e) => e.k === 'd'); const iU = ev.findIndex((e) => e.k === 'u');
  assert.ok(ev.slice(iD, iU).filter((e) => e.k === 'm').length > 5);
});
test('pincements majeur / annulaire / auriculaire : clic droit, double-clic, (rien par défaut)', () => {
  const press = (finger, map) => { const g = createGestures({ map }); warm(g); return kinds(run(g, [...seq(233, 330, () => hand({ pinch: finger })), ...seq(363, 450, () => hand({}))])); };
  assert.deepEqual(press('middle'), ['d:r', 'u:r']);
  assert.deepEqual(press('ring'), ['d:l', 'u:l', 'd:l', 'u:l']);
  assert.deepEqual(press('pinky'), []);
  assert.deepEqual(press('pinky', { pinch_pinky: 'middle' }), ['d:m', 'u:m']);
});
test('poing fermé : jamais de clic (même pouce sur l’index) ; 1 s = pause, puis reprise', () => {
  const g = createGestures(); warm(g);
  const fistTouching = () => { const h = hand({ up: [0, 0, 0, 0, 0] }); h[4] = { x: h[8].x + 0.005, y: h[8].y, z: 0 }; return h; };
  let ev = run(g, seq(233, 1400, fistTouching));
  assert.deepEqual(kinds(ev), ['pause:true']);
  ev = run(g, [...seq(1433, 1700, () => hand({})), ...seq(1733, 1800, () => hand({ pinch: 'index' })), ...seq(1833, 1900, () => hand({ up: [0, 1, 0, 0, 1] }))]);
  assert.deepEqual(ev, [], 'en pause : rien n’est envoyé');
  ev = run(g, [...seq(1933, 3100, () => hand({ up: [0, 0, 0, 0, 0] })), ...seq(3133, 3400, () => hand({ x: 0.4 }))]);
  assert.deepEqual(kinds(ev), ['pause:false']);
  assert.ok(ev.some((e) => e.k === 'm'));
});
test('pouce levé tenu = volume + répété ; pouce baissé = volume −', () => {
  const g = createGestures(); warm(g);
  const ev = kinds(run(g, seq(233, 1700, () => hand({ up: [1, 0, 0, 0, 0], thumb: 'up' }))));
  assert.ok(ev.length >= 3 && ev.every((e) => e === 'p:volumeup'), ev.join());
  const g2 = createGestures(); warm(g2);
  assert.equal(kinds(run(g2, seq(233, 900, () => hand({ up: [1, 0, 0, 0, 0], thumb: 'down' }))))[0], 'p:volumedown');
});
test('poses tenues : cornes = lecture/pause (une seule fois), shaka = écoute JARVIS, index seul = rien', () => {
  const hold = (up, ms = 1500) => { const g = createGestures(); warm(g); return kinds(run(g, seq(233, 233 + ms, () => hand({ up })))); };
  assert.deepEqual(hold([0, 1, 0, 0, 1]), ['p:playpause']);
  assert.deepEqual(hold([1, 0, 0, 0, 1]), ['jarvis:listen']);
  assert.deepEqual(hold([0, 1, 0, 0, 0]), []);
  assert.deepEqual(hold([0, 1, 0, 0, 1], 400), [], 'trop court : rien');
});
test('« V » + mouvement : défiler (configurable en volume ou zoom)', () => {
  const g = createGestures();
  let ev = run(g, seq(0, 500, (t) => hand({ up: [0, 1, 1, 0, 0], y: 0.5 - t / 2500 })));
  assert.ok(ev.length && ev.every((e) => e.k === 's' && e.n > 0), JSON.stringify(ev));
  ev = run(g, seq(533, 1000, (t) => hand({ up: [0, 1, 1, 0, 0], y: 0.31 + (t - 533) / 2500 })));
  assert.ok(ev.length && ev.every((e) => e.k === 's' && e.n < 0));
  const v = createGestures({ map: { v_move: 'volume' } });
  const ev2 = kinds(run(v, seq(0, 600, (t) => hand({ up: [0, 1, 1, 0, 0], y: 0.55 - t / 2000 }))));
  assert.ok(ev2.length && ev2.every((e) => e === 'p:volumeup'), ev2.join());
});
test('3 doigts : balayages gauche / droite / haut / bas, une seule fois par geste', () => {
  const sw = (fx, fy) => { const g = createGestures(); return kinds(run(g, seq(0, 300, (t) => hand({ up: [0, 1, 1, 1, 0], x: fx(t), y: fy(t) })))); };
  assert.deepEqual(sw((t) => 0.6 - t / 1200, () => 0.42), ['p:alt+right']); // l'image va à gauche = la main va à droite
  assert.deepEqual(sw((t) => 0.4 + t / 1200, () => 0.42), ['p:alt+left']);
  assert.deepEqual(sw(() => 0.5, (t) => 0.55 - t / 1200), ['p:win+tab']);
  assert.deepEqual(sw(() => 0.5, (t) => 0.35 + t / 1200), []); // bas : rien par défaut
});
test('pousser / tirer la main ouverte (si associés à une action)', () => {
  const g = createGestures({ map: { push: 'enter', pull: 'escape' } }); warm(g);
  assert.deepEqual(kinds(run(g, seq(233, 500, (t) => hand({ k: 1 + (t - 233) / 600 })))), ['p:enter']);
  const g2 = createGestures({ map: { push: 'enter', pull: 'escape' } }); warm(g2);
  assert.deepEqual(kinds(run(g2, seq(233, 500, (t) => hand({ k: 1 - (t - 233) / 900 })))), ['p:escape']);
  const g3 = createGestures(); warm(g3);
  assert.deepEqual(kinds(run(g3, seq(233, 500, (t) => hand({ k: 1 + (t - 233) / 600 })))), [], 'désactivé par défaut');
});
test('actions configurables : pincement -> raccourci (une fois, pas de bouton coincé), commandes JARVIS, arrêt', () => {
  const g = createGestures({ map: { pinch_index: 'copy', pinch_middle: 'jarvis_mute', fist: 'hands_stop' } }); warm(g);
  assert.deepEqual(kinds(run(g, [...seq(233, 400, () => hand({ pinch: 'index' })), ...seq(433, 500, () => hand({}))])), ['p:ctrl+c']);
  assert.deepEqual(kinds(run(g, [...seq(533, 650, () => hand({ pinch: 'middle' })), ...seq(683, 750, () => hand({}))])), ['jarvis:mute']);
  assert.deepEqual(kinds(run(g, seq(783, 1900, () => hand({ up: [0, 0, 0, 0, 0] })))), ['stop']);
});
test('pause associée à un pincement : on peut aussi reprendre avec ce pincement', () => {
  const g = createGestures({ map: { pinch_pinky: 'pause' } }); warm(g);
  const tap = (t0) => run(g, [...seq(t0, t0 + 100, () => hand({ pinch: 'pinky' })), ...seq(t0 + 133, t0 + 230, () => hand({}))]);
  assert.deepEqual(kinds(tap(233)), ['pause:true']);
  assert.deepEqual(kinds(tap(500)), ['pause:false']);
});
test('main perdue pendant un glisser : bouton relâché ; reset() aussi', () => {
  const g = createGestures(); warm(g);
  assert.deepEqual(kinds(run(g, [...seq(233, 400, () => hand({ pinch: 'index' })), ...seq(433, 900, () => null)])), ['d:l', 'u:l']);
  const g2 = createGestures(); warm(g2); run(g2, seq(233, 300, () => hand({ pinch: 'index' })));
  assert.deepEqual(g2.reset(), [{ k: 'u', b: 'l' }]);
});
test('catalogue : chaque geste a une action par défaut valide ; mouvements continus réservés au « V »', () => {
  for (const g of GESTURES) assert.ok(actionsFor(g).some((a) => a.id === DEFAULT_MAP[g.id]), g.id);
  assert.ok(actionsFor('v_move').every((a) => a.continuous || a.id === 'none'));
  assert.ok(!actionsFor('three_left').some((a) => a.continuous || a.id === 'pause'));
  assert.ok(GESTURES.length >= 18 && ACTIONS.length >= 50);
});
test('configuration enregistrée : valeurs invalides ignorées, bornes respectées', () => {
  const mem = new Map(); const st = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  saveConfig({ map: { pinch_index: 'copy', v_move: 'click', fist: 'inexistant', bidon: 'copy' }, opts: { zoneSize: 5, pinch: 0.01, mirror: false } }, st);
  const c = loadConfig(st);
  assert.equal(c.map.pinch_index, 'copy');
  assert.equal(c.map.v_move, 'scroll', 'action non permise pour ce geste');
  assert.equal(c.map.fist, 'pause');
  assert.ok(!('bidon' in c.map));
  assert.equal(c.opts.zoneSize, 0.9); assert.equal(c.opts.pinch, 0.2); assert.equal(c.opts.mirror, false);
});
test('liste blanche des raccourcis de l’appli de bureau = raccourcis du catalogue', () => {
  const main = fs.readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
  const allowed = JSON.parse(/HAND_KEYS = new Set\((\[[^\]]*\])\)/.exec(main)[1].replace(/'/g, '"'));
  const needed = new Set([...ACTIONS.filter((a) => a.keys).map((a) => a.keys), 'volumeup', 'volumedown', 'ctrl+=', 'ctrl+-']);
  assert.deepEqual([...needed].filter((k) => !allowed.includes(k)), [], 'raccourcis manquants dans main.cjs');
  assert.deepEqual(allowed.filter((k) => !needed.has(k)), [], 'raccourcis en trop dans main.cjs');
});

const R = (o = {}) => ({ lm: hand({ x: 0.35, ...o }), label: 'Left' });
const L = (o = {}) => ({ lm: hand({ x: 0.68, ...o }), label: 'Right' });
const run2 = (g, frames) => frames.flatMap(([hs, t]) => g.update(hs, t).events);
test('deux mains : la gauche clique sans bouger le curseur ; pincer des 2 mains + écarter = zoom ; 2 poings = arrêt', () => {
  let g = createDualGestures(); run2(g, seq(0, 200, () => [R(), L()]));
  assert.deepEqual(kinds(run2(g, [...seq(233, 330, () => [R(), L({ pinch: 'index' })]), ...seq(363, 450, () => [R(), L()])])), ['d:l', 'u:l']);
  g = createDualGestures(); run2(g, seq(0, 200, () => [R(), L()]));
  const z = kinds(run2(g, seq(233, 700, (t) => { const d = (t - 233) / 3000; return [R({ x: 0.35 - d, pinch: 'index' }), L({ x: 0.68 + d, pinch: 'index' })]; })));
  assert.ok(z.includes('p:ctrl+=') && !z.includes('p:ctrl+-'), z.join());
  g = createDualGestures(); run2(g, seq(0, 200, () => [R(), L()]));
  assert.deepEqual(kinds(run2(g, seq(233, 1400, () => [R({ up: [0, 0, 0, 0, 0] }), L({ up: [0, 0, 0, 0, 0] })]))), ['stop']);
});

console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est OK\n');
process.exit(failures ? 1 : 0);
