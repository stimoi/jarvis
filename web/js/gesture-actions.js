// Catalogue des gestes détectés et des actions qu'on peut leur associer (configurable dans /hands/, onglet « Gestes »).
// La liste des raccourcis clavier est recopiée dans desktop/main.cjs (liste blanche) : scripts/test-gestures.js vérifie qu'elles concordent.

/** Gestes reconnus. type : 'press' (pincement : appui/relâché), 'hold' (pose tenue), 'swipe' (mouvement), 'move' (mouvement continu). */
export const GESTURES = [
  { id: 'pinch_index', type: 'press', icon: '🤏', label: 'Pincer pouce + index', how: 'Bout du pouce contre bout de l’index, autres doigts ouverts.' },
  { id: 'pinch_middle', type: 'press', icon: '🖕', label: 'Pincer pouce + majeur', how: 'Bout du pouce contre bout du majeur.' },
  { id: 'pinch_ring', type: 'press', icon: '💍', label: 'Pincer pouce + annulaire', how: 'Bout du pouce contre bout de l’annulaire.' },
  { id: 'pinch_pinky', type: 'press', icon: '🤙', label: 'Pincer pouce + auriculaire', how: 'Bout du pouce contre bout du petit doigt.' },
  { id: 'fist', type: 'hold', icon: '✊', label: 'Poing fermé (1 s)', how: 'Les 4 doigts repliés, tenus 1 seconde.' },
  { id: 'thumb_up', type: 'hold', icon: '👍', label: 'Pouce levé', how: 'Poing fermé, pouce vers le haut.' },
  { id: 'thumb_down', type: 'hold', icon: '👎', label: 'Pouce baissé', how: 'Poing fermé, pouce vers le bas.' },
  { id: 'point', type: 'hold', icon: '☝️', label: 'Index levé seul', how: 'Seul l’index tendu.' },
  { id: 'rock', type: 'hold', icon: '🤘', label: 'Cornes (index + auriculaire)', how: 'Index et petit doigt tendus, majeur et annulaire repliés.' },
  { id: 'shaka', type: 'hold', icon: '🤙', label: 'Shaka (pouce + auriculaire)', how: 'Pouce et petit doigt écartés, les autres repliés.' },
  { id: 'pinky', type: 'hold', icon: '🫰', label: 'Auriculaire levé seul', how: 'Seul le petit doigt tendu.' },
  { id: 'three_left', type: 'swipe', icon: '👈', label: '3 doigts → balayer à gauche', how: 'Index, majeur, annulaire levés ; bouge la main vers la gauche.' },
  { id: 'three_right', type: 'swipe', icon: '👉', label: '3 doigts → balayer à droite', how: 'Pareil, vers la droite.' },
  { id: 'three_up', type: 'swipe', icon: '👆', label: '3 doigts → balayer vers le haut', how: 'Pareil, vers le haut.' },
  { id: 'three_down', type: 'swipe', icon: '👇', label: '3 doigts → balayer vers le bas', how: 'Pareil, vers le bas.' },
  { id: 'push', type: 'swipe', icon: '🫸', label: 'Pousser la main ouverte vers l’écran', how: 'Main ouverte, avance-la vite vers la caméra.' },
  { id: 'pull', type: 'swipe', icon: '🫷', label: 'Tirer la main ouverte vers soi', how: 'Main ouverte, recule-la vite.' },
  { id: 'v_move', type: 'move', icon: '✌️', label: '« V » + monter / descendre', how: 'Index et majeur levés, monte ou descends la main.' },
];

/** Actions. keys : raccourci envoyé au PC ; mouse : bouton ; jarvis : commande de l'appli ; repeat : répétée tant que la pose est tenue. */
export const ACTIONS = [
  { id: 'none', group: '—', label: 'Rien' },
  // souris
  { id: 'click', group: 'Souris', label: 'Clic gauche (maintenir = glisser)', mouse: 'l' },
  { id: 'right', group: 'Souris', label: 'Clic droit', mouse: 'r' },
  { id: 'middle', group: 'Souris', label: 'Clic molette', mouse: 'm' },
  { id: 'double', group: 'Souris', label: 'Double-clic', mouse: 'l', double: true },
  // continu (« V » + mouvement)
  { id: 'scroll', group: 'Mouvement', label: 'Défiler', continuous: true, only: 'move' },
  { id: 'volume', group: 'Mouvement', label: 'Régler le volume', continuous: true, only: 'move' },
  { id: 'zoom', group: 'Mouvement', label: 'Zoomer / dézoomer', continuous: true, only: 'move' },
  // navigation
  { id: 'back', group: 'Navigation', label: 'Page précédente', keys: 'alt+left' },
  { id: 'forward', group: 'Navigation', label: 'Page suivante', keys: 'alt+right' },
  { id: 'refresh', group: 'Navigation', label: 'Actualiser', keys: 'f5' },
  { id: 'tab_next', group: 'Navigation', label: 'Onglet suivant', keys: 'ctrl+tab' },
  { id: 'tab_prev', group: 'Navigation', label: 'Onglet précédent', keys: 'ctrl+shift+tab' },
  { id: 'new_tab', group: 'Navigation', label: 'Nouvel onglet', keys: 'ctrl+t' },
  { id: 'close_tab', group: 'Navigation', label: 'Fermer l’onglet', keys: 'ctrl+w' },
  { id: 'reopen_tab', group: 'Navigation', label: 'Rouvrir l’onglet fermé', keys: 'ctrl+shift+t' },
  { id: 'page_up', group: 'Navigation', label: 'Page haut', keys: 'pageup' },
  { id: 'page_down', group: 'Navigation', label: 'Page bas', keys: 'pagedown' },
  { id: 'home', group: 'Navigation', label: 'Début', keys: 'home' },
  { id: 'end', group: 'Navigation', label: 'Fin', keys: 'end' },
  { id: 'zoom_in', group: 'Navigation', label: 'Zoom +', keys: 'ctrl+=', repeat: true },
  { id: 'zoom_out', group: 'Navigation', label: 'Zoom −', keys: 'ctrl+-', repeat: true },
  { id: 'zoom_reset', group: 'Navigation', label: 'Zoom 100 %', keys: 'ctrl+0' },
  { id: 'fullscreen', group: 'Navigation', label: 'Plein écran', keys: 'f11' },
  // fenêtres
  { id: 'alt_tab', group: 'Fenêtres', label: 'Fenêtre suivante (Alt+Tab)', keys: 'alt+tab' },
  { id: 'task_view', group: 'Fenêtres', label: 'Vue des tâches', keys: 'win+tab' },
  { id: 'desktop', group: 'Fenêtres', label: 'Afficher le bureau', keys: 'win+d' },
  { id: 'maximize', group: 'Fenêtres', label: 'Agrandir la fenêtre', keys: 'win+up' },
  { id: 'minimize', group: 'Fenêtres', label: 'Réduire la fenêtre', keys: 'win+down' },
  { id: 'snap_left', group: 'Fenêtres', label: 'Fenêtre à gauche', keys: 'win+left' },
  { id: 'snap_right', group: 'Fenêtres', label: 'Fenêtre à droite', keys: 'win+right' },
  { id: 'close_window', group: 'Fenêtres', label: '⚠ Fermer la fenêtre (Alt+F4)', keys: 'alt+f4' },
  // touches
  { id: 'enter', group: 'Touches', label: 'Entrée', keys: 'enter' },
  { id: 'escape', group: 'Touches', label: 'Échap', keys: 'escape' },
  { id: 'space', group: 'Touches', label: 'Espace', keys: 'space' },
  { id: 'copy', group: 'Touches', label: 'Copier', keys: 'ctrl+c' },
  { id: 'paste', group: 'Touches', label: 'Coller', keys: 'ctrl+v' },
  { id: 'cut', group: 'Touches', label: 'Couper', keys: 'ctrl+x' },
  { id: 'undo', group: 'Touches', label: 'Annuler', keys: 'ctrl+z' },
  { id: 'redo', group: 'Touches', label: 'Rétablir', keys: 'ctrl+y' },
  { id: 'select_all', group: 'Touches', label: 'Tout sélectionner', keys: 'ctrl+a' },
  { id: 'save', group: 'Touches', label: 'Enregistrer', keys: 'ctrl+s' },
  { id: 'screenshot', group: 'Touches', label: 'Capture d’écran (outil Windows)', keys: 'win+shift+s' },
  // multimédia
  { id: 'playpause', group: 'Multimédia', label: 'Lecture / pause', keys: 'playpause' },
  { id: 'next_track', group: 'Multimédia', label: 'Piste suivante', keys: 'nexttrack' },
  { id: 'prev_track', group: 'Multimédia', label: 'Piste précédente', keys: 'prevtrack' },
  { id: 'volume_up', group: 'Multimédia', label: 'Volume +', keys: 'volumeup', repeat: true },
  { id: 'volume_down', group: 'Multimédia', label: 'Volume −', keys: 'volumedown', repeat: true },
  { id: 'mute', group: 'Multimédia', label: 'Couper le son', keys: 'volumemute' },
  // JARVIS
  { id: 'jarvis_listen', group: 'JARVIS', label: 'Écouter une demande (comme « Jarvis »)', jarvis: 'listen' },
  { id: 'jarvis_show', group: 'JARVIS', label: 'Afficher JARVIS', jarvis: 'show' },
  { id: 'jarvis_hide', group: 'JARVIS', label: 'Cacher JARVIS', jarvis: 'hide' },
  { id: 'jarvis_mute', group: 'JARVIS', label: 'Faire taire JARVIS', jarvis: 'mute' },
  { id: 'mic_toggle', group: 'JARVIS', label: 'Couper / réactiver le micro', jarvis: 'mic' },
  { id: 'pause', group: 'Contrôle', label: 'Pause / reprise des gestes', special: 'pause' },
  { id: 'hands_stop', group: 'Contrôle', label: 'Arrêter le contrôle par les mains', special: 'stop' },
];
export const ACTION = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

/** Gestes à deux mains (« reliées ») : détectés quand les deux mains sont visibles. */
export const GESTURES_BOTH = [
  { id: 'both_pinch', type: 'move', icon: '🤏🤏', label: 'Pincer des deux mains + écarter / rapprocher', how: 'Pince pouce + index des deux mains, puis écarte ou rapproche les mains.' },
  { id: 'both_fist', type: 'hold', icon: '✊✊', label: 'Deux poings fermés (1 s)', how: 'Les deux mains en poing, tenues 1 seconde.' },
  { id: 'both_thumbs_up', type: 'hold', icon: '👍👍', label: 'Deux pouces levés', how: 'Les deux pouces vers le haut.' },
  { id: 'both_palms', type: 'hold', icon: '🙌', label: 'Deux mains ouvertes (1 s)', how: 'Les deux paumes face à la caméra, tenues 1 seconde.' },
  { id: 'both_point', type: 'hold', icon: '☝️☝️', label: 'Deux index levés', how: 'Un index levé sur chaque main.' },
];

export const DEFAULT_MAP = {
  pinch_index: 'click', pinch_middle: 'right', pinch_ring: 'double', pinch_pinky: 'none',
  fist: 'pause', thumb_up: 'volume_up', thumb_down: 'volume_down', point: 'none', rock: 'playpause', shaka: 'jarvis_listen', pinky: 'none',
  three_left: 'back', three_right: 'forward', three_up: 'task_view', three_down: 'none', push: 'none', pull: 'none',
  v_move: 'scroll',
};

/** Deuxième main (sans curseur : elle agit là où est le curseur de la main principale, comme sur un Meta Quest). */
export const DEFAULT_MAP2 = {
  pinch_index: 'click', pinch_middle: 'right', pinch_ring: 'none', pinch_pinky: 'none',
  fist: 'none', thumb_up: 'next_track', thumb_down: 'prev_track', point: 'none', rock: 'none', shaka: 'none', pinky: 'none',
  three_left: 'tab_prev', three_right: 'tab_next', three_up: 'none', three_down: 'none', push: 'none', pull: 'none',
  v_move: 'volume',
};
export const DEFAULT_BOTH = { both_pinch: 'zoom', both_fist: 'hands_stop', both_thumbs_up: 'none', both_palms: 'none', both_point: 'jarvis_listen' };

/** Réglages de sensibilité par défaut (curseurs de l'onglet « Réglages »). */
export const DEFAULT_OPTS = { zoneSize: 0.64, smoothing: 1.2, pinch: 0.34, holdMs: 600, mirror: true, scrollGain: 40, twoHands: true, primary: 'right' };

/** Actions proposées pour un geste (les mouvements continus seulement pour « V + mouvement »). */
export function actionsFor(g) {
  const type = typeof g === 'string' ? [...GESTURES, ...GESTURES_BOTH].find((x) => x.id === g)?.type : g.type;
  // « Pause / reprise » seulement sur une pose ou un pincement : un balayage ne serait plus détecté une fois en pause
  return ACTIONS.filter((a) => (type === 'move' ? a.continuous || a.id === 'none' : !a.continuous && !(type === 'swipe' && a.id === 'pause')));
}

/** Configuration enregistrée (localStorage partagé entre les fenêtres de l'appli). */
export function loadConfig(storage = globalThis.localStorage) {
  let saved = {};
  try { saved = JSON.parse(storage?.getItem('jv-gestures') || '{}') || {}; } catch {}
  const clean = (defaults, given) => {
    const m = { ...defaults };
    for (const [g, a] of Object.entries(given || {})) if (g in defaults && ACTION[a] && actionsFor(g).some((x) => x.id === a)) m[g] = a;
    return m;
  };
  const map = clean(DEFAULT_MAP, saved.map);
  const map2 = clean(DEFAULT_MAP2, saved.map2);
  const both = clean(DEFAULT_BOTH, saved.both);
  const opts = { ...DEFAULT_OPTS, ...(saved.opts || {}) };
  opts.zoneSize = Math.min(0.9, Math.max(0.3, Number(opts.zoneSize) || DEFAULT_OPTS.zoneSize));
  opts.smoothing = Math.min(4, Math.max(0.3, Number(opts.smoothing) || DEFAULT_OPTS.smoothing));
  opts.pinch = Math.min(0.5, Math.max(0.2, Number(opts.pinch) || DEFAULT_OPTS.pinch));
  opts.holdMs = Math.min(2000, Math.max(250, Number(opts.holdMs) || DEFAULT_OPTS.holdMs));
  opts.scrollGain = Math.min(120, Math.max(10, Number(opts.scrollGain) || DEFAULT_OPTS.scrollGain));
  opts.mirror = opts.mirror !== false;
  opts.twoHands = opts.twoHands !== false;
  opts.primary = opts.primary === 'left' ? 'left' : 'right';
  return { map, map2, both, opts };
}
export function saveConfig(cfg, storage = globalThis.localStorage) {
  try { storage?.setItem('jv-gestures', JSON.stringify({ map: cfg.map, map2: cfg.map2, both: cfg.both, opts: cfg.opts })); } catch {}
}
