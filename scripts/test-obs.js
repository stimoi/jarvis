// Test du connecteur OBS (agent/obs.js) contre un FAUX serveur obs-websocket 5 : npm run test:obs
// (protocole tel que documenté par OBS ; un essai avec le vrai OBS reste nécessaire)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-obs-'));
const cfgFile = path.join(tmp, 'config.json');
process.env.JARVIS_OBS_CONFIG = cfgFile;
const PORT = 8899 + Math.floor(Math.random() * 50) + 100;
fs.writeFileSync(cfgFile, JSON.stringify({ server_enabled: false, server_port: PORT, auth_required: true, server_password: 'motdepasse-obs' }));

// ---------------- faux OBS
const state = { scene: 'Principale', scenes: ['Principale', 'Pause'], items: { Principale: [{ sourceName: 'Webcam', sceneItemId: 1, sceneItemEnabled: true }], Pause: [] }, inputs: {}, rec: false, stream: false, log: [] };
const wss = new WebSocketServer({ port: PORT, host: '127.0.0.1' });
wss.on('connection', (ws, req) => {
  assert.equal(req.headers['sec-websocket-protocol'], 'obswebsocket.json');
  const salt = crypto.randomBytes(8).toString('base64'); const challenge = crypto.randomBytes(8).toString('base64');
  ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1, authentication: { salt, challenge } } }));
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.op === 1) {
      const secret = crypto.createHash('sha256').update('motdepasse-obs' + salt).digest('base64'); // mot de passe réel d'OBS
      const ok = m.d.authentication === crypto.createHash('sha256').update(secret + challenge).digest('base64');
      return ok ? ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } })) : ws.close(4009);
    }
    if (m.op !== 6) return;
    const { requestType: t, requestId, requestData: d = {} } = m.d;
    state.log.push(t);
    const ok = (responseData = {}) => ws.send(JSON.stringify({ op: 7, d: { requestType: t, requestId, requestStatus: { result: true, code: 100 }, responseData } }));
    const fail = (comment) => ws.send(JSON.stringify({ op: 7, d: { requestType: t, requestId, requestStatus: { result: false, code: 600, comment } } }));
    switch (t) {
      case 'GetVersion': return ok({ obsVersion: '31.0.0' });
      case 'GetSceneList': return ok({ currentProgramSceneName: state.scene, scenes: [...state.scenes].reverse().map((sceneName) => ({ sceneName })) });
      case 'GetCurrentProgramScene': return ok({ currentProgramSceneName: state.scene });
      case 'SetCurrentProgramScene': state.scene = d.sceneName; return ok();
      case 'CreateScene': if (state.scenes.includes(d.sceneName)) return fail('existe déjà'); state.scenes.push(d.sceneName); state.items[d.sceneName] = []; return ok();
      case 'RemoveScene': state.scenes = state.scenes.filter((s) => s !== d.sceneName); return ok();
      case 'GetSceneItemList': return ok({ sceneItems: state.items[d.sceneName] || [] });
      case 'CreateInput': { const id = Date.now() % 1000; state.inputs[d.inputName] = { kind: d.inputKind, settings: d.inputSettings }; state.items[d.sceneName].push({ sourceName: d.inputName, sceneItemId: id, sceneItemEnabled: true }); return ok({ sceneItemId: id }); }
      case 'SetSceneItemEnabled': state.items[d.sceneName].find((i) => i.sceneItemId === d.sceneItemId).sceneItemEnabled = d.sceneItemEnabled; return ok();
      case 'SetSceneItemTransform': state.lastTransform = d.sceneItemTransform; return ok();
      case 'SetInputSettings': Object.assign(state.inputs[d.inputName].settings, d.inputSettings); return ok();
      case 'GetRecordStatus': return ok({ outputActive: state.rec, outputPaused: false, outputTimecode: '00:01:02.000' });
      case 'GetStreamStatus': return ok({ outputActive: state.stream });
      case 'StartRecord': state.rec = true; return ok();
      case 'StopRecord': state.rec = false; return ok({ outputPath: 'C:\\Videos\\2026-12-05.mkv' });
      case 'SetInputMute': state.muted = d.inputMuted; return ok();
      default: return fail(`non simulé : ${t}`);
    }
  });
});

const obs = await import('../agent/obs.js');
let failures = 0;
const test = async (name, fn) => { try { await fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.message}`); } };
console.log('\nConnecteur OBS\n');

await test('config locale lue (mot de passe jamais renvoyé à l’interface)', async () => {
  const c = obs.localConfig();
  assert.equal(c.port, PORT); assert.equal(c.enabled, false);
  const st = await obs.obsStatus();
  assert.equal(st.enabled, false); assert.ok(!JSON.stringify(st).includes('motdepasse'));
});
await test('activation : serveur WebSocket activé dans la config d’OBS, mot de passe conservé', async () => {
  obs.enableServer();
  const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.equal(j.server_enabled, true); assert.equal(j.server_password, 'motdepasse-obs');
  assert.equal((await obs.obsStatus()).connected, true);
});
await test('authentification obs-websocket (mauvais mot de passe refusé)', async () => {
  const good = fs.readFileSync(cfgFile, 'utf8');
  fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(good), server_password: 'faux' }));
  await assert.rejects(obs.obsDo({ action: 'status' }), /Mot de passe OBS refusé/);
  fs.writeFileSync(cfgFile, good);
  assert.match(await obs.obsDo({ action: 'status' }), /scène active « Principale »/);
});
await test('scènes : lister, créer, changer (nom approximatif accepté)', async () => {
  assert.match(await obs.obsDo({ action: 'scene_create', scene: 'Jeu' }), /créée/);
  assert.match(await obs.obsDo({ action: 'scene_switch', scene: 'jeu' }), /« Jeu » affichée/);
  assert.equal(state.scene, 'Jeu');
  assert.match(await obs.obsDo({ action: 'scene_list' }), /Jeu \(active\)/);
});
await test('sources : texte, navigateur, couleur ajoutés dans la scène active ; masquer, déplacer, modifier', async () => {
  await obs.obsDo({ action: 'source_add', kind: 'texte', name: 'Titre', text: 'En direct !' });
  await obs.obsDo({ action: 'source_add', kind: 'navigateur', name: 'Chat', url: 'https://example.org/chat', width: 400, height: 600 });
  await obs.obsDo({ action: 'source_add', kind: 'couleur', name: 'Fond', color: '#ff0000' });
  assert.deepEqual(state.items.Jeu.map((i) => i.sourceName), ['Titre', 'Chat', 'Fond']);
  assert.equal(state.inputs.Titre.kind, 'text_gdiplus_v3');
  assert.equal(state.inputs.Chat.settings.width, 400);
  assert.equal(state.inputs.Fond.settings.color, 0xff0000ff);
  await obs.obsDo({ action: 'source_hide', name: 'chat' });
  assert.equal(state.items.Jeu.find((i) => i.sourceName === 'Chat').sceneItemEnabled, false);
  await obs.obsDo({ action: 'source_move', name: 'Titre', x: 100, y: 50, scale: 0.5 });
  assert.deepEqual(state.lastTransform, { positionX: 100, positionY: 50, scaleX: 0.5, scaleY: 0.5 });
  await obs.obsDo({ action: 'source_settings', name: 'Titre', settings: '{"text":"Pause"}' });
  assert.equal(state.inputs.Titre.settings.text, 'Pause');
  assert.match(await obs.obsDo({ action: 'source_list' }), /Chat \(masquée\)/);
});
await test('refus : type inconnu, image absente, adresse non http, action inconnue, scène inconnue', async () => {
  await assert.rejects(obs.obsDo({ action: 'source_add', kind: 'hologramme' }), /Type de source inconnu/);
  await assert.rejects(obs.obsDo({ action: 'source_add', kind: 'image', file: 'Z:/rien.png' }), /introuvable/);
  await assert.rejects(obs.obsDo({ action: 'source_add', kind: 'navigateur', url: 'javascript:1' }), /http/);
  await assert.rejects(obs.obsDo({ action: 'formater' }), /inconnue/);
  await assert.rejects(obs.obsDo({ action: 'scene_switch', scene: 'Atlantide' }), /Scène introuvable/);
});
await test('enregistrement : démarrer / état / arrêter ; erreur OBS remontée clairement', async () => {
  await obs.obsDo({ action: 'record_start' });
  assert.match(await obs.obsDo({ action: 'status' }), /enregistrement en cours/);
  assert.match(await obs.obsDo({ action: 'record_stop' }), /2026-12-05\.mkv/);
  await assert.rejects(obs.obsDo({ action: 'virtualcam_start' }), /OBS : non simulé/);
});
await test('OBS fermé : message clair', async () => {
  await new Promise((r) => wss.close(r));
  await assert.rejects(obs.obsDo({ action: 'status' }), /OBS ne répond pas/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est OK\n');
process.exit(failures ? 1 : 0);
