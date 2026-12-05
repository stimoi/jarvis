// Test des connecteurs d'applications (agent/connectors.js) : npm run test:connectors
// Lecture seule : aucune appli n'est lancée (on vérifie la détection et les refus).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-conn-'));
process.env.JARVIS_DATA_DIR = path.join(tmp, 'data');
// faux Steam : deux bibliothèques
const steam = path.join(tmp, 'Steam'); const lib2 = path.join(tmp, 'Jeux');
fs.mkdirSync(path.join(steam, 'steamapps'), { recursive: true }); fs.mkdirSync(path.join(lib2, 'steamapps'), { recursive: true });
fs.writeFileSync(path.join(steam, 'steam.exe'), '');
fs.writeFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders"\n{\n "0" { "path" "${steam.replace(/\\/g, '\\\\')}" }\n "1" { "path" "${lib2.replace(/\\/g, '\\\\')}" }\n}`);
fs.writeFileSync(path.join(steam, 'steamapps', 'appmanifest_252950.acf'), '"AppState"\n{\n "appid" "252950"\n "name" "Rocket League"\n}');
fs.writeFileSync(path.join(lib2, 'steamapps', 'appmanifest_730.acf'), '"AppState"\n{\n "appid" "730"\n "name" "Counter-Strike 2"\n}');
fs.writeFileSync(path.join(lib2, 'steamapps', 'appmanifest_228980.acf'), '"AppState"\n{\n "appid" "228980"\n "name" "Steamworks Common Redistributables"\n}');
process.env.JARVIS_STEAM_DIR = steam;
// faux Epic Games : un jeu, un moteur (ignoré), une installation en cours (ignorée)
const epic = path.join(tmp, 'Epic'); fs.mkdirSync(epic);
fs.writeFileSync(path.join(epic, 'a.item'), JSON.stringify({ DisplayName: 'Fortnite', AppName: 'Fortnite', CatalogNamespace: 'fn', CatalogItemId: 'abc', bIsApplication: true, bIsIncompleteInstall: false }));
fs.writeFileSync(path.join(epic, 'b.item'), JSON.stringify({ DisplayName: 'Unreal Engine', AppName: 'UE_5.8', bIsApplication: false }));
fs.writeFileSync(path.join(epic, 'c.item'), JSON.stringify({ DisplayName: 'Rocket Racing', AppName: 'RR', bIsApplication: true, bIsIncompleteInstall: true }));
process.env.JARVIS_EPIC_DIR = epic;
const c = await import('../agent/connectors.js');

let failures = 0;
const test = async (name, fn) => { try { await fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.message}`); } };
console.log('\nConnecteurs d’applications\n');

await test('jeux Steam : toutes les bibliothèques, sans les composants techniques', () => {
  assert.deepEqual(c.steamGames(steam).map((g) => g.name), ['Counter-Strike 2', 'Rocket League']);
});
await test('analyse : Steam détecté, Explorateur toujours présent, liste pour JARVIS', () => {
  const st = c.status(true);
  assert.ok(st.connectors.find((x) => x.id === 'steam').detected);
  assert.ok(st.connectors.find((x) => x.id === 'explorer').enabled);
  assert.equal(st.games, 3); // 2 Steam + 1 Epic
  assert.ok(!JSON.stringify(st).includes(steam), 'aucun chemin renvoyé à l’interface');
  assert.match(c.list({}), /steam \(Steam\) : .*play = lancer un jeu/);
  assert.match(c.list({ q: 'rocket' }), /Jeux Steam : Rocket League/);
});
await test('Epic Games : jeux installés seulement (ni moteur ni installation en cours), listés pour JARVIS', async () => {
  assert.deepEqual(c.epicGames().map((g) => g.name), ['Fortnite']);
  const st = c.status(true);
  assert.ok(st.connectors.find((x) => x.id === 'epic').detected);
  assert.match(await c.run({ app: 'epic', action: 'list_games' }), /Fortnite/);
  await assert.rejects(c.run({ app: 'epic', action: 'play', arg: 'Halo' }), /Jeu Epic introuvable/);
});
await test('désactiver un connecteur : refusé ensuite, réactivable', async () => {
  c.setEnabled('steam', false);
  await assert.rejects(c.run({ app: 'steam', action: 'list_games' }), /désactivé/);
  c.setEnabled('steam', true);
  assert.match(await c.run({ app: 'steam', action: 'list_games' }), /Counter-Strike 2, Rocket League/);
});
await test('refus : appli inconnue, action inconnue, adresse non http(s), chemin inexistant, jeu inconnu', async () => {
  await assert.rejects(c.run({ app: 'appli-imaginaire' }), /introuvable/);
  await assert.rejects(c.run({ app: 'steam', action: 'formater' }), /Action inconnue/);
  await assert.rejects(c.run({ app: 'edge', action: 'open_url', arg: 'javascript:alert(1)' }), /http\(s\)/);
  await assert.rejects(c.run({ app: 'explorer', action: 'open_folder', arg: 'Z:/nexiste/pas' }), /introuvable/);
  await assert.rejects(c.run({ app: 'steam', action: 'play', arg: 'Half-Life 9' }), /Jeu introuvable/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est OK\n');
process.exit(failures ? 1 : 0);
