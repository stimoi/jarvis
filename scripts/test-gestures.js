// Test du moteur de gestes (web/js/gestures.js) avec des mains synthétiques : npm run test:gestures
// Ne remplace pas un essai devant une vraie webcam (les vraies mains sont moins « propres »).
import assert from 'node:assert/strict';
import { createGestures, fingersUp } from '../web/js/gestures.js';

/** Main synthétique : centre des jointures (x, y), doigts tendus [pouce, index, majeur, annulaire, auriculaire], pincements. */
function hand({ x = 0.5, y = 0.42, up = [1, 1, 1, 1, 1], pinch = null }) {
  const p = (px, py) => ({ x: px, y: py, z: 0 });
  const lm = new Array(21);
  lm[0] = p(x, y + 0.1);
  const finger = (base, bx, ext) => {
    lm[base] = p(bx, y);
    if (ext) { lm[base + 1] = p(bx, y - 0.04); lm[base + 2] = p(bx, y - 0.06); lm[base + 3] = p(bx, y - 0.08); }
    else { lm[base + 1] = p(bx, y - 0.03); lm[base + 2] = p(bx, y - 0.01); lm[base + 3] = p(bx, y + 0.01); }
  };
  finger(5, x - 0.03, up[1]); finger(9, x - 0.01, up[2]); finger(13, x + 0.01, up[3]); finger(17, x + 0.03, up[4]);
  lm[1] = p(x - 0.04, y + 0.07); lm[2] = p(x - 0.06, y + 0.04); lm[3] = p(x - 0.07, y + 0.01);
  lm[4] = up[0] ? p(x - 0.1, y - 0.01) : p(x - 0.02, y + 0.02);
  if (pinch === 'index') lm[4] = p(lm[8].x + 0.008, lm[8].y);
  if (pinch === 'middle') lm[4] = p(lm[12].x + 0.008, lm[12].y);
  return lm;
}

let failures = 0;
const test = (name, fn) => { try { fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.message}`); } };
const run = (g, frames) => frames.flatMap(([lm, t]) => g.update(lm, t).events);
const seq = (from, to, make, step = 33) => { const out = []; for (let t = from; t <= to; t += step) out.push([make(t), t]); return out; };
const kinds = (ev) => ev.filter((e) => e.k !== 'm').map((e) => `${e.k}${e.b ? `:${e.b}` : ''}${e.keys ? `:${e.keys}` : ''}${e.n ? `:${Math.sign(e.n)}` : ''}${e.k === 'pause' ? `:${e.paused}` : ''}`);
console.log('\nGestes de la main\n');

test('reconnaissance des doigts tendus / repliés', () => {
  assert.deepEqual(fingersUp(hand({ up: [1, 1, 1, 1, 1] })).slice(1), [true, true, true, true]);
  assert.deepEqual(fingersUp(hand({ up: [0, 1, 1, 0, 0] })).slice(1), [true, true, false, false]);
  assert.deepEqual(fingersUp(hand({ up: [0, 0, 0, 0, 0] })).slice(1), [false, false, false, false]);
});
test('main ouverte au centre : curseur au centre de l’écran, image miroir', () => {
  const g = createGestures();
  const ev = run(g, seq(0, 300, () => hand({ x: 0.5 })));
  const m = ev.filter((e) => e.k === 'm').at(-1);
  assert.ok(Math.abs(m.x - 0.5) < 0.02 && m.y > 0.3 && m.y < 0.7, JSON.stringify(m));
  const g2 = createGestures();
  const m2 = run(g2, seq(0, 300, () => hand({ x: 0.3 }))).filter((e) => e.k === 'm').at(-1);
  assert.ok(m2.x > 0.75, 'main à gauche de l’image = droite de l’écran (miroir)');
});
test('pincer pouce + index = clic gauche (appui puis relâché), curseur figé pendant le pincement', () => {
  const g = createGestures();
  run(g, seq(0, 200, () => hand({})));
  const ev = run(g, [...seq(233, 330, () => hand({ pinch: 'index' })), ...seq(363, 500, () => hand({}))]);
  assert.deepEqual(kinds(ev), ['d:l', 'u:l']);
  const iD = ev.findIndex((e) => e.k === 'd'); const iU = ev.findIndex((e) => e.k === 'u');
  assert.ok(!ev.slice(iD, iU).some((e) => e.k === 'm'), 'pas de déplacement pendant le clic rapide');
});
test('glisser-déposer : pincé + déplacement = appui, mouvements, relâché', () => {
  const g = createGestures();
  run(g, seq(0, 200, () => hand({})));
  const ev = run(g, [...seq(233, 900, (t) => hand({ x: 0.5 - (t - 233) / 4000, pinch: 'index' })), ...seq(933, 1000, () => hand({ x: 0.33 }))]);
  assert.equal(ev[0].k === 'd' || ev.find((e) => e.k !== 'm').k, true);
  assert.deepEqual(kinds(ev), ['d:l', 'u:l']);
  const iD = ev.findIndex((e) => e.k === 'd'); const iU = ev.findIndex((e) => e.k === 'u');
  assert.ok(ev.slice(iD, iU).filter((e) => e.k === 'm').length > 5, 'le curseur suit pendant le glisser');
});
test('pincer pouce + majeur = clic droit', () => {
  const g = createGestures();
  run(g, seq(0, 200, () => hand({})));
  assert.deepEqual(kinds(run(g, [...seq(233, 330, () => hand({ pinch: 'middle' })), ...seq(363, 450, () => hand({}))])), ['d:r', 'u:r']);
});
test('poing fermé : jamais de clic, même si le pouce touche l’index ; 1 s = pause, puis reprise', () => {
  const g = createGestures();
  run(g, seq(0, 200, () => hand({})));
  const fistTouching = () => { const h = hand({ up: [0, 0, 0, 0, 0] }); h[4] = { x: h[8].x + 0.005, y: h[8].y, z: 0 }; return h; };
  let ev = run(g, seq(233, 1400, fistTouching));
  assert.deepEqual(kinds(ev), ['pause:true']);
  ev = run(g, [...seq(1433, 1700, () => hand({})), ...seq(1733, 1800, () => hand({ pinch: 'index' }))]);
  assert.deepEqual(ev, [], 'en pause : rien n’est envoyé');
  ev = run(g, [...seq(1833, 3000, () => hand({ up: [0, 0, 0, 0, 0] })), ...seq(3033, 3300, () => hand({ x: 0.4 }))]);
  assert.deepEqual(kinds(ev), ['pause:false']);
  assert.ok(ev.some((e) => e.k === 'm'), 'le curseur bouge de nouveau');
});
test('« V » (index + majeur) : main qui monte = défiler vers le haut, qui descend = vers le bas', () => {
  const g = createGestures();
  let ev = run(g, seq(0, 500, (t) => hand({ up: [0, 1, 1, 0, 0], y: 0.5 - t / 2500 })));
  assert.ok(ev.length && ev.every((e) => e.k === 's' && e.n > 0), JSON.stringify(ev));
  ev = run(g, seq(533, 1000, (t) => hand({ up: [0, 1, 1, 0, 0], y: 0.31 + (t - 533) / 2500 })));
  assert.ok(ev.length && ev.every((e) => e.k === 's' && e.n < 0));
});
test('3 doigts + balayage : page suivante / précédente, une seule fois par geste', () => {
  const g = createGestures();
  let ev = run(g, seq(0, 300, (t) => hand({ up: [0, 1, 1, 1, 0], x: 0.6 - t / 1200 }))); // l'image va vers la gauche = la main va vers la droite
  assert.deepEqual(kinds(ev), ['p:alt+right']);
  ev = run(g, seq(1300, 1600, (t) => hand({ up: [0, 1, 1, 1, 0], x: 0.4 + (t - 1300) / 1200 })));
  assert.deepEqual(kinds(ev), ['p:alt+left']);
});
test('main perdue pendant un glisser : le bouton est relâché (pas de clic coincé)', () => {
  const g = createGestures();
  run(g, seq(0, 200, () => hand({})));
  const ev = run(g, [...seq(233, 400, () => hand({ pinch: 'index' })), ...seq(433, 900, () => null)]);
  assert.deepEqual(kinds(ev), ['d:l', 'u:l']);
});
test('reset() relâche un bouton tenu', () => {
  const g = createGestures();
  run(g, [...seq(0, 200, () => hand({})), ...seq(233, 300, () => hand({ pinch: 'index' }))]);
  assert.deepEqual(g.reset(), [{ k: 'u', b: 'l' }]);
});

console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est OK\n');
process.exit(failures ? 1 : 0);
