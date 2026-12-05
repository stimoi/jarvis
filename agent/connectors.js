// Connecteurs d'applications du PC : JARVIS détecte les applis installées (raccourcis du menu Démarrer, jeux Steam)
// et sait piloter les plus courantes (Spotify, Discord, navigateurs, VS Code, Steam, Explorateur, VLC, OBS, Office…).
// Tout se passe en local : aucun compte, aucune clé. Les connecteurs détectés sont activés automatiquement
// (désactivables dans l'appli : Réglages → Applications connectées).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DATA_DIR } from './config.js';

const FILE = path.join(DATA_DIR, 'connectors.json');
const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const START_DIRS = [
  path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
];
const SKIP = /(uninstall|désinstaller|desinstaller|read ?me|lisez|help|aide|documentation|website|site web|release notes|license|licence|manuel|support)/i;
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ---------------------------------------------------------------- détection
let cache = null;
/** Raccourcis du menu Démarrer : [{ name, path }]. */
function startMenuApps() {
  const out = [];
  const walk = (dir, depth) => {
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (/\.(lnk|url)$/i.test(e.name)) {
        const name = e.name.replace(/\.(lnk|url)$/i, '');
        if (!SKIP.test(name)) out.push({ name, path: p });
      }
    }
  };
  for (const d of START_DIRS) walk(d, 0);
  const seen = new Set();
  return out.filter((a) => { const k = norm(a.name); if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Dossier de Steam (registre, sinon emplacement par défaut). */
function steamDir() {
  if (process.env.JARVIS_STEAM_DIR) return process.env.JARVIS_STEAM_DIR; // tests
  try {
    const r = spawnSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(r.stdout || '');
    if (m && fs.existsSync(m[1].trim())) return path.normalize(m[1].trim());
  } catch {}
  const def = 'C:\\Program Files (x86)\\Steam';
  return fs.existsSync(def) ? def : '';
}
/** Jeux Steam installés : [{ appid, name }]. */
export function steamGames(dir = steamDir()) {
  if (!dir) return [];
  const libs = new Set([path.join(dir, 'steamapps')]);
  try {
    const vdf = fs.readFileSync(path.join(dir, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(path.join(m[1].replace(/\\\\/g, '\\'), 'steamapps'));
  } catch {}
  const games = [];
  for (const lib of libs) {
    let files = [];
    try { files = fs.readdirSync(lib).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
    for (const f of files) {
      try {
        const acf = fs.readFileSync(path.join(lib, f), 'utf8');
        const appid = /"appid"\s+"(\d+)"/.exec(acf)?.[1]; const name = /"name"\s+"([^"]+)"/.exec(acf)?.[1];
        if (appid && name && !/redistributable|steamworks common/i.test(name)) games.push({ appid, name });
      } catch {}
    }
  }
  return games.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Jeux et applis Epic Games installés (manifestes du lanceur) : [{ name, appName, ns, id }]. */
export function epicGames(dir = process.env.JARVIS_EPIC_DIR || path.join(process.env.ProgramData || 'C:\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.item')); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!j.bIsApplication || j.bIsIncompleteInstall || !j.DisplayName || !j.AppName) continue; // moteurs, plugins, installations en cours : ignorés
      out.push({ name: j.DisplayName, appName: j.AppName, ns: j.CatalogNamespace || '', id: j.CatalogItemId || '' });
    } catch {}
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}
const epicUri = (g) => `com.epicgames.launcher://apps/${encodeURIComponent(`${g.ns}:${g.id}:${g.appName}`)}?action=launch&silent=true`;

// ---------------------------------------------------------------- catalogue
const find = (apps, re) => apps.find((a) => re.test(a.name));
const firstExisting = (...p) => p.find((x) => x && fs.existsSync(x)) || '';
const BROWSER = {
  chrome: { exe: () => firstExisting(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'Google\\Chrome\\Application\\chrome.exe'), path.join(LOCAL, 'Google\\Chrome\\Application\\chrome.exe')), priv: '--incognito' },
  edge: { exe: () => firstExisting(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'), path.join(process.env.ProgramFiles || '', 'Microsoft\\Edge\\Application\\msedge.exe')), priv: '--inprivate' },
  firefox: { exe: () => firstExisting(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mozilla Firefox\\firefox.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'Mozilla Firefox\\firefox.exe')), priv: '-private-window' },
  brave: { exe: () => firstExisting(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'), path.join(LOCAL, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')), priv: '--incognito' },
};
const FOLDERS = { documents: 'Documents', téléchargements: 'Downloads', telechargements: 'Downloads', downloads: 'Downloads', bureau: 'Desktop', desktop: 'Desktop', images: 'Pictures', photos: 'Pictures', musique: 'Music', vidéos: 'Videos', videos: 'Videos' };

/**
 * Connecteurs connus. `detect(apps)` -> raccourci / chemin trouvé (ou null) ; `actions` : nom -> description (pour JARVIS).
 * L'exécution est dans `run` ci-dessous.
 */
export const CATALOG = [
  { id: 'spotify', name: 'Spotify', icon: '🎵', detect: (apps) => find(apps, /^spotify$/i) || (fs.existsSync(path.join(APPDATA, 'Spotify', 'Spotify.exe')) && { path: path.join(APPDATA, 'Spotify', 'Spotify.exe') }),
    actions: { open: 'ouvrir', play_pause: 'lecture / pause', next: 'piste suivante', previous: 'piste précédente', search: 'chercher (arg : titre, artiste…)' } },
  { id: 'discord', name: 'Discord', icon: '💬', detect: (apps) => find(apps, /^discord$/i),
    actions: { open: 'ouvrir', mute: 'couper / réactiver son micro (Ctrl+Maj+M)', deafen: 'mode sourdine (Ctrl+Maj+D)' } },
  { id: 'chrome', name: 'Google Chrome', icon: '🌐', detect: (apps) => (BROWSER.chrome.exe() ? { path: BROWSER.chrome.exe() } : find(apps, /google chrome/i)),
    actions: { open: 'ouvrir', open_url: 'ouvrir une adresse (arg : https://…)', private: 'navigation privée (arg : adresse facultative)' } },
  { id: 'edge', name: 'Microsoft Edge', icon: '🌐', detect: () => (BROWSER.edge.exe() ? { path: BROWSER.edge.exe() } : null),
    actions: { open: 'ouvrir', open_url: 'ouvrir une adresse (arg : https://…)', private: 'navigation InPrivate (arg : adresse facultative)' } },
  { id: 'firefox', name: 'Firefox', icon: '🦊', detect: () => (BROWSER.firefox.exe() ? { path: BROWSER.firefox.exe() } : null),
    actions: { open: 'ouvrir', open_url: 'ouvrir une adresse (arg : https://…)', private: 'navigation privée (arg : adresse facultative)' } },
  { id: 'brave', name: 'Brave', icon: '🦁', detect: () => (BROWSER.brave.exe() ? { path: BROWSER.brave.exe() } : null),
    actions: { open: 'ouvrir', open_url: 'ouvrir une adresse (arg : https://…)', private: 'navigation privée (arg : adresse facultative)' } },
  { id: 'vscode', name: 'Visual Studio Code', icon: '🧑‍💻', detect: (apps) => { const p = path.join(LOCAL, 'Programs', 'Microsoft VS Code', 'Code.exe'); return fs.existsSync(p) ? { path: p } : find(apps, /visual studio code/i); },
    actions: { open: 'ouvrir', open_path: 'ouvrir un dossier ou un fichier (arg : chemin)' } },
  { id: 'steam', name: 'Steam', icon: '🎮', detect: () => { const d = steamDir(); return d && fs.existsSync(path.join(d, 'steam.exe')) ? { path: path.join(d, 'steam.exe') } : null; },
    actions: { open: 'ouvrir', list_games: 'lister les jeux installés', play: 'lancer un jeu (arg : nom du jeu)', library: 'ouvrir la bibliothèque' } },
  { id: 'epic', name: 'Epic Games', icon: '🕹️', detect: (apps) => find(apps, /^epic games launcher$/i) || (epicGames().length ? { path: 'com.epicgames.launcher://store' } : null),
    actions: { open: 'ouvrir le lanceur', list_games: 'lister les jeux installés', play: 'lancer un jeu (arg : nom du jeu, ex. Fortnite)', library: 'ouvrir la bibliothèque' } },
  { id: 'explorer', name: 'Explorateur de fichiers', icon: '📁', detect: () => ({ path: 'explorer.exe' }),
    actions: { open: 'ouvrir', open_folder: 'ouvrir un dossier (arg : documents, téléchargements, bureau, images, musique, vidéos, ou un chemin)' } },
  { id: 'vlc', name: 'VLC', icon: '🎬', detect: (apps) => find(apps, /^vlc media player$/i),
    actions: { open: 'ouvrir', play: 'lire un fichier ou une adresse (arg)' } },
  { id: 'obs', name: 'OBS Studio', icon: '🎥', detect: (apps) => find(apps, /^obs studio/i), actions: { open: 'ouvrir' } },
  { id: 'word', name: 'Word', icon: '📝', detect: (apps) => find(apps, /^word$/i), actions: { open: 'ouvrir', open_path: 'ouvrir un document (arg : chemin)' } },
  { id: 'excel', name: 'Excel', icon: '📊', detect: (apps) => find(apps, /^excel$/i), actions: { open: 'ouvrir', open_path: 'ouvrir un classeur (arg : chemin)' } },
  { id: 'powerpoint', name: 'PowerPoint', icon: '📽️', detect: (apps) => find(apps, /^powerpoint$/i), actions: { open: 'ouvrir', open_path: 'ouvrir une présentation (arg : chemin)' } },
  { id: 'notepad', name: 'Bloc-notes', icon: '🗒️', detect: () => ({ path: 'notepad.exe' }), actions: { open: 'ouvrir', open_path: 'ouvrir un fichier texte (arg : chemin)' } },
];
const BY_ID = Object.fromEntries(CATALOG.map((c) => [c.id, c]));

function readSettings() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(s, null, 2)); }

/** Analyse le PC (résultat mis en cache 5 min) : connecteurs détectés, applis installées, jeux Steam. */
export function scan(force = false) {
  if (cache && !force && Date.now() - cache.at < 300000) return cache;
  const apps = startMenuApps();
  const settings = readSettings();
  const connectors = CATALOG.map((c) => {
    let hit = null;
    try { hit = c.detect(apps) || null; } catch {}
    return { id: c.id, name: c.name, icon: c.icon, detected: !!hit, target: hit?.path || '', enabled: !!hit && settings.disabled?.[c.id] !== true, actions: c.actions };
  });
  cache = { at: Date.now(), apps, connectors, games: steamGames(), epic: epicGames() };
  return cache;
}
export function setEnabled(id, enabled) {
  if (!BY_ID[id]) throw new Error('Connecteur inconnu.');
  const s = readSettings();
  s.disabled = { ...(s.disabled || {}), [id]: !enabled };
  writeSettings(s);
  if (cache) cache.connectors = cache.connectors.map((c) => (c.id === id ? { ...c, enabled: c.detected && enabled } : c));
  return status();
}
/** Résumé pour l'appli (réglages) : sans les chemins. */
export function status(force = false) {
  const s = scan(force);
  return { connectors: s.connectors.map(({ target, ...c }) => c), installed: s.apps.length, games: s.games.length + s.epic.length };
}

// ---------------------------------------------------------------- exécution
function launch(file, args = []) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
}
/** Ouvre un raccourci, une adresse spéciale (spotify:, steam://) ou un dossier via l'Explorateur (sans interpréteur de commandes). */
const shellOpen = (target) => launch('explorer.exe', [target]);
const httpUrl = (u) => { const x = new URL(String(u)); if (!/^https?:$/.test(x.protocol)) throw new Error('Seules les adresses http(s) sont autorisées.'); return x.href; };
const existingPath = (p) => {
  const full = path.resolve(String(p || '').replace(/^~(?=$|[\\/])/, HOME));
  if (!p || !fs.existsSync(full)) throw new Error(`Chemin introuvable : ${p}`);
  return full;
};
const fuzzy = (list, q, key = 'name') => {
  const n = norm(q);
  if (!n) return null;
  return list.find((x) => norm(x[key]) === n) || list.find((x) => norm(x[key]).startsWith(n)) || list.find((x) => norm(x[key]).includes(n))
    || list.find((x) => n.split(' ').every((w) => norm(x[key]).includes(w))) || null;
};

/**
 * Exécute une action. `keys(k)` et `focus(title)` sont fournis par l'agent (touches / fenêtre au premier plan).
 * Renvoie un texte pour JARVIS.
 */
export async function run({ app, action = 'open', arg = '' }, { keys, focus } = {}) {
  const s = scan();
  const c = s.connectors.find((x) => x.id === String(app).toLowerCase()) || s.connectors.find((x) => norm(x.name) === norm(app));
  if (c) {
    if (!c.detected) throw new Error(`${c.name} n'est pas installé sur ce PC.`);
    if (!c.enabled) throw new Error(`Le connecteur ${c.name} est désactivé (Réglages → Applications connectées).`);
    if (!c.actions[action]) throw new Error(`Action inconnue pour ${c.name}. Possibles : ${Object.keys(c.actions).join(', ')}.`);
    const target = c.target;
    // raccourci (.lnk/.url) ou adresse d'appli (com.epicgames.launcher://…) : ouverts par Windows ; sinon exécutable
    const open = () => (/\.(lnk|url)$/i.test(target) || /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? shellOpen(target) : launch(target));
    switch (`${c.id}:${action}`) {
      case 'spotify:play_pause': await keys('playpause'); return 'Lecture / pause.';
      case 'spotify:next': await keys('nexttrack'); return 'Piste suivante.';
      case 'spotify:previous': await keys('prevtrack'); return 'Piste précédente.';
      case 'spotify:search': if (!arg) throw new Error('Que faut-il chercher ?'); shellOpen(`spotify:search:${encodeURIComponent(arg)}`); return `Recherche « ${arg} » dans Spotify.`;
      case 'discord:mute': await focus('Discord'); await keys('ctrl+shift+m'); return 'Micro Discord basculé.';
      case 'discord:deafen': await focus('Discord'); await keys('ctrl+shift+d'); return 'Sourdine Discord basculée.';
      case 'steam:list_games': return s.games.length ? `Jeux installés : ${s.games.map((g) => g.name).slice(0, 60).join(', ')}.` : 'Aucun jeu Steam trouvé.';
      case 'steam:play': {
        const g = fuzzy(s.games, arg);
        if (!g) throw new Error(`Jeu introuvable : « ${arg} ».`);
        shellOpen(`steam://rungameid/${g.appid}`); return `Lancement de ${g.name}.`;
      }
      case 'steam:library': shellOpen('steam://nav/games'); return 'Bibliothèque Steam ouverte.';
      case 'epic:list_games': return s.epic.length ? `Jeux Epic installés : ${s.epic.map((g) => g.name).join(', ')}.` : 'Aucun jeu Epic Games trouvé.';
      case 'epic:play': {
        const g = fuzzy(s.epic, arg);
        if (!g) throw new Error(`Jeu Epic introuvable : « ${arg} ».`);
        shellOpen(epicUri(g)); return `Lancement de ${g.name} (Epic Games).`;
      }
      case 'epic:library': shellOpen('com.epicgames.launcher://store/library'); return 'Bibliothèque Epic ouverte.';
      case 'explorer:open_folder': {
        const k = norm(arg);
        const known = Object.entries(FOLDERS).find(([n]) => norm(n) === k);
        const dir = known ? path.join(HOME, known[1]) : existingPath(arg);
        launch('explorer.exe', [dir]); return `Dossier ouvert : ${known ? known[0] : dir}.`;
      }
      case 'vlc:play': {
        const t = /^https?:/i.test(arg) ? httpUrl(arg) : existingPath(arg);
        const exe = firstExisting(path.join(process.env.ProgramFiles || 'C:\Program Files', 'VideoLAN\VLC\vlc.exe'), path.join(process.env['ProgramFiles(x86)'] || '', 'VideoLAN\VLC\vlc.exe'));
        if (exe) launch(exe, [t]); else shellOpen(t);
        return 'Lecture dans VLC.';
      }
      default: break;
    }
    if (['chrome', 'edge', 'firefox', 'brave'].includes(c.id) && action !== 'open') {
      const exe = BROWSER[c.id].exe() || target;
      const url = arg ? httpUrl(arg) : '';
      launch(exe, action === 'private' ? [BROWSER[c.id].priv, ...(url ? [url] : [])] : [url || 'about:blank']);
      return action === 'private' ? 'Navigation privée ouverte.' : `Adresse ouverte dans ${c.name}.`;
    }
    if (action === 'open_path') { const p = existingPath(arg); if (/\.(lnk|url)$/i.test(target)) shellOpen(p); else launch(target, [p]); return `Ouvert dans ${c.name} : ${path.basename(p)}.`; }
    open();
    return `${c.name} ouvert.`;
  }
  // N'importe quelle autre appli installée (raccourci du menu Démarrer), ou un jeu Steam
  const a = fuzzy(s.apps, app);
  if (a) {
    if (action !== 'open') throw new Error(`Pour ${a.name}, seule l'action « open » est disponible.`);
    shellOpen(a.path); return `${a.name} ouvert.`;
  }
  const g = fuzzy(s.games, app);
  if (g) { shellOpen(`steam://rungameid/${g.appid}`); return `Lancement de ${g.name} (Steam).`; }
  const eg = fuzzy(s.epic, app);
  if (eg) { shellOpen(epicUri(eg)); return `Lancement de ${eg.name} (Epic Games).`; }
  throw new Error(`Application introuvable : « ${app} ». Utilise apps_list pour voir les applis du PC.`);
}

/** Liste pour JARVIS : connecteurs actifs et leurs actions, puis les applis installées (filtrées par `q`). */
export function list({ q = '' } = {}) {
  const s = scan();
  const on = s.connectors.filter((c) => c.enabled);
  const lines = on.map((c) => `- ${c.id} (${c.name}) : ${Object.entries(c.actions).map(([k, v]) => `${k} = ${v}`).join(' ; ')}`);
  const n = norm(q);
  const apps = (n ? s.apps.filter((a) => norm(a.name).includes(n)) : s.apps).map((a) => a.name);
  const games = (n ? s.games.filter((g) => norm(g.name).includes(n)) : s.games).map((g) => g.name);
  const epic = (n ? s.epic.filter((g) => norm(g.name).includes(n)) : s.epic).map((g) => g.name);
  return `Connecteurs actifs :\n${lines.join('\n') || '(aucun)'}\n\nAutres applis installées (action « open ») : ${apps.slice(0, 80).join(', ') || '(aucune)'}${apps.length > 80 ? ` … (+${apps.length - 80})` : ''}`
    + (games.length ? `\nJeux Steam : ${games.slice(0, 60).join(', ')}` : '')
    + (epic.length ? `\nJeux Epic Games : ${epic.join(', ')}` : '');
}
