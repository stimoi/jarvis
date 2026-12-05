// Intégration Avenox Account (account.avenox.fr) :
//  - « Se connecter avec Avenox » (OpenID Connect, code + PKCE S256, client confidentiel `jarvis`),
//    vérification de l'id_token ES256 (JWKS), liaison au compte J.A.R.V.I.S. existant ;
//  - permissions jarvis:* accordées par l'utilisateur, appliquées outil par outil (cerveau, écran à
//    distance, voix, tableau de bord) et revérifiées par introspection ;
//  - connecteur signé HMAC appelé par Avenox Account : appareils, dissociation, révocation, historique.
// Un compte J.A.R.V.I.S. non relié à Avenox garde son fonctionnement d'origine (validations de agent/safety.js).
import { b64u, randomToken, sha256hex, signToken, verifyToken, json } from './util.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const DAY = 86400000;
const CHECK_EVERY = 5 * 60 * 1000; // revérification du consentement (introspection)
const REAUTH_GRACE = DAY; // permissions conservées 24 h après un retrait signalé, le temps de se reconnecter
const TICKET_TTL = 10 * 60 * 1000;

/** Permissions J.A.R.V.I.S. (mêmes noms que le catalogue d'Avenox Account) et outils qu'elles ouvrent. */
export const SCOPE_TOOLS = {
  'jarvis:commands': ['run_command', 'kill_process', 'power'],
  'jarvis:files.read': ['read_file', 'list_dir', 'search_files', 'view_image', 'open_path'],
  'jarvis:files.write': ['write_file', 'delete_path', 'move_path', 'copy_path', 'make_dir'],
  'jarvis:apps': ['open_app', 'open_url', 'list_windows', 'focus_window', 'apps_list', 'app_do', 'obs'],
  'jarvis:system': ['screen_read', 'screenshot', 'mouse_click', 'mouse_move', 'mouse_scroll', 'keyboard_type', 'key_press', 'clipboard_read', 'clipboard_write', 'set_volume', 'media_control', 'notify'],
  'jarvis:dashboard': ['get_system_info', 'list_processes'],
  'jarvis:messages': ['mail_list', 'mail_read', 'mail_send', 'send_message', 'gmail_list', 'gmail_read', 'gmail_send', 'gcal_list', 'gcal_create'],
  // Services Avenox (outils avenox_* exécutés par le Worker avec le jeton d'accès Avenox de l'utilisateur, cf. avenox-tools.js).
  'drive:read': ['avenox_drive_list', 'avenox_drive_read', 'avenox_drive_quota'],
  'drive:write': ['avenox_drive_save'],
  'account:read': ['avenox_account'],
  'earn:read': ['avenox_earn'],
  'host:read': ['avenox_host'],
};
export const JARVIS_SCOPES = [...Object.keys(SCOPE_TOOLS).filter((s) => s.startsWith('jarvis:')), 'jarvis:voice', 'jarvis:remote'];
/** Permissions sur les autres services Avenox : utilisables seulement par un compte relié (jeton Avenox). */
export const SERVICE_SCOPES = Object.keys(SCOPE_TOOLS).filter((s) => !s.startsWith('jarvis:'));
export const ALL_SCOPES = [...JARVIS_SCOPES, ...SERVICE_SCOPES];
const keepScopes = (s) => String(s || '').split(' ').filter((x) => ALL_SCOPES.includes(x)).join(' ');
const TOOL_SCOPE = Object.fromEntries(Object.entries(SCOPE_TOOLS).flatMap(([s, tools]) => tools.map((t) => [t, s])));
/** Permission exigée par un outil (null = outil interne sans accès au PC : mémoire, météo, recherche web, attente). */
export const scopeForTool = (name) => TOOL_SCOPE[name] || null;
/** Outil utilisable ? Compte non relié (scopes null) : tout sauf les services Avenox, qui exigent un jeton Avenox. */
export function toolAllowed(name, scopes) {
  const s = scopeForTool(name);
  if (!s) return true;
  if (scopes === null || scopes === undefined) return !SERVICE_SCOPES.includes(s);
  return scopes.has(s);
}
const SCOPE_LABEL = {
  'jarvis:voice': 'voix', 'jarvis:apps': 'applications', 'jarvis:files.read': 'lecture de fichiers', 'jarvis:files.write': 'modification de fichiers',
  'jarvis:system': 'contrôle du PC', 'jarvis:commands': 'commandes', 'jarvis:remote': 'écran à distance', 'jarvis:dashboard': 'tableau de bord', 'jarvis:messages': 'e-mails et messages',
  'drive:read': 'lecture de ton Avenox Drive', 'drive:write': 'enregistrement dans ton Avenox Drive', 'account:read': 'compte et Avenox+',
  'earn:read': 'soldes Avenox Earn', 'host:read': 'serveurs Avenox Host',
};
export const scopeLabel = (s) => SCOPE_LABEL[s] || s;

const issuer = (env) => String(env.AVENOX_ISSUER || 'https://account.avenox.fr').replace(/\/+$/, '');
const clientId = (env) => env.AVENOX_CLIENT_ID || 'jarvis';
const redirectUri = (env) => env.AVENOX_REDIRECT_URI || 'https://jarvis.avenox.fr/auth/avenox/callback';
export const avenoxReady = (env) => !!(env.AVENOX_CLIENT_SECRET && env.JWT_SECRET);
const basicAuth = (env) => `Basic ${btoa(`${encodeURIComponent(clientId(env))}:${encodeURIComponent(env.AVENOX_CLIENT_SECRET)}`)}`;

// ---------------------------------------------------------------- chiffrement du jeton de renouvellement
async function aesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`jarvis-avenox-rt:${env.JWT_SECRET}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(text)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64u.encode(out);
}
async function unseal(env, blob) {
  const b = b64u.decode(blob);
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, await aesKey(env), b.slice(12)));
}

// ---------------------------------------------------------------- journal (visible dans Avenox Account)
export async function logEvent(env, userId, kind, label, device = null) {
  try {
    await env.DB.prepare('INSERT INTO avenox_events (user_id, kind, label, device, created_at) VALUES (?,?,?,?,?)')
      .bind(userId, kind, String(label).slice(0, 140), device ? String(device).slice(0, 60) : null, Date.now()).run();
    if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM avenox_events WHERE user_id = ? AND id NOT IN (SELECT id FROM avenox_events WHERE user_id = ? ORDER BY id DESC LIMIT 200)').bind(userId, userId).run();
  } catch (e) {
    console.error('avenox log', e);
  }
}
export const linkOf = (env, userId) => env.DB.prepare('SELECT * FROM avenox_links WHERE user_id = ?').bind(userId).first();

// ---------------------------------------------------------------- permissions effectives
/**
 * null : compte non relié (pas de restriction Avenox). Sinon l'ensemble des permissions jarvis:* en vigueur.
 * Le consentement est revérifié auprès d'Avenox Account toutes les 5 minutes (introspection du jeton de
 * renouvellement) ; un retrait signalé par Avenox s'applique immédiatement (voir handleConnector).
 */
export async function effectiveScopes(env, userId) {
  const link = await linkOf(env, userId);
  if (!link) return null;
  if (link.status === 'revoked') return new Set();
  if (link.status === 'reauth') return Date.now() - link.checked_at < REAUTH_GRACE ? new Set(link.scope.split(' ').filter(Boolean)) : new Set();
  if (Date.now() - link.checked_at > CHECK_EVERY && link.refresh_enc && avenoxReady(env)) {
    try {
      const r = await fetch(`${issuer(env)}/introspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth(env) },
        body: new URLSearchParams({ token: await unseal(env, link.refresh_enc) }),
        signal: AbortSignal.timeout(4000),
      });
      if (r.ok) {
        const j = await r.json();
        if (j.active && j.sub === link.sub) {
          const scope = keepScopes(j.scope);
          await env.DB.prepare('UPDATE avenox_links SET scope = ?, checked_at = ? WHERE user_id = ?').bind(scope, Date.now(), userId).run();
          return new Set(scope.split(' ').filter(Boolean));
        }
        // Jeton de renouvellement remplacé entre-temps (rotation par le hub) : rien n'est révoqué.
        const now = await linkOf(env, userId);
        if (now && now.refresh_enc !== link.refresh_enc) return new Set(now.status === 'revoked' ? [] : now.scope.split(' ').filter(Boolean));
        // Accès révoqué ou expiré côté Avenox : plus aucune permission jusqu'à la reconnexion.
        await revokeLocal(env, userId);
        await logEvent(env, userId, 'access_lost', 'Accès Avenox expiré ou révoqué : permissions retirées');
        return new Set();
      }
    } catch (e) {
      console.error('avenox introspect', e); // Avenox injoignable : on garde la dernière vérification
    }
  }
  return new Set(link.scope.split(' ').filter(Boolean));
}

async function revokeLocal(env, userId) {
  await env.DB.prepare("UPDATE avenox_links SET status = 'revoked', scope = '', refresh_enc = NULL, revoked_at = ?, checked_at = ? WHERE user_id = ?").bind(Date.now(), Date.now(), userId).run();
  dropAccessToken(userId);
}

// ---------------------------------------------------------------- jeton d'accès (appels aux services Avenox)
// Utilisé UNIQUEMENT dans le Durable Object de l'utilisateur (un seul exemplaire) : la rotation du jeton de
// renouvellement n'est jamais faite en parallèle (sinon Avenox y verrait une réutilisation et révoquerait tout).
const tokens = new Map(); // userId -> { token, exp }
const inflight = new Map(); // userId -> Promise<string>
export const dropAccessToken = (userId) => tokens.delete(Number(userId));

export class AvenoxAccessError extends Error {}

/** Jeton d'accès Avenox valide (10 min), renouvelé avec le jeton de renouvellement chiffré en base. */
export function accessToken(env, userId) {
  userId = Number(userId);
  const hit = tokens.get(userId);
  if (hit && hit.exp > Date.now() + 30000) return Promise.resolve(hit.token);
  if (!inflight.has(userId)) inflight.set(userId, refreshAccess(env, userId).finally(() => inflight.delete(userId)));
  return inflight.get(userId);
}

async function refreshAccess(env, userId) {
  const link = await linkOf(env, userId);
  if (!link) throw new AvenoxAccessError("J.A.R.V.I.S. n'est pas relié à un compte Avenox (Réglages › Compte Avenox).");
  if (link.status !== 'active' || !link.refresh_enc) throw new AvenoxAccessError('Accès Avenox à renouveler : Réglages › Compte Avenox › Se reconnecter avec Avenox.');
  if (!avenoxReady(env)) throw new AvenoxAccessError('Connexion Avenox indisponible sur ce serveur.');
  let r;
  try {
    r = await fetch(`${issuer(env)}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth(env) },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: await unseal(env, link.refresh_enc) }),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw new AvenoxAccessError('Avenox Account est injoignable pour le moment.');
  }
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) {
    if (t.error === 'invalid_grant') {
      await revokeLocal(env, userId);
      await logEvent(env, userId, 'access_lost', 'Accès Avenox expiré ou révoqué : permissions retirées');
      throw new AvenoxAccessError('Accès Avenox expiré ou révoqué : reconnecte J.A.R.V.I.S. à Avenox (Réglages › Compte Avenox).');
    }
    throw new AvenoxAccessError(`Avenox Account a refusé le renouvellement (${t.error || r.status}).`);
  }
  // Nouveau jeton de renouvellement (rotation) : enregistré seulement si personne ne l'a changé entre-temps.
  const scope = keepScopes(t.scope || link.scope);
  await env.DB.prepare('UPDATE avenox_links SET refresh_enc = ?, scope = ?, checked_at = ? WHERE user_id = ? AND refresh_enc = ?')
    .bind(t.refresh_token ? await seal(env, t.refresh_token) : link.refresh_enc, scope, Date.now(), userId, link.refresh_enc).run();
  tokens.set(userId, { token: t.access_token, exp: Date.now() + Math.min(Number(t.expires_in) || 600, 3600) * 1000 });
  return t.access_token;
}

/** Vrai si la permission est accordée (ou si le compte n'est pas relié à Avenox). */
export async function allowed(env, userId, scope) {
  const s = await effectiveScopes(env, userId);
  return s === null || s.has(scope);
}

// ---------------------------------------------------------------- OpenID Connect
const COOKIE = '__Host-jv_avenox';

/** Début de connexion : `mode` = login (page de connexion) ; `scope` = permissions à redemander. */
export async function start(env, url) {
  if (!avenoxReady(env)) return Response.redirect(new URL('/auth/?avenox=unavailable', url).toString(), 302);
  const verifier = randomToken(32);
  const challenge = b64u.encode(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
  const state = randomToken(16);
  const nonce = randomToken(16);
  // Permissions demandées : celles conservées lors de la dernière liaison (?keep=1), sinon toutes.
  const want = (url.searchParams.get('scope') || '').split(' ').filter((s) => ALL_SCOPES.includes(s));
  const scope = ['openid', 'profile', 'offline_access', ...(want.length ? want : ALL_SCOPES)].join(' ');
  const cookie = await signToken({ kind: 'avstate', state, nonce, verifier }, env.JWT_SECRET, 600);
  const p = new URLSearchParams({ client_id: clientId(env), redirect_uri: redirectUri(env), response_type: 'code', scope, state, nonce, code_challenge: challenge, code_challenge_method: 'S256' });
  return new Response(null, {
    status: 302,
    headers: { Location: `${issuer(env)}/authorize?${p}`, 'Set-Cookie': `${COOKIE}=${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`, 'Cache-Control': 'no-store' },
  });
}

let jwksCache = null;
async function verifyIdToken(env, idToken, nonce) {
  const [h, p, s] = String(idToken).split('.');
  const header = JSON.parse(dec.decode(b64u.decode(h)));
  if (header.alg !== 'ES256') throw new Error('alg');
  if (!jwksCache || jwksCache.at < Date.now() - 3600000) jwksCache = { at: Date.now(), keys: (await (await fetch(`${issuer(env)}/jwks.json`)).json()).keys };
  const jwk = jwksCache.keys.find((k) => k.kid === header.kid) || jwksCache.keys[0];
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64u.decode(s), enc.encode(`${h}.${p}`)))) throw new Error('signature');
  const c = JSON.parse(dec.decode(b64u.decode(p)));
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== issuer(env) || !aud.includes(clientId(env)) || c.exp < Date.now() / 1000 || c.nonce !== nonce || typeof c.sub !== 'string') throw new Error('claims');
  return c;
}

const backTo = (url, q) => Response.redirect(new URL(`/auth/?${q}`, url).toString(), 302);
const clearCookie = (res) => {
  const r = new Response(res.body, res);
  r.headers.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
  return r;
};

/** Retour d'Avenox : échange du code, vérification, puis ticket à usage unique remis à la page de connexion. */
export async function callback(req, env, url) {
  const raw = (req.headers.get('Cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const st = raw ? await verifyToken(raw, env.JWT_SECRET) : null;
  if (url.searchParams.get('error')) return clearCookie(backTo(url, 'avenox=denied'));
  if (!st || st.kind !== 'avstate' || st.state !== url.searchParams.get('state') || url.searchParams.get('iss') !== issuer(env)) return clearCookie(backTo(url, 'avenox=error'));
  try {
    const r = await fetch(`${issuer(env)}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basicAuth(env) },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirectUri(env), code_verifier: st.verifier }),
    });
    const t = await r.json();
    if (!r.ok || !t.id_token) throw new Error(t.error || `token ${r.status}`);
    const claims = await verifyIdToken(env, t.id_token, st.nonce);
    const scope = keepScopes(t.scope);
    const link = await env.DB.prepare('SELECT user_id FROM avenox_links WHERE sub = ?').bind(claims.sub).first();
    const ticket = randomToken(24);
    await env.DB.prepare('INSERT INTO avenox_pending (ticket_hash, kind, sub, user_id, scope, refresh_enc, name, expires_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(await sha256hex(ticket), link ? 'login' : 'link', claims.sub, link?.user_id ?? null, scope, t.refresh_token ? await seal(env, t.refresh_token) : null, String(claims.name || '').slice(0, 60), Date.now() + TICKET_TTL).run();
    await env.DB.prepare('DELETE FROM avenox_pending WHERE expires_at < ?').bind(Date.now()).run();
    return clearCookie(backTo(url, `avenox=${link ? 'login' : 'link'}&ticket=${encodeURIComponent(ticket)}`));
  } catch (e) {
    console.error('avenox callback', e);
    return clearCookie(backTo(url, 'avenox=error'));
  }
}

async function takeTicket(env, ticket, kind) {
  const h = await sha256hex(String(ticket || ''));
  const row = await env.DB.prepare('SELECT * FROM avenox_pending WHERE ticket_hash = ? AND kind = ? AND expires_at > ?').bind(h, kind, Date.now()).first();
  if (row) await env.DB.prepare('DELETE FROM avenox_pending WHERE ticket_hash = ?').bind(h).run();
  return row;
}

/** Enregistre (ou met à jour) la liaison après une connexion Avenox réussie. */
async function saveLink(env, userId, p) {
  await env.DB.prepare(`INSERT INTO avenox_links (user_id, sub, scope, refresh_enc, status, linked_at, checked_at) VALUES (?,?,?,?, 'active', ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET scope = excluded.scope, refresh_enc = excluded.refresh_enc, status = 'active', checked_at = excluded.checked_at`)
    .bind(userId, p.sub, p.scope, p.refresh_enc, Date.now(), Date.now()).run();
  dropAccessToken(userId);
}

/** Connexion d'un compte déjà relié : le ticket donne une session J.A.R.V.I.S. (marquée « via Avenox »). */
export async function redeemLogin(env, ticket) {
  const p = await takeTicket(env, ticket, 'login');
  if (!p) return null;
  await saveLink(env, p.user_id, p);
  await logEvent(env, p.user_id, 'login', 'Connexion avec Avenox');
  return { userId: p.user_id, token: await signToken({ sub: p.user_id, kind: 'user', via: 'avenox', iat: Math.floor(Date.now() / 1000) }, env.JWT_SECRET) };
}

/** Liaison d'un compte J.A.R.V.I.S. (identifié par mot de passe ou créé sur invitation) à l'identité Avenox du ticket. */
export async function redeemLink(env, ticket, userId) {
  const p = await takeTicket(env, ticket, 'link');
  if (!p) return { error: 'Lien Avenox expiré : recommence « Se connecter avec Avenox ».' };
  if (await env.DB.prepare('SELECT 1 FROM avenox_links WHERE sub = ?').bind(p.sub).first()) return { error: 'Ce compte Avenox est déjà relié à un autre compte J.A.R.V.I.S.' };
  const existing = await linkOf(env, userId);
  if (existing && existing.sub !== p.sub) return { error: 'Ce compte J.A.R.V.I.S. est déjà relié à un autre compte Avenox.' };
  await saveLink(env, userId, p);
  await logEvent(env, userId, 'linked', 'Compte J.A.R.V.I.S. relié à Avenox');
  return { ok: true };
}

/** Rejette une session ouverte via Avenox après une révocation totale. */
export async function sessionRevoked(env, payload) {
  if (payload.via !== 'avenox') return false;
  const link = await linkOf(env, payload.sub);
  return !link || (link.revoked_at && (payload.iat || 0) * 1000 < link.revoked_at);
}

/** État de la liaison pour l'interface J.A.R.V.I.S. (aucun jeton exposé). */
export async function linkStatus(env, userId) {
  const link = await linkOf(env, userId);
  const scopes = link ? await effectiveScopes(env, userId) : null;
  return {
    available: avenoxReady(env),
    linked: !!link,
    status: link?.status || null,
    scopes: scopes ? [...scopes] : [],
    labels: scopes ? [...scopes].map(scopeLabel) : [],
    missing: link ? ALL_SCOPES.filter((s) => !scopes.has(s)).map((s) => ({ scope: s, label: scopeLabel(s) })) : [],
    accountUrl: `${issuer(env)}/jarvis`,
  };
}

// ---------------------------------------------------------------- connecteur signé (Avenox Account -> J.A.R.V.I.S.)
async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * Routes /api/avenox/* (serveur à serveur). Signature :
 * hex(HMAC-SHA256(JARVIS_LINK_SECRET, `${ts}\n${MÉTHODE}\n${chemin?requête}\n${sha256hex(corps)}`)), horloge ±300 s.
 */
export async function handleConnector(req, env, url, hub) {
  const secret = env.JARVIS_LINK_SECRET;
  if (!secret || secret.length < 32) return json({ error: 'connector_disabled' }, 503);
  const body = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
  const ts = req.headers.get('X-Avenox-Timestamp') || '';
  if (!/^\d{9,11}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return json({ error: 'bad_signature' }, 401);
  const expected = await hmacHex(secret, `${ts}\n${req.method}\n${url.pathname}${url.search}\n${await sha256hex(body)}`);
  if (!safeEqual(expected, req.headers.get('X-Avenox-Signature') || '')) return json({ error: 'bad_signature' }, 401);

  let input = {};
  if (body) {
    try { input = JSON.parse(body); } catch { return json({ error: 'invalid_request' }, 400); }
  }
  const sub = String(url.searchParams.get('sub') || input.sub || '');
  const link = sub ? await env.DB.prepare('SELECT * FROM avenox_links WHERE sub = ?').bind(sub).first() : null;
  if (!link) return json({ error: 'not_linked' }, 404, { 'X-Avenox-Reason': 'not_linked' });
  const userId = link.user_id;

  if (url.pathname === '/api/avenox/devices' && req.method === 'GET') {
    const online = new Set((await hub(userId).agentIds()) || []);
    const { results } = await env.DB.prepare('SELECT id, name, created_at, last_seen FROM devices WHERE user_id = ? ORDER BY created_at').bind(userId).all();
    return json({ devices: results.map((d) => ({ ...d, online: online.has(d.id) })) });
  }
  const dm = url.pathname.match(/^\/api\/avenox\/devices\/([\w-]{1,64})$/);
  if (dm && req.method === 'DELETE') {
    const dev = await env.DB.prepare('SELECT name FROM devices WHERE user_id = ? AND id = ?').bind(userId, dm[1]).first();
    if (!dev) return json({ ok: false });
    await env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND id = ?').bind(userId, dm[1]).run();
    await hub(userId).kick(dm[1]);
    await logEvent(env, userId, 'device_removed', 'PC dissocié depuis Avenox Account', dev.name);
    return json({ ok: true });
  }
  if (url.pathname === '/api/avenox/revoke' && req.method === 'POST') {
    if (input.all === true) {
      await env.DB.prepare("UPDATE avenox_links SET status = 'revoked', scope = '', refresh_enc = NULL, revoked_at = ?, checked_at = ? WHERE user_id = ?").bind(Date.now(), Date.now(), userId).run();
      await hub(userId).avenoxRevoked(null);
      await logEvent(env, userId, 'revoked', 'Accès Avenox révoqué : toutes les permissions retirées');
      return json({ ok: true });
    }
    const scope = String(input.scope || '');
    if (!ALL_SCOPES.includes(scope)) return json({ error: 'invalid_scope' }, 400);
    const next = link.scope.split(' ').filter((s) => s && s !== scope).join(' ');
    // Avenox a aussi révoqué le jeton de renouvellement : reconnexion demandée (permissions restantes gardées 24 h).
    await env.DB.prepare("UPDATE avenox_links SET scope = ?, refresh_enc = NULL, status = CASE WHEN status = 'revoked' THEN 'revoked' ELSE 'reauth' END, checked_at = ? WHERE user_id = ?").bind(next, Date.now(), userId).run();
    await hub(userId).avenoxRevoked(scope);
    await logEvent(env, userId, 'scope_revoked', `Permission « ${scopeLabel(scope)} » retirée depuis Avenox Account`);
    return json({ ok: true });
  }
  if (url.pathname === '/api/avenox/events' && req.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT kind, label, device, created_at FROM avenox_events WHERE user_id = ? ORDER BY id DESC LIMIT 100').bind(userId).all();
    return json({ events: results });
  }
  return json({ error: 'not_found' }, 404);
}
