// Appli de bureau JARVIS : fenêtre + icône de zone de notification (barre des tâches) + agent PC + mises à jour à distance.
//  - mode « remote » (défaut, appli installée) : charge le site (jarvis.avenox.fr) et lance l'agent qui s'y connecte ;
//  - mode « local » (développement : `npm run desktop:local`) : lance aussi le serveur Node sur ce PC.
// La fenêtre se masque au lieu de se fermer : l'écoute « Jarvis » continue en arrière-plan.
// Ce fichier est lancé par boot.cjs (qui choisit entre le code livré et un code plus récent téléchargé).
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, session, shell, dialog, globalShortcut } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createUpdater } = require('./updater.cjs');

const BOOT = global.__jarvis || null; // fourni par boot.cjs (absent en développement)
const ROOT = BOOT?.root || path.resolve(__dirname, '..');
const LOCAL = process.env.JARVIS_MODE === 'local' || process.argv.includes('--local');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const APP_VERSION = BOOT?.version || readJson(path.join(ROOT, 'package.json'))?.version || '0.0.0';
const APP_CONFIG = readJson(path.join(__dirname, 'app-config.json')) || {};

const PORT = Number(process.env.PORT || 8787);
const SERVER_URL = (LOCAL ? `http://127.0.0.1:${PORT}` : process.env.JARVIS_SERVER || APP_CONFIG.serverUrl || 'https://jarvis.avenox.fr').replace(/\/+$/, '');
const APP_URL = `${SERVER_URL}/chat/`;
const ORIGIN = new URL(SERVER_URL).origin;

// Données (config de l'agent, journal d'audit, interrupteur PAUSE) : dossier du projet en développement, profil utilisateur une fois installée.
const DATA_DIR = process.env.JARVIS_DATA_DIR || (app.isPackaged ? app.getPath('userData') : path.join(ROOT, 'data'));
const AGENT_CONFIG = path.join(DATA_DIR, 'agent.json');
const PAUSE_FILE = path.join(DATA_DIR, 'PAUSE');
const ICON = path.join(ROOT, 'web', 'icons', 'icon-192.png');
const PACKED_PIPER = path.join(process.resourcesPath || '', 'piper');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let tray = null;
let quitting = false;
const children = {};

// ---------------------------------------------------------------- mises à jour
const LOG_FILE = BOOT?.logFile || path.join(app.getPath('userData'), 'updater.log');
const ulog = (m) => { try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${m}\n`); } catch {} };
const PREFS_FILE = path.join(app.getPath('userData'), 'prefs.json');
const prefs = { autoUpdate: true, autoRestart: true, popOnWake: true, startAtLogin: true, ...(readJson(PREFS_FILE) || {}) }; // mise à jour 100 % automatique par défaut (désactivable dans les Réglages)
const savePrefs = () => { try { fs.mkdirSync(path.dirname(PREFS_FILE), { recursive: true }); fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs)); } catch {} };

const UPDATE_URLS = process.env.JARVIS_UPDATE_URL
  ? process.env.JARVIS_UPDATE_URL.split(',').map((s) => s.trim())
  : [`${SERVER_URL}/update.json`, `https://github.com/${APP_CONFIG.updateRepo || 'stimoi/jarvis'}/releases/latest/download/update.json`];
const UPDATES_ON = !!BOOT && !LOCAL && (app.isPackaged || !!process.env.JARVIS_UPDATE_URL);

const publicState = (s) => ({ phase: s.phase, current: s.current, latest: s.latest, percent: s.percent, notes: s.notes, error: s.error });
let lastPhase = '';
function onUpdateState(st) {
  const pub = publicState(st);
  try { if (win && !win.isDestroyed()) win.webContents.send('jarvis:update-state', pub); } catch {}
  try { if (children.agent?.connected) children.agent.send({ t: 'upd', state: pub }); } catch {}
  refreshTray();
  if (st.phase !== lastPhase) {
    lastPhase = st.phase;
    if (st.phase === 'ready') {
      tray?.displayBalloon?.({ title: 'JARVIS', content: `La version ${st.latest} est prête : redémarrez pour l'installer (menu de l'icône).`, iconType: 'info' });
      if (prefs.autoRestart || process.env.JARVIS_UPDATE_AUTOAPPLY) setTimeout(() => installNow(), 3000);
    }
    if (st.phase === 'major') tray?.displayBalloon?.({ title: 'JARVIS', content: `La version ${st.latest} demande une réinstallation (téléchargez-la sur le site).`, iconType: 'info' });
  }
}
const updater = UPDATES_ON
  ? createUpdater({ app, current: APP_VERSION, source: BOOT.source, shellLevel: BOOT.shellLevel, pubkey: BOOT.pubkey, codeDir: BOOT.codeDir, manifestUrls: UPDATE_URLS, log: ulog, onState: onUpdateState })
  : null;

/** Cherche, télécharge si besoin, puis redémarre pour installer. */
async function installNow() {
  if (!updater) return false;
  if (updater.state.phase !== 'ready') await updater.check({ download: true });
  if (updater.state.phase === 'available') await updater.downloadLatest();
  if (updater.state.phase === 'ready') { quitting = true; return updater.apply(); }
  return false;
}

// Réglages des comptes (mail, messageries) : l'appli les transmet à l'agent local, qui les chiffre avec Windows. Rien ne passe par le site.
const acctWaiters = new Map();
function accountCall(op, args) {
  const agent = children.agent;
  if (!agent?.connected) return Promise.reject(new Error("L'agent du PC n'est pas démarré."));
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { acctWaiters.delete(id); reject(new Error('Délai dépassé.')); }, 45000);
    acctWaiters.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    agent.send({ t: 'acct', id, op, args });
  });
}

// ---------------------------------------------------------------- processus enfants
// L'agent n'utilise que des API Node basiques : il tourne avec le Node intégré d'Electron (aucune installation requise).
// Le serveur local (mode développement) a besoin de node:sqlite (Node >= 22.5) : Node du système.
function startChild(name, script) {
  const isAgent = name === 'agent';
  const env = { ...process.env, JARVIS_DATA_DIR: DATA_DIR, HOST: process.env.HOST || '0.0.0.0', JARVIS_APP_VERSION: APP_VERSION };
  if (isAgent) {
    env.ELECTRON_RUN_AS_NODE = '1';
    if (fs.existsSync(PACKED_PIPER)) env.JARVIS_PIPER_DIR = PACKED_PIPER;
  }
  const child = spawn(isAgent ? process.execPath : process.env.JARVIS_NODE || 'node', [path.join(ROOT, script)], {
    cwd: ROOT, env, windowsHide: true,
    stdio: isAgent ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit', // canal IPC : l'agent relaie les ordres de mise à jour venant du site
  });
  children[name] = child;
  if (isAgent) {
    child.on('message', (m) => {
      if (m?.t === 'hand-refused') { closeHands(); tray?.displayBalloon?.({ title: 'JARVIS', content: 'Contrôle du PC suspendu : les mains ne peuvent pas piloter la souris.', iconType: 'warning' }); return; }
      if (m?.t === 'acct-reply') { const w = acctWaiters.get(m.id); if (w) { acctWaiters.delete(m.id); m.ok ? w.resolve(m.result) : w.reject(new Error(m.error || 'Échec')); } return; }
      if (m?.t === 'revoked') {
        // PC retiré du compte : on oublie le jeton mort, l'interface web ré-associe aussitôt ce PC (ou à la prochaine connexion).
        const cfg = readJson(AGENT_CONFIG);
        if (cfg?.token) {
          delete cfg.token; delete cfg.deviceId;
          try { fs.writeFileSync(AGENT_CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 }); } catch {}
        }
        try { win?.webContents.send('jarvis:revoked'); } catch {}
        return;
      }
      if (m?.t !== 'cmd') return;
      if (!updater) return child.connected && child.send({ t: 'upd', state: { phase: 'unsupported', current: APP_VERSION } });
      if (m.cmd === 'update') installNow().catch((e) => ulog(`installNow : ${e.message}`));
      else updater.check({ download: prefs.autoUpdate }).catch(() => {});
    });
    child.on('spawn', () => { if (handsMode === 'control') setTimeout(() => child.connected && child.send({ t: 'hand-on', on: true }), 800); if (updater) setTimeout(() => child.connected && child.send({ t: 'upd', state: publicState(updater.state) }), 1500); });
  }
  child.on('error', (e) => {
    if (!isAgent && !quitting) dialog.showErrorBox('JARVIS', `Impossible de lancer Node.js (${e.message}). Installez Node 22+ (https://nodejs.org).`);
  });
  child.on('exit', () => {
    if (children[name] === child && !quitting) setTimeout(() => startChild(name, script), 2000);
  });
}

function waitForServer(retries = 60) {
  return new Promise((resolve, reject) => {
    const probe = () =>
      http.get(`${SERVER_URL}/api/health`, (res) => { res.resume(); res.statusCode === 200 ? resolve() : retry(); }).on('error', retry);
    const retry = () => (--retries <= 0 ? reject(new Error('Le serveur JARVIS ne répond pas')) : setTimeout(probe, 500));
    probe();
  });
}

// ---------------------------------------------------------------- fenêtre + icône
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 380, minHeight: 560, show: false, // affichée explicitement (jamais au démarrage de Windows)
    backgroundColor: '#010812', title: 'JARVIS', icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.loadURL(APP_URL);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return;
    const u = new URL(url);
    // « Se connecter avec Avenox » : la connexion se fait dans une fenêtre de l'appli (et non dans le navigateur),
    // pour que la session revienne dans JARVIS.
    if (u.origin === ORIGIN && u.pathname === '/auth/avenox/start') { e.preventDefault(); openAuthWindow(url); return; }
    if (AUTH_ORIGINS.has(u.origin)) { e.preventDefault(); openAuthWindow(url); return; }
    if (u.origin !== ORIGIN) { e.preventDefault(); shell.openExternal(url); }
  });
  // Serveur injoignable (hors-ligne, tunnel coupé…) : page d'attente avec nouvelle tentative automatique.
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (!isMain || code === -3) return;
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { url: APP_URL } });
  });
  win.webContents.on('did-finish-load', () => { if (updater) onUpdateState(updater.state); });
  let warned = false;
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    endAutoShow(); win.hide();
    if (!warned) { warned = true; tray?.displayBalloon?.({ title: 'JARVIS', content: 'JARVIS reste actif dans la zone de notification. Clic droit sur l’icône pour quitter.', iconType: 'info' }); }
  });
  // L'utilisateur clique dans la fenêtre ouverte automatiquement : il la « prend », elle ne se refermera plus toute seule.
  win.on('focus', () => { if (autoShown) endAutoShow(); });
}

// ---------------------------------------------------------------- connexion Avenox dans l'appli
// Fenêtre dédiée SANS les API de l'appli (pas de preload) : seules les pages d'Avenox Account y sont permises.
// Au retour sur JARVIS (/auth/avenox/callback), la page de retour est chargée dans la fenêtre principale (même session,
// donc mêmes cookies), puis la fenêtre de connexion se ferme.
const AUTH_ORIGINS = new Set([String(process.env.AVENOX_ISSUER || 'https://account.avenox.fr').replace(/\/+$/, '')]);
let authWin = null;
function openAuthWindow(url) {
  if (authWin && !authWin.isDestroyed()) { authWin.loadURL(url); authWin.show(); authWin.focus(); return; }
  if (!win.isVisible()) showWindow();
  authWin = new BrowserWindow({
    parent: win, width: 520, height: 780, minWidth: 380, minHeight: 520, title: 'Connexion Avenox', icon: ICON, autoHideMenuBar: true, backgroundColor: '#0b1020',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const me = authWin;
  const route = (e, target) => {
    let u; try { u = new URL(target); } catch { return; }
    if (u.origin === ORIGIN && u.pathname !== '/auth/avenox/start') {
      // retour sur JARVIS : on termine la connexion dans la fenêtre principale
      e?.preventDefault?.();
      win.loadURL(u.toString()); showWindow();
      setTimeout(() => { if (!me.isDestroyed()) me.destroy(); }, 50);
    } else if (u.origin !== ORIGIN && !AUTH_ORIGINS.has(u.origin)) {
      e?.preventDefault?.(); shell.openExternal(u.toString()); // lien externe (aide, conditions…) : navigateur
    }
  };
  me.webContents.on('will-navigate', route);
  me.webContents.on('will-redirect', route);
  me.webContents.setWindowOpenHandler(({ url: target }) => { if (/^https?:/.test(target)) shell.openExternal(target); return { action: 'deny' }; });
  me.on('closed', () => { if (authWin === me) authWin = null; });
  me.loadURL(url);
}

function showWindow() {
  if (!win) createWindow();
  endAutoShow();
  win.show();
  win.focus();
}

// ---------------------------------------------------------------- fenêtre affichée quand on appelle « Jarvis »
// 'wake' : la fenêtre apparaît (sans voler le clavier à l'appli en cours) ; 'done' : elle repart en arrière-plan 3 s après la fin.
// Si l'utilisateur l'avait déjà ouverte lui-même, ou clique dedans, elle reste ouverte.
let autoShown = false;
let hideTimer = null;
let micOn = true;
function endAutoShow() {
  clearTimeout(hideTimer);
  if (autoShown && win && !win.isDestroyed()) win.setAlwaysOnTop(false);
  autoShown = false;
}
function onVoiceEvent(kind) {
  if (!win || win.isDestroyed()) return;
  if (kind === 'wake') {
    clearTimeout(hideTimer);
    if (prefs.popOnWake && !win.isVisible()) {
      autoShown = true;
      win.setAlwaysOnTop(true, 'floating'); // au-dessus de l'appli en cours, sans lui prendre le clavier
      win.showInactive();
    }
  } else if (kind === 'done') {
    if (!autoShown) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (autoShown && !win.isFocused()) { endAutoShow(); win.hide(); } }, 3000);
  } else if (kind === 'clap' || kind === 'clap-speaking' || kind === 'front') {
    // Double clap : appli visible -> elle se ferme (repart en arrière-plan) ; cachée -> elle passe au premier plan.
    // S'il parlait, la page l'a déjà fait taire : on ne la fait alors pas réapparaître.
    if (win.isVisible() && !win.isMinimized()) { endAutoShow(); win.hide(); }
    else if (kind !== 'clap-speaking') bringToFront();
  } else if (kind === 'mic-on' || kind === 'mic-off') {
    micOn = kind === 'mic-on';
    tray?.setToolTip(`JARVIS v${APP_VERSION} — ${micOn ? 'à l’écoute (« Jarvis »)' : 'micro coupé'}`);
    refreshTray();
  }
}
const toggleMic = () => { if (win && !win.isDestroyed()) win.webContents.send('jarvis:toggle-mic'); };

/** Met JARVIS au premier plan (double clap) : Windows refuse souvent qu'une appli en arrière-plan prenne le focus,
 *  d'où le passage temporaire « toujours au-dessus ». */
function bringToFront() {
  if (!win || win.isDestroyed()) createWindow();
  endAutoShow();
  if (win.isMinimized()) win.restore();
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show(); win.moveTop(); win.focus();
  setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 400);
}

// ---------------------------------------------------------------- contrôle du PC avec les mains (webcam)
// La page /hands/ analyse la webcam (MediaPipe, dans l'appli) et envoie des gestes -> l'agent local pilote la souris.
//  • tutoriel : fenêtre normale, curseur d'entraînement (rien ne bouge sur le PC)
//  • contrôle : mini-fenêtre caméra toujours visible, « traversée » par la souris (elle ne capte aucun clic)
let handsWin = null;
let handsMode = '';
function handsState() {
  const s = { on: handsMode === 'control', tuto: handsMode === 'tuto' };
  try { if (win && !win.isDestroyed()) win.webContents.send('jarvis:hands-state', s); } catch {}
  refreshTray();
  return s;
}
function openHands(mode, tab = '') {
  if (handsWin && !handsWin.isDestroyed()) {
    if (handsMode === mode) { if (tab) handsWin.loadURL(`${SERVER_URL}/hands/?mode=${mode}#${tab}`); handsWin.show(); handsWin.focus(); return handsState(); }
    closeHands();
  }
  if (mode === 'control' && isPaused()) {
    tray?.displayBalloon?.({ title: 'JARVIS', content: 'Contrôle du PC suspendu (menu de l’icône) : les mains ne peuvent pas piloter la souris.', iconType: 'warning' });
    return handsState();
  }
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea;
  const common = { backgroundColor: '#010812', icon: ICON, autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } };
  handsWin = mode === 'control'
    ? new BrowserWindow({ ...common, width: 280, height: 236, x: wa.x + wa.width - 296, y: wa.y + wa.height - 252, frame: false, resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, title: 'JARVIS — mains' })
    : new BrowserWindow({ ...common, width: 1100, height: 720, minWidth: 700, minHeight: 520, title: 'JARVIS — Tutoriel des gestes' });
  handsMode = mode;
  if (mode === 'control') { handsWin.setAlwaysOnTop(true, 'screen-saver'); handsWin.setIgnoreMouseEvents(true); }
  handsWin.loadURL(`${SERVER_URL}/hands/?mode=${mode}${tab ? `#${tab}` : ''}`);
  handsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  handsWin.webContents.on('will-navigate', (e) => e.preventDefault());
  const me = handsWin;
  handsWin.on('closed', () => {
    if (handsWin !== me) return;
    if (handsMode === 'control') children.agent?.connected && children.agent.send({ t: 'hand-on', on: false });
    handsWin = null; handsMode = ''; handsState();
  });
  if (mode === 'control') children.agent?.connected && children.agent.send({ t: 'hand-on', on: true });
  return handsState();
}
function closeHands() {
  const w = handsWin;
  if (!w || w.isDestroyed()) return handsState();
  if (handsMode === 'control') {
    try { w.webContents.send('jarvis:hands-stop'); } catch {} // relâche un éventuel clic maintenu
    children.agent?.connected && children.agent.send({ t: 'hand-on', on: false });
  }
  setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 150);
  handsWin = null; handsMode = '';
  return handsState();
}
const toggleHands = () => (handsMode === 'control' ? closeHands() : openHands('control'));
const fromHandsWin = (e) => handsWin && !handsWin.isDestroyed() && e.sender === handsWin.webContents && String(e.senderFrame?.url || '').startsWith(`${ORIGIN}/hands/`);

/** Animation d'ouverture « badass » sur tous les écrans (fichier local : marche hors ligne). Clic / Échap pour passer. */
function showSplash() {
  const { screen } = require('electron');
  const primaryId = screen.getPrimaryDisplay().id;
  const wins = screen.getAllDisplays().map((d) => {
    const w = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      frame: false, transparent: true, resizable: false, movable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
      backgroundColor: '#00000000', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.loadFile(path.join(__dirname, 'splash.html'), { query: { primary: d.id === primaryId ? '1' : '0', v: APP_VERSION, sound: prefs.splashSound === false ? '0' : '1' } });
    w.once('ready-to-show', () => w.showInactive());
    w.webContents.on('before-input-event', (_e, i) => { if (i.type === 'keyDown' && i.key === 'Escape') done(); });
    return w;
  });
  let finish;
  const p = new Promise((r) => { finish = r; });
  let closed = false;
  function done() {
    if (closed) return; closed = true;
    for (const w of wins) if (!w.isDestroyed()) w.destroy();
    finish();
  }
  setTimeout(done, 3700);
  return p;
}

/** Démarrage avec Windows, en arrière-plan (--hidden). Réécrit à chaque lancement : le chemin reste juste après une réinstallation. */
function applyLoginItem() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: prefs.startAtLogin !== false, args: ['--hidden'] });
}

// 2e écran JARVIS (/dash) : plein écran sur le moniteur secondaire s'il y en a un, sinon fenêtre normale.
let dashWin = null;
function openDash() {
  if (dashWin && !dashWin.isDestroyed()) { dashWin.show(); dashWin.focus(); return; }
  const { screen } = require('electron');
  const primary = screen.getPrimaryDisplay();
  const other = screen.getAllDisplays().find((d) => d.id !== primary.id);
  const b = (other || primary).bounds;
  dashWin = new BrowserWindow({
    ...(other ? { x: b.x, y: b.y, width: b.width, height: b.height, fullscreen: true } : { width: 1280, height: 760 }),
    backgroundColor: '#010812', title: 'JARVIS — 2e écran', icon: ICON, autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  dashWin.loadURL(`${SERVER_URL}/dash/`);
  dashWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  dashWin.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== ORIGIN) { e.preventDefault(); shell.openExternal(url); } });
  dashWin.webContents.on('before-input-event', (_e, input) => { if (input.type === 'keyDown' && input.key === 'Escape' && dashWin.isFullScreen()) dashWin.setFullScreen(false); });
  dashWin.on('closed', () => { dashWin = null; });
}

const isPaused = () => fs.existsSync(PAUSE_FILE);

function refreshTray() {
  if (!tray) return;
  const s = updater?.state;
  const items = [
    { label: 'Ouvrir JARVIS', click: showWindow },
    { label: 'Ouvrir le 2e écran', click: openDash },
    { type: 'separator' },
    { label: micOn ? 'Couper le micro (Ctrl+Alt+J)' : 'Réactiver le micro (Ctrl+Alt+J)', click: toggleMic },
    { label: handsMode === 'control' ? 'Arrêter le contrôle par les mains (Ctrl+Alt+H)' : 'Contrôler le PC avec les mains (Ctrl+Alt+H)', click: toggleHands },
    { label: 'Tutoriel des gestes (webcam)', click: () => openHands('tuto') },
    { label: 'Configurer les gestes…', click: () => openHands('tuto', 'gestes') },
    {
      label: 'Afficher JARVIS quand on l’appelle', type: 'checkbox', checked: prefs.popOnWake,
      click: (i) => { prefs.popOnWake = i.checked; savePrefs(); },
    },
    {
      label: 'Suspendre le contrôle du PC', type: 'checkbox', checked: isPaused(),
      click: (item) => { item.checked ? fs.writeFileSync(PAUSE_FILE, '') : fs.rmSync(PAUSE_FILE, { force: true }); refreshTray(); },
    },
    { label: 'Animation d’ouverture', type: 'checkbox', checked: prefs.splash !== false, click: (i) => { prefs.splash = i.checked; savePrefs(); } },
    {
      label: 'Lancer au démarrage de Windows (en arrière-plan)', type: 'checkbox', checked: prefs.startAtLogin !== false,
      click: (item) => { prefs.startAtLogin = item.checked; savePrefs(); applyLoginItem(); },
    },
    { type: 'separator' },
    { label: `JARVIS v${APP_VERSION}`, enabled: false },
  ];
  if (updater) {
    if (s.phase === 'ready') items.push({ label: `Redémarrer pour installer la v${s.latest}`, click: () => installNow() });
    else if (s.phase === 'downloading') items.push({ label: `Téléchargement de la v${s.latest}… ${s.percent} %`, enabled: false });
    else if (s.phase === 'available') items.push({ label: `Installer la v${s.latest}`, click: () => installNow() });
    else if (s.phase === 'major') items.push({ label: `v${s.latest} : réinstallation nécessaire (site)`, click: () => shell.openExternal(`${SERVER_URL}/download`) });
    else items.push({ label: s.phase === 'checking' ? 'Recherche de mises à jour…' : 'Rechercher une mise à jour', enabled: s.phase !== 'checking', click: () => updater.check({ download: prefs.autoUpdate }) });
    items.push(
      { label: 'Mises à jour automatiques', type: 'checkbox', checked: prefs.autoUpdate, click: (i) => { prefs.autoUpdate = i.checked; savePrefs(); } },
      { label: 'Redémarrer seul pour installer', type: 'checkbox', checked: prefs.autoRestart, click: (i) => { prefs.autoRestart = i.checked; savePrefs(); } },
    );
  }
  items.push({ type: 'separator' }, { label: 'Quitter JARVIS', click: () => { quitting = true; app.quit(); } });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function buildTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 32, height: 32 }));
  tray.setToolTip(`JARVIS v${APP_VERSION} — à l’écoute`);
  refreshTray();
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

// ---------------------------------------------------------------- IPC (interface web <-> appli)
ipcMain.handle('jarvis:hostname', () => os.hostname());
ipcMain.handle('jarvis:agent-configured', () => !!readJson(AGENT_CONFIG)?.token);
ipcMain.handle('jarvis:agent-info', () => ({ deviceId: readJson(AGENT_CONFIG)?.deviceId || '' })); // jamais le jeton
ipcMain.handle('jarvis:connect-agent', (_e, cfg) => {
  if (!cfg?.server || !cfg?.token) throw new Error('Configuration invalide');
  if (new URL(cfg.server).origin !== ORIGIN) throw new Error('Serveur inattendu');
  const prev = readJson(AGENT_CONFIG) || {};
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(AGENT_CONFIG, JSON.stringify({ autonomy: 'balanced', ...prev, ...cfg }, null, 2), { mode: 0o600 });
  children.agent?.kill(); // redémarré automatiquement avec la nouvelle configuration
  return true;
});
ipcMain.handle('jarvis:get-autonomy', () => readJson(AGENT_CONFIG)?.autonomy || 'balanced');
ipcMain.handle('jarvis:set-autonomy', (_e, v) => {
  if (!['cautious', 'balanced', 'trusting'].includes(v)) return false;
  const cfg = readJson(AGENT_CONFIG);
  if (!cfg) return false;
  cfg.autonomy = v;
  fs.writeFileSync(AGENT_CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return true;
});
ipcMain.handle('jarvis:hands', (e, op) => {
  if (!String(e.senderFrame?.url || '').startsWith(`${ORIGIN}/`)) throw new Error('Origine non autorisée.');
  if (op === 'tuto') return openHands('tuto');
  if (op === 'config') return openHands('tuto', 'gestes');
  if (op === 'start') return openHands('control');
  if (op === 'stop') return closeHands();
  if (op === 'toggle') return toggleHands();
  return { on: handsMode === 'control', tuto: handsMode === 'tuto' };
});
// Gestes -> agent local (uniquement depuis la fenêtre caméra en mode contrôle)
const HAND_EV = new Set(['m', 'd', 'u', 's', 'p']);
// Liste blanche des raccourcis qu'un geste peut envoyer (= catalogue web/js/gesture-actions.js ; vérifié par test-gestures.js).
const HAND_KEYS = new Set(['alt+left', 'alt+right', 'f5', 'ctrl+tab', 'ctrl+shift+tab', 'ctrl+t', 'ctrl+w', 'ctrl+shift+t', 'pageup', 'pagedown', 'home', 'end', 'ctrl+=', 'ctrl+-', 'ctrl+0', 'f11', 'alt+tab', 'win+tab', 'win+d', 'win+up', 'win+down', 'win+left', 'win+right', 'alt+f4', 'enter', 'escape', 'space', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+a', 'ctrl+s', 'win+shift+s', 'playpause', 'nexttrack', 'prevtrack', 'volumeup', 'volumedown', 'volumemute']);
ipcMain.on('jarvis:hands-input', (e, ev) => {
  if (handsMode !== 'control' || !fromHandsWin(e) || !ev) return;
  if (ev.k === 'jarvis') return handJarvis(String(ev.a));
  if (ev.k === 'stop') return closeHands();
  if (!HAND_EV.has(ev.k)) return;
  if (ev.k === 'p' && !HAND_KEYS.has(ev.keys)) return; // aucun autre raccourci que ceux du catalogue
  if ((ev.k === 'd' || ev.k === 'u') && !['l', 'r', 'm'].includes(ev.b)) return;
  children.agent?.connected && children.agent.send({ t: 'hand', ev: { k: ev.k, x: ev.x, y: ev.y, b: ev.b, n: ev.n, keys: ev.keys } });
});
/** Actions « JARVIS » déclenchées par un geste. */
function handJarvis(a) {
  if (a === 'show') return bringToFront();
  if (a === 'hide') { endAutoShow(); return win?.hide(); }
  if (a === 'mic') return toggleMic();
  if (a === 'listen' || a === 'mute') { try { win?.webContents.send('jarvis:gesture', a); } catch {} }
}
ipcMain.on('jarvis:hands-evt', (e, kind, msg) => {
  if (!fromHandsWin(e)) return;
  if (kind === 'error') {
    tray?.displayBalloon?.({ title: 'JARVIS — contrôle par les mains', content: String(msg || 'Erreur').slice(0, 200), iconType: 'warning' });
    if (handsMode === 'control') closeHands();
  } else if (kind === 'pause' || kind === 'resume') {
    tray?.setToolTip(`JARVIS v${APP_VERSION} — mains ${kind === 'pause' ? 'en pause' : 'actives'}`);
  }
});
ipcMain.on('jarvis:voice', (e, kind) => {
  if (!String(e.senderFrame?.url || '').startsWith(`${ORIGIN}/`)) return;
  onVoiceEvent(kind);
});
// Seules les pages du site JARVIS (jamais une page tierce) peuvent régler les comptes.
ipcMain.handle('jarvis:acct', (e, op, args) => {
  if (!String(e.senderFrame?.url || '').startsWith(`${ORIGIN}/`)) throw new Error('Origine non autorisée.');
  if (!['status', 'mail-setup', 'mail-remove', 'msg-setup', 'apps-status', 'apps-set', 'obs-status', 'obs-enable'].includes(op)) throw new Error('Opération inconnue.');
  return accountCall(op, args && typeof args === 'object' ? args : {});
});
ipcMain.handle('jarvis:app-info', () => ({ version: APP_VERSION, source: BOOT?.source || 'dev', bundled: BOOT?.bundledVersion || APP_VERSION, updates: !!updater }));
ipcMain.handle('jarvis:update-state', () => (updater ? publicState(updater.state) : { phase: 'unsupported', current: APP_VERSION }));
ipcMain.handle('jarvis:update-check', async () => (updater ? publicState(await updater.check({ download: prefs.autoUpdate })) : { phase: 'unsupported', current: APP_VERSION }));
ipcMain.handle('jarvis:update-install', () => installNow());
ipcMain.handle('jarvis:update-prefs', () => ({ ...prefs }));
ipcMain.handle('jarvis:update-set-prefs', (_e, p) => {
  if (typeof p?.autoUpdate === 'boolean') prefs.autoUpdate = p.autoUpdate;
  if (typeof p?.autoRestart === 'boolean') prefs.autoRestart = p.autoRestart;
  savePrefs(); refreshTray();
  return { ...prefs };
});

// ---------------------------------------------------------------- démarrage
app.whenReady().then(async () => {
  // DNS sécurisé (DoH) avec repli sur le DNS du système : évite qu'un routeur qui met en cache une mauvaise réponse bloque le site.
  try {
    app.configureHostResolver({
      enableBuiltInResolver: true,
      secureDnsMode: 'automatic',
      secureDnsServers: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
    });
  } catch {}
  // Micro autorisé uniquement pour le site JARVIS.
  const ok = (wc) => (wc?.getURL?.() || '').startsWith(ORIGIN);
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' && ok(wc)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && ok(wc));

  // Démarrage automatique avec Windows, en arrière-plan (modifiable dans le menu de l'icône).
  applyLoginItem();

  if (LOCAL) startChild('server', 'server/index.js');
  setTimeout(() => startChild('agent', 'agent/index.js'), LOCAL ? 1200 : 0);
  buildTray();
  if (LOCAL) {
    try { await waitForServer(); } catch (e) { dialog.showErrorBox('JARVIS', e.message); quitting = true; return app.quit(); }
  }
  // Le micro doit rester actif en arrière-plan : la fenêtre est créée même si elle reste masquée.
  createWindow();
  // Lancé par Windows au démarrage (--hidden) : rien ne s'affiche, JARVIS écoute en arrière-plan.
  if (!process.argv.includes('--hidden')) {
    // Ouverture : animation sur chaque écran, puis la fenêtre apparaît (elle se charge pendant l'animation)
    const ready = new Promise((r) => win.once('ready-to-show', r));
    Promise.all([prefs.splash !== false ? showSplash() : Promise.resolve(), ready]).then(() => { if (!win.isDestroyed()) { win.show(); win.focus(); } });
  }
  // Raccourci global : couper / réactiver le micro.
  try { globalShortcut.register('CommandOrControl+Alt+J', toggleMic); } catch {}
  // Après une installation ou une mise à jour : les applis du PC sont détectées et connectées automatiquement ; on l'annonce.
  let balloon = null;
  tray?.on('balloon-click', () => { if (balloon === 'apps') { showWindow(); try { win.webContents.send('jarvis:open-settings', 'apps'); } catch {} } balloon = null; });
  if (prefs.appsSeenVersion !== APP_VERSION) {
    setTimeout(async () => {
      try {
        const st = await accountCall('apps-status', { force: true });
        prefs.appsSeenVersion = APP_VERSION; savePrefs();
        const on = st.connectors.filter((c) => c.enabled);
        if (!on.length) return;
        balloon = 'apps';
        tray?.displayBalloon?.({ title: 'JARVIS — applications connectées', content: `${on.length} applis prêtes à être pilotées : ${on.slice(0, 4).map((c) => c.name).join(', ')}${on.length > 4 ? '…' : ''} (+ ${st.installed} applis à ouvrir). Clic pour gérer.`, iconType: 'info' });
      } catch {}
    }, 15000);
  }
  try { globalShortcut.register('CommandOrControl+Alt+H', toggleHands); } catch {} // mains : marche / arrêt (sécurité)

  if (updater) {
    // Démarrage réussi => la version téléchargée devient « confirmée » ; sinon elle sera abandonnée au 4e lancement raté.
    setTimeout(() => updater.confirm(), Number(process.env.JARVIS_UPDATE_CONFIRM_MS || 8000));
    // Recherche peu après le démarrage, puis toutes les 6 h.
    setTimeout(() => updater.check({ download: prefs.autoUpdate }), Number(process.env.JARVIS_UPDATE_FIRST_MS || 25000));
    setInterval(() => updater.check({ download: prefs.autoUpdate }), 6 * 3600 * 1000).unref();
  }
});

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; Object.values(children).forEach((c) => c.kill()); });
app.on('window-all-closed', () => {}); // reste actif dans la zone de notification
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });
