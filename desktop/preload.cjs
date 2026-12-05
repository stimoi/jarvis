const { contextBridge, ipcRenderer } = require('electron');

// API minimale exposée à l'interface web uniquement quand elle tourne dans l'appli de bureau.
contextBridge.exposeInMainWorld('jarvisDesktop', {
  hostname: () => ipcRenderer.invoke('jarvis:hostname'),
  agentConfigured: () => ipcRenderer.invoke('jarvis:agent-configured'),
  agentInfo: () => ipcRenderer.invoke('jarvis:agent-info'),
  onRevoked: (cb) => { ipcRenderer.on('jarvis:revoked', () => cb()); },
  // Fenêtre affichée seulement quand on appelle JARVIS : 'wake' (on l'appelle), 'done' (échange fini), 'mic-on' / 'mic-off'
  voiceEvent: (kind) => ipcRenderer.send('jarvis:voice', String(kind)),
  onToggleMic: (cb) => { ipcRenderer.on('jarvis:toggle-mic', () => cb()); },
  onOpenSettings: (cb) => { ipcRenderer.on('jarvis:open-settings', (_e, s) => cb(String(s))); },
  onGesture: (cb) => { ipcRenderer.on('jarvis:gesture', (_e, a) => cb(String(a))); }, // geste -> « écoute » / « tais-toi »
  // Contrôle du PC avec les mains (webcam) : la vidéo est analysée dans l'appli, rien n'est envoyé sur Internet.
  hands: {
    tuto: () => ipcRenderer.invoke('jarvis:hands', 'tuto'),
    config: () => ipcRenderer.invoke('jarvis:hands', 'config'),
    start: () => ipcRenderer.invoke('jarvis:hands', 'start'),
    stop: () => ipcRenderer.invoke('jarvis:hands', 'stop'),
    toggle: () => ipcRenderer.invoke('jarvis:hands', 'toggle'),
    state: () => ipcRenderer.invoke('jarvis:hands', 'state'),
    onState: (cb) => { ipcRenderer.on('jarvis:hands-state', (_e, s) => cb(s)); },
    // utilisés par la fenêtre caméra elle-même
    ready: () => ipcRenderer.send('jarvis:hands-evt', 'ready'),
    error: (msg) => ipcRenderer.send('jarvis:hands-evt', 'error', String(msg)),
    notify: (kind) => ipcRenderer.send('jarvis:hands-evt', String(kind)),
    input: (ev) => ipcRenderer.send('jarvis:hands-input', ev),
    onStop: (cb) => { ipcRenderer.on('jarvis:hands-stop', () => cb()); },
  },
  connectAgent: (cfg) => ipcRenderer.invoke('jarvis:connect-agent', cfg),
  getAutonomy: () => ipcRenderer.invoke('jarvis:get-autonomy'),
  setAutonomy: (v) => ipcRenderer.invoke('jarvis:set-autonomy', v),
  appInfo: () => ipcRenderer.invoke('jarvis:app-info'),
  // Boîte mail et messageries (identifiants chiffrés sur ce PC, jamais envoyés au site)
  accounts: (op, args) => ipcRenderer.invoke('jarvis:acct', op, args),
  // Mises à jour à distance (version signée, téléchargée puis installée au redémarrage)
  update: {
    state: () => ipcRenderer.invoke('jarvis:update-state'),
    check: () => ipcRenderer.invoke('jarvis:update-check'),
    install: () => ipcRenderer.invoke('jarvis:update-install'),
    prefs: () => ipcRenderer.invoke('jarvis:update-prefs'),
    setPrefs: (p) => ipcRenderer.invoke('jarvis:update-set-prefs', p),
    onState: (cb) => {
      const h = (_e, s) => cb(s);
      ipcRenderer.on('jarvis:update-state', h);
      return () => ipcRenderer.removeListener('jarvis:update-state', h);
    },
  },
});
