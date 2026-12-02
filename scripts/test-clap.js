// Test du détecteur de double clap (web/js/wake.js) avec des sons synthétiques : npm run test:clap
// Ne remplace pas un essai avec un vrai micro (le traitement audio du navigateur modifie le signal).
import assert from 'node:assert/strict';
import { ClapDetector } from '../web/js/wake.js';

const RATE = 16000, FRAME = 320;
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;

/** Construit un signal (Float32Array) de `ms` millisecondes à partir d'événements. */
function signal(ms, events, noise = 0.004) {
  const n = Math.round((ms / 1000) * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rnd() * noise;
  for (const e of events) {
    const s0 = Math.round((e.at / 1000) * RATE);
    if (e.type === 'clap') {
      const len = Math.round(0.09 * RATE);
      for (let i = 0; i < len && s0 + i < n; i++) out[s0 + i] += rnd() * (e.amp ?? 0.6) * Math.exp(-i / (0.012 * RATE));
    } else if (e.type === 'voice') { // syllabes : son harmonique soutenu
      const len = Math.round((e.dur / 1000) * RATE);
      for (let i = 0; i < len && s0 + i < n; i++) {
        const t = i / RATE; const env = Math.min(1, i / (e.attack ?? 160), (len - i) / 300);
        out[s0 + i] += env * (e.amp ?? 0.25) * (Math.sin(2 * Math.PI * 140 * t) + 0.6 * Math.sin(2 * Math.PI * 280 * t) + 0.3 * Math.sin(2 * Math.PI * 560 * t)) / 1.9;
      }
    } else if (e.type === 'knock') { // coup sourd unique et long (porte, bureau)
      const len = Math.round(0.25 * RATE);
      for (let i = 0; i < len && s0 + i < n; i++) out[s0 + i] += (rnd() * 0.3 + Math.sin(i / 20)) * 0.5 * Math.exp(-i / (0.08 * RATE));
    }
  }
  return out;
}
function count(sig) {
  let n = 0;
  const d = new ClapDetector(() => n++);
  let t = 0;
  for (let i = 0; i + FRAME <= sig.length; i += FRAME) {
    let s = 0; for (let j = 0; j < FRAME; j++) s += sig[i + j] ** 2;
    t += 20; d.feed(Math.sqrt(s / FRAME), t);
  }
  return n;
}

let failures = 0;
const test = (name, fn) => { try { fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.message}`); } };
console.log('\nDouble clap\n');

test('deux claps à 300 ms d’intervalle : détecté une fois', () => assert.equal(count(signal(2000, [{ type: 'clap', at: 500 }, { type: 'clap', at: 800 }])), 1));
test('deux claps rapides (180 ms) et lents (650 ms) : détectés', () => {
  assert.equal(count(signal(2000, [{ type: 'clap', at: 500 }, { type: 'clap', at: 680 }])), 1);
  assert.equal(count(signal(2000, [{ type: 'clap', at: 500 }, { type: 'clap', at: 1150 }])), 1);
});
test('claps plus faibles (micro loin) : détectés', () => assert.equal(count(signal(2000, [{ type: 'clap', at: 500, amp: 0.25 }, { type: 'clap', at: 850, amp: 0.25 }])), 1));
test('un seul clap : rien', () => assert.equal(count(signal(2000, [{ type: 'clap', at: 500 }])), 0));
test('deux claps à 1,5 s d’intervalle : rien', () => assert.equal(count(signal(3000, [{ type: 'clap', at: 300 }, { type: 'clap', at: 1800 }])), 0));
test('parole continue (y compris attaques franches « ta-ta ») : rien', () => {
  const ev = []; for (let t = 100; t < 4000; t += 300) ev.push({ type: 'voice', at: t, dur: 220 });
  assert.equal(count(signal(4500, ev)), 0);
  const hard = []; for (let t = 100; t < 4000; t += 260) hard.push({ type: 'voice', at: t, dur: 180, attack: 1, amp: 0.4 });
  assert.equal(count(signal(4500, hard)), 0);
});
test('coups sourds longs (porte, bureau) : rien', () => assert.equal(count(signal(2000, [{ type: 'knock', at: 400 }, { type: 'knock', at: 750 }])), 0));
test('double clap pendant que quelqu’un parle doucement : détecté', () => {
  assert.equal(count(signal(3000, [{ type: 'voice', at: 0, dur: 3000, amp: 0.03 }, { type: 'clap', at: 1000 }, { type: 'clap', at: 1350 }])), 1);
});
test('quatre claps d’affilée : deux doubles claps au plus', () => {
  const n = count(signal(3000, [{ type: 'clap', at: 400 }, { type: 'clap', at: 700 }, { type: 'clap', at: 1000 }, { type: 'clap', at: 1300 }]));
  assert.ok(n >= 1 && n <= 2, `n=${n}`);
});

console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est OK\n');
process.exit(failures ? 1 : 0);
