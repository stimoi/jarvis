// Connecteur OBS Studio : pilotage complet par le serveur WebSocket intégré à OBS (v28+, protocole obs-websocket 5).
// Scènes (lister, changer, créer, supprimer), sources (ajouter image / texte / navigateur / fenêtre / écran / webcam /
// média / couleur, afficher / masquer, déplacer / redimensionner, modifier les réglages, supprimer), audio (muet, volume),
// enregistrement, diffusion, caméra virtuelle, relecture instantanée.
// Le mot de passe est lu dans la configuration locale d'OBS : il ne quitte jamais le PC.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import WebSocket from 'ws';

const CONFIG = () => process.env.JARVIS_OBS_CONFIG || path.join(process.env.APPDATA || '', 'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');

export function localConfig() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG(), 'utf8'));
    return { found: true, enabled: !!j.server_enabled, port: Number(j.server_port) || 4455, password: j.auth_required ? String(j.server_password || '') : '', authRequired: !!j.auth_required };
  } catch { return { found: false, enabled: false, port: 4455, password: '', authRequired: false }; }
}

/** Active le serveur WebSocket d'OBS (clic de l'utilisateur dans l'appli). Crée un mot de passe s'il n'y en a pas. */
export function enableServer() {
  const file = CONFIG();
  let j = {};
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  j.server_enabled = true;
  j.server_port = Number(j.server_port) || 4455;
  if (!j.server_password) { j.server_password = crypto.randomBytes(12).toString('base64url'); j.auth_required = true; }
  if (j.first_load === undefined) j.first_load = false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(j, null, 4));
  return localConfig();
}

/** Ouvre une session, exécute `fn(request)`, puis ferme. */
async function session(fn) {
  const cfg = localConfig();
  const url = `ws://127.0.0.1:${cfg.port}`;
  const ws = new WebSocket(url, 'obswebsocket.json', { handshakeTimeout: 4000 });
  const pending = new Map();
  let identified;
  const ready = new Promise((resolve, reject) => { identified = { resolve, reject }; });
  ready.catch(() => {}); // l'erreur est remontée plus bas (ou par l'échec de connexion)
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.op === 0) { // Hello
      const d = { rpcVersion: 1, eventSubscriptions: 0 };
      const a = m.d?.authentication;
      if (a) {
        if (!cfg.password) return identified.reject(new Error("OBS demande un mot de passe : active le contrôle d'OBS dans JARVIS (Réglages → Applications connectées)."));
        const secret = crypto.createHash('sha256').update(cfg.password + a.salt).digest('base64');
        d.authentication = crypto.createHash('sha256').update(secret + a.challenge).digest('base64');
      }
      ws.send(JSON.stringify({ op: 1, d }));
    } else if (m.op === 2) identified.resolve();
    else if (m.op === 7) {
      const p = pending.get(m.d.requestId);
      if (!p) return;
      pending.delete(m.d.requestId);
      if (m.d.requestStatus?.result) p.resolve(m.d.responseData || {});
      else p.reject(new Error(`OBS : ${m.d.requestStatus?.comment || `erreur ${m.d.requestStatus?.code}`}`));
    }
  });
  ws.on('close', (code) => {
    const err = new Error(code === 4009 ? 'Mot de passe OBS refusé.' : 'Connexion à OBS fermée.');
    identified.reject(err);
    for (const p of pending.values()) p.reject(err);
  });
  ws.on('error', () => {});
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', () => reject(new Error(cfg.enabled ? "OBS ne répond pas : est-il ouvert ? (s'il vient d'être configuré, redémarre-le)" : "Le contrôle d'OBS n'est pas activé : Réglages → Applications connectées → OBS → « Activer le contrôle », puis redémarre OBS.")));
  });
  const t = setTimeout(() => identified.reject(new Error('OBS : délai dépassé.')), 6000);
  try { await ready; } finally { clearTimeout(t); }
  let n = 0;
  const request = (requestType, requestData = {}) => new Promise((resolve, reject) => {
    const requestId = `j${++n}`;
    pending.set(requestId, { resolve, reject });
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    setTimeout(() => { if (pending.delete(requestId)) reject(new Error(`OBS : pas de réponse à ${requestType}.`)); }, 8000);
  });
  try { return await fn(request); } finally { try { ws.close(); } catch {} }
}

// types de sources proposés -> type OBS (Windows)
const KINDS = {
  image: { kind: 'image_source', settings: (a) => ({ file: a.file }) },
  texte: { kind: 'text_gdiplus_v3', settings: (a) => ({ text: a.text ?? a.value ?? '' }) },
  text: { kind: 'text_gdiplus_v3', settings: (a) => ({ text: a.text ?? a.value ?? '' }) },
  navigateur: { kind: 'browser_source', settings: (a) => ({ url: a.url, width: Number(a.width) || 1280, height: Number(a.height) || 720 }) },
  browser: { kind: 'browser_source', settings: (a) => ({ url: a.url, width: Number(a.width) || 1280, height: Number(a.height) || 720 }) },
  fenetre: { kind: 'window_capture', settings: () => ({}) },
  window: { kind: 'window_capture', settings: () => ({}) },
  ecran: { kind: 'monitor_capture', settings: () => ({}) },
  monitor: { kind: 'monitor_capture', settings: () => ({}) },
  jeu: { kind: 'game_capture', settings: () => ({ capture_mode: 'any_fullscreen' }) },
  game: { kind: 'game_capture', settings: () => ({ capture_mode: 'any_fullscreen' }) },
  webcam: { kind: 'dshow_input', settings: () => ({}) },
  media: { kind: 'ffmpeg_source', settings: (a) => ({ local_file: a.file, looping: !!a.loop }) },
  video: { kind: 'ffmpeg_source', settings: (a) => ({ local_file: a.file, looping: !!a.loop }) },
  couleur: { kind: 'color_source_v3', settings: (a) => ({ color: colorInt(a.color), width: 1920, height: 1080 }) },
  color: { kind: 'color_source_v3', settings: (a) => ({ color: colorInt(a.color), width: 1920, height: 1080 }) },
  micro: { kind: 'wasapi_input_capture', settings: () => ({}) },
  audio: { kind: 'wasapi_output_capture', settings: () => ({}) },
};
/** « #RRGGBB » -> entier ABGR attendu par OBS. */
function colorInt(c = '#000000') {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(c).trim());
  if (!m) return 0xff000000;
  const r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16);
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
async function itemId(request, scene, source) {
  const { sceneItems } = await request('GetSceneItemList', { sceneName: scene });
  const it = sceneItems.find((i) => i.sourceName === source) || sceneItems.find((i) => norm(i.sourceName) === norm(source));
  if (!it) throw new Error(`Source « ${source} » absente de la scène « ${scene} ».`);
  return it;
}
async function currentScene(request) { return (await request('GetCurrentProgramScene')).currentProgramSceneName; }
async function sceneName(request, wanted) {
  const { scenes } = await request('GetSceneList');
  const s = scenes.find((x) => x.sceneName === wanted) || scenes.find((x) => norm(x.sceneName) === norm(wanted)) || scenes.find((x) => norm(x.sceneName).includes(norm(wanted)));
  if (!s) throw new Error(`Scène introuvable : « ${wanted} ». Scènes : ${scenes.map((x) => x.sceneName).join(', ')}.`);
  return s.sceneName;
}

/** Actions d'OBS (outil « obs » de JARVIS). */
export const OBS_ACTIONS = {
  status: 'état : scène active, scènes, enregistrement, diffusion',
  scene_list: 'lister les scènes',
  scene_switch: 'changer de scène (scene)',
  scene_create: 'créer une scène (scene)',
  scene_remove: 'supprimer une scène (scene)',
  source_list: 'lister les sources d’une scène (scene facultatif = scène active)',
  source_add: 'ajouter une source (scene, name, kind : image | texte | navigateur | fenetre | ecran | jeu | webcam | media | couleur | micro | audio ; + file / text / url / color / width / height / loop)',
  source_show: 'afficher une source (scene, name)',
  source_hide: 'masquer une source (scene, name)',
  source_move: 'déplacer / redimensionner (scene, name, x, y, scale)',
  source_settings: 'modifier les réglages d’une source (name, settings : objet, ex. {"text":"…"} ou {"url":"…"})',
  source_rename: 'renommer une source (name, new_name)',
  source_remove: 'supprimer une source (name)',
  mute: 'couper le son d’une source audio (name)',
  unmute: 'rétablir le son (name)',
  volume: 'volume d’une source en dB (name, db, ex. -10)',
  record_start: 'démarrer l’enregistrement', record_stop: 'arrêter l’enregistrement', record_pause: 'mettre en pause / reprendre l’enregistrement',
  stream_start: 'démarrer la diffusion en direct', stream_stop: 'arrêter la diffusion',
  virtualcam_start: 'démarrer la caméra virtuelle', virtualcam_stop: 'arrêter la caméra virtuelle',
  replay_save: 'enregistrer la relecture instantanée',
};

export async function obsDo(a = {}) {
  const action = String(a.action || 'status');
  if (!OBS_ACTIONS[action]) throw new Error(`Action OBS inconnue. Possibles : ${Object.keys(OBS_ACTIONS).join(', ')}.`);
  return session(async (request) => {
    const scene = async () => (a.scene ? sceneName(request, a.scene) : currentScene(request));
    switch (action) {
      case 'status': {
        const [{ currentProgramSceneName, scenes }, rec, str] = await Promise.all([request('GetSceneList'), request('GetRecordStatus'), request('GetStreamStatus')]);
        return `OBS : scène active « ${currentProgramSceneName} » ; scènes : ${scenes.map((s) => s.sceneName).reverse().join(', ')} ; enregistrement ${rec.outputActive ? (rec.outputPaused ? 'en pause' : `en cours (${rec.outputTimecode?.slice(0, 8)})`) : 'arrêté'} ; diffusion ${str.outputActive ? 'en direct' : 'arrêtée'}.`;
      }
      case 'scene_list': { const { scenes, currentProgramSceneName } = await request('GetSceneList'); return `Scènes : ${scenes.map((s) => s.sceneName + (s.sceneName === currentProgramSceneName ? ' (active)' : '')).reverse().join(', ')}.`; }
      case 'scene_switch': { const s = await sceneName(request, a.scene); await request('SetCurrentProgramScene', { sceneName: s }); return `Scène « ${s} » affichée.`; }
      case 'scene_create': { if (!a.scene) throw new Error('Nom de scène manquant.'); await request('CreateScene', { sceneName: String(a.scene) }); return `Scène « ${a.scene} » créée.`; }
      case 'scene_remove': { const s = await sceneName(request, a.scene); await request('RemoveScene', { sceneName: s }); return `Scène « ${s} » supprimée.`; }
      case 'source_list': {
        const s = await scene();
        const { sceneItems } = await request('GetSceneItemList', { sceneName: s });
        return sceneItems.length ? `Sources de « ${s} » : ${sceneItems.map((i) => `${i.sourceName}${i.sceneItemEnabled ? '' : ' (masquée)'}`).reverse().join(', ')}.` : `La scène « ${s} » est vide.`;
      }
      case 'source_add': {
        const k = KINDS[norm(a.kind)];
        if (!k) throw new Error(`Type de source inconnu. Possibles : image, texte, navigateur, fenetre, ecran, jeu, webcam, media, couleur, micro, audio.`);
        if ((k.kind === 'image_source' || k.kind === 'ffmpeg_source') && !(a.file && fs.existsSync(a.file))) throw new Error(`Fichier introuvable : ${a.file || '(aucun)'}`);
        if (k.kind === 'browser_source' && !/^https?:\/\//i.test(String(a.url || ''))) throw new Error('Adresse http(s) manquante.');
        const s = await scene();
        const name = String(a.name || `${a.kind} JARVIS`);
        const r = await request('CreateInput', { sceneName: s, inputName: name, inputKind: k.kind, inputSettings: k.settings(a), sceneItemEnabled: true });
        return `Source « ${name} » (${a.kind}) ajoutée à « ${s} » (élément ${r.sceneItemId}).`;
      }
      case 'source_show': case 'source_hide': {
        const s = await scene(); const it = await itemId(request, s, a.name);
        await request('SetSceneItemEnabled', { sceneName: s, sceneItemId: it.sceneItemId, sceneItemEnabled: action === 'source_show' });
        return `Source « ${it.sourceName} » ${action === 'source_show' ? 'affichée' : 'masquée'}.`;
      }
      case 'source_move': {
        const s = await scene(); const it = await itemId(request, s, a.name);
        const tr = {};
        if (a.x != null) tr.positionX = Number(a.x);
        if (a.y != null) tr.positionY = Number(a.y);
        if (a.scale != null) { tr.scaleX = Number(a.scale); tr.scaleY = Number(a.scale); }
        if (a.rotation != null) tr.rotation = Number(a.rotation);
        await request('SetSceneItemTransform', { sceneName: s, sceneItemId: it.sceneItemId, sceneItemTransform: tr });
        return `Source « ${it.sourceName} » repositionnée.`;
      }
      case 'source_settings': {
        let st = a.settings;
        if (typeof st === 'string') { try { st = JSON.parse(st); } catch { throw new Error('settings doit être un objet JSON.'); } }
        if (!st || typeof st !== 'object') throw new Error('settings manquant.');
        await request('SetInputSettings', { inputName: String(a.name), inputSettings: st, overlay: true });
        return `Réglages de « ${a.name} » modifiés.`;
      }
      case 'source_rename': await request('SetInputName', { inputName: String(a.name), newInputName: String(a.new_name) }); return `« ${a.name} » renommée en « ${a.new_name} ».`;
      case 'source_remove': await request('RemoveInput', { inputName: String(a.name) }); return `Source « ${a.name} » supprimée.`;
      case 'mute': case 'unmute': await request('SetInputMute', { inputName: String(a.name), inputMuted: action === 'mute' }); return `« ${a.name} » ${action === 'mute' ? 'coupé' : 'rétabli'}.`;
      case 'volume': await request('SetInputVolume', { inputName: String(a.name), inputVolumeDb: Math.max(-100, Math.min(26, Number(a.db) || 0)) }); return `Volume de « ${a.name} » : ${a.db} dB.`;
      case 'record_start': await request('StartRecord'); return 'Enregistrement démarré.';
      case 'record_stop': { const r = await request('StopRecord'); return `Enregistrement arrêté${r.outputPath ? ` : ${path.basename(r.outputPath)}` : ''}.`; }
      case 'record_pause': await request('ToggleRecordPause'); return 'Pause de l’enregistrement basculée.';
      case 'stream_start': await request('StartStream'); return 'Diffusion en direct démarrée.';
      case 'stream_stop': await request('StopStream'); return 'Diffusion arrêtée.';
      case 'virtualcam_start': await request('StartVirtualCam'); return 'Caméra virtuelle démarrée.';
      case 'virtualcam_stop': await request('StopVirtualCam'); return 'Caméra virtuelle arrêtée.';
      case 'replay_save': await request('SaveReplayBuffer'); return 'Relecture enregistrée.';
      default: throw new Error('Action OBS inconnue.');
    }
  });
}

/** État pour l'appli (réglages) : sans le mot de passe. */
export async function obsStatus() {
  const c = localConfig();
  let connected = false; let error = '';
  if (c.enabled) { try { await session(async (r) => r('GetVersion')); connected = true; } catch (e) { error = e.message; } }
  return { found: c.found, enabled: c.enabled, port: c.port, connected, error };
}
