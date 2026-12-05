// Test d'intégration J.A.R.V.I.S. <-> Avenox Account avec les DEUX vrais Workers (Miniflare) :
// connexion Avenox + liaison, permissions appliquées outil par outil (faux fournisseur IA + faux PC),
// connecteur signé (appareils, dissociation, historique), retrait d'une permission, révocation totale.
// Usage : node scripts/test-avenox.js   (AVENOX_ACCOUNT_DIR = dossier apps/account, défaut D:/avenox earn/apps/account)
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const accountDir = process.env.AVENOX_ACCOUNT_DIR || 'D:/avenox earn/apps/account';
if (!fs.existsSync(path.join(accountDir, 'src/index.ts'))) {
  console.log(`Avenox Account introuvable (${accountDir}) : test ignoré. Définis AVENOX_ACCOUNT_DIR.`);
  process.exit(0);
}

const ACC = 'https://account.avenox.test';
const JV = 'https://jarvis.avenox.test';
const LINK_SECRET = randomBytes(32).toString('base64url');
const CLIENT_SECRET = randomBytes(32).toString('base64url');
const SETUP = 'SETUP-TEST';
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); console.log(`  ✔ ${name}`); } catch (e) { failures++; console.log(`  ✘ ${name}\n      ${e.stack?.split('\n').slice(0, 3).join('\n      ')}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Routeur sortant : chaque Worker joint l'autre par son nom d'hôte ; ai.test = faux fournisseur IA.
const ROUTER = `
const ai = [];
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.hostname === 'account.avenox.test') return env.ACCOUNT.fetch(req);
    if (u.hostname === 'jarvis.avenox.test') return env.JARVIS.fetch(req);
    if (u.hostname === 'ai.test') {
      if (u.pathname === '/__calls') return Response.json(ai);
      const body = await req.json();
      ai.push({ tools: (body.tools || []).map((t) => t.function.name) });
      const last = body.messages[body.messages.length - 1];
      const reply = (content, tool_calls) => Response.json({ choices: [{ message: { role: 'assistant', content, tool_calls } }] });
      if (last.role === 'tool') return reply('Résultat : ' + String(last.content).slice(0, 200));
      const m = /^outil (\\w+)/.exec(String(last.content));
      if (m) return reply(null, [{ id: 'call_' + Math.random().toString(36).slice(2, 8), type: 'function', function: { name: m[1], arguments: m[1] === 'open_app' ? '{"name":"notepad"}' : '{"path":"C:/x"}' } }]);
      return reply('Bonjour.');
    }
    return new Response('hors test', { status: 599 });
  }
};`;

const bundle = async (entry, external = []) => (await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'neutral', write: false, external: ['node:*', ...external], mainFields: ['module', 'main'], conditions: ['workerd', 'worker', 'import'], logLevel: 'error' })).outputFiles[0].text;

const { privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const mf = new Miniflare(convertV4MiniflareOptions({
  workers: [
    {
      name: 'router', modules: true, script: ROUTER, compatibilityDate: '2025-09-01',
      serviceBindings: { ACCOUNT: 'account', JARVIS: 'jarvis' },
    },
    {
      name: 'account', modules: true, script: await bundle(path.join(accountDir, 'src/index.ts')), compatibilityDate: '2026-11-01', compatibilityFlags: ['nodejs_compat'],
      d1Databases: { DB: 'acc' }, outboundService: 'router',
      bindings: { ISSUER: ACC, SECRET_KEY: randomBytes(32).toString('hex'), SIGNING_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', privateKey)), EMAIL_PROVIDER: 'log', EMAIL_FROM: 'Avenox <no-reply@avenox.test>', JARVIS_API_URL: JV, JARVIS_LINK_SECRET: LINK_SECRET },
    },
    {
      name: 'jarvis', modules: true, script: await bundle(path.join(root, 'cloud/src/index.js'), ['cloudflare:workers']), compatibilityDate: '2025-09-01',
      d1Databases: { DB: 'jv' }, outboundService: 'router',
      durableObjects: { HUB: { className: 'UserHub', useSQLite: true } },
      bindings: {
        JWT_SECRET: 'jwt-test-secret-0123456789', SESSION_SECRET: 'session-test', SETUP_CODE: SETUP, AI_API_KEY: 'gsk_test', AI_BASE_URL: 'https://ai.test',
        AVENOX_ISSUER: ACC, AVENOX_CLIENT_ID: 'jarvis', AVENOX_REDIRECT_URI: `${JV}/auth/avenox/callback`, AVENOX_CLIENT_SECRET: CLIENT_SECRET, JARVIS_LINK_SECRET: LINK_SECRET,
      },
    },
  ],
}));

async function runSql(dbName, sql) {
  const db = await mf.getD1Database('DB', dbName);
  for (const stmt of sql.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  return db;
}
const accDb = await runSql('account', fs.readdirSync(path.join(accountDir, 'migrations')).filter((f) => f.endsWith('.sql')).sort().map((f) => fs.readFileSync(path.join(accountDir, 'migrations', f), 'utf8')).join(';\n'));
const jvDb = await runSql('jarvis', fs.readFileSync(path.join(root, 'cloud/schema.sql'), 'utf8'));
const ALL = 'openid profile offline_access jarvis:voice jarvis:apps jarvis:files.read jarvis:files.write jarvis:system jarvis:commands jarvis:remote jarvis:dashboard jarvis:messages';
await accDb.prepare('INSERT INTO clients (id, name, url, redirect_uris, post_logout_redirect_uris, secret_hash, first_party, allowed_scopes, created_at) VALUES (?,?,?,?,?,?,1,?,?)')
  .bind('jarvis', 'Avenox Jarvis', JV, JSON.stringify([`${JV}/auth/avenox/callback`]), '[]', createHash('sha256').update(`client:${CLIENT_SECRET}`).digest('base64url'), ALL, Date.now()).run();

/** Navigateur : cookies par hôte, redirections manuelles. */
class Browser {
  jars = new Map();
  async fetch(url, init = {}) {
    const host = new URL(url).host;
    const jar = this.jars.get(host) || new Map();
    this.jars.set(host, jar);
    const headers = new Headers(init.headers);
    if (jar.size) headers.set('Cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    headers.set('CF-Connecting-IP', '203.0.113.7');
    headers.set('User-Agent', 'Mozilla/5.0 Chrome/140.0');
    const res = await mf.dispatchFetch(url, { ...init, headers, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      if (/max-age=0/i.test(sc)) jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return res;
  }
  async post(url, fields, from) {
    const html = await (await this.fetch(from)).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
    return this.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(url).origin }, body: new URLSearchParams({ csrf, ...fields }) });
  }
  /** Suit la connexion Avenox jusqu'au retour sur la page /auth/ de J.A.R.V.I.S. ; accepte le consentement si demandé. */
  async avenoxFlow(startQuery = '') {
    let r = await this.fetch(`${JV}/auth/avenox/start${startQuery}`);
    let consent = false;
    for (let i = 0; i < 6; i++) {
      if (r.status === 200) {
        const html = await r.text();
        assert.ok(html.includes('/authorize/consent'), 'page de consentement attendue');
        consent = true;
        const f = {};
        for (const m of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)) f[m[1]] = m[2].replace(/&amp;/g, '&');
        r = await this.fetch(`${ACC}/authorize/consent`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: ACC }, body: new URLSearchParams({ ...f, decision: 'allow' }) });
        continue;
      }
      const loc = new URL(r.headers.get('Location'), r.url || JV);
      if (loc.host === 'jarvis.avenox.test' && loc.pathname === '/auth/') return { params: loc.searchParams, consent };
      r = await this.fetch(loc.toString());
    }
    throw new Error('connexion Avenox inachevée');
  }
}
const jv = async (p, token, init = {}) => {
  const r = await mf.dispatchFetch(JV + p, { ...init, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) } });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
function socket(token) {
  return mf.dispatchFetch(`${JV}/ws`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `jarvis.v1, ${token}` } }).then((res) => {
    const ws = res.webSocket;
    assert.ok(ws, `WebSocket refusée (${res.status})`);
    ws.accept();
    ws.inbox = [];
    ws.addEventListener('message', (e) => { if (typeof e.data === 'string' && e.data !== 'pong') ws.inbox.push(JSON.parse(e.data)); });
    ws.addEventListener('close', () => { ws.closed = true; });
    return ws;
  });
}
async function waitFor(fn, what, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(50); }
  throw new Error(`délai dépassé : ${what}`);
}

console.log('\nJ.A.R.V.I.S. <-> Avenox Account\n');
const b = new Browser();
const email = `jarvis${Date.now()}@test.fr`;
let pwToken, devToken, devId, sub;

await step('compte Avenox et compte J.A.R.V.I.S. (mot de passe) créés', async () => {
  const r = await b.post(`${ACC}/inscription`, { email, password: 'correct horse battery', password2: 'correct horse battery', name: 'Tony', terms: 'on' }, `${ACC}/inscription`);
  assert.equal(r.status, 302);
  sub = (await accDb.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()).id;
  const reg = await jv('/api/register', null, { method: 'POST', body: JSON.stringify({ username: 'tony', password: 'motdepasse1', invite: SETUP }) });
  assert.equal(reg.status, 200, JSON.stringify(reg.json));
  pwToken = reg.json.token;
  assert.equal((await jv('/api/config')).json.avenox, true);
  assert.equal((await jv('/api/avenox-link', pwToken)).json.linked, false);
  assert.equal((await b.fetch(`${ACC}/jarvis`).then((x) => x.text())).includes('Non configuré'), true);
});

await step('connexion Avenox (consentement explicite) puis liaison par mot de passe', async () => {
  const { params, consent } = await b.avenoxFlow(`?scope=${encodeURIComponent('jarvis:apps jarvis:dashboard jarvis:remote')}`);
  assert.equal(consent, true);
  assert.equal(params.get('avenox'), 'link');
  const ticket = params.get('ticket');
  const bad = await jv('/api/login', null, { method: 'POST', body: JSON.stringify({ username: 'tony', password: 'faux-mdp-123', avenoxTicket: ticket }) });
  assert.equal(bad.status, 401);
  const ok = await jv('/api/login', null, { method: 'POST', body: JSON.stringify({ username: 'tony', password: 'motdepasse1', avenoxTicket: ticket }) });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  // Ticket à usage unique.
  assert.equal((await jv('/api/login', null, { method: 'POST', body: JSON.stringify({ username: 'tony', password: 'motdepasse1', avenoxTicket: ticket }) })).status, 409);
  const st = (await jv('/api/avenox-link', pwToken)).json;
  assert.deepEqual([st.linked, st.status, st.scopes.sort()], [true, 'active', ['jarvis:apps', 'jarvis:dashboard', 'jarvis:remote']]);
  const link = await jvDb.prepare('SELECT sub, refresh_enc FROM avenox_links').first();
  assert.equal(link.sub, sub);
  assert.ok(link.refresh_enc && !link.refresh_enc.startsWith('cs_'), 'jeton de renouvellement chiffré');
});

await step('reconnexion Avenox : compte relié, session J.A.R.V.I.S. directe sans consentement', async () => {
  const { params, consent } = await b.avenoxFlow(`?scope=${encodeURIComponent('jarvis:apps jarvis:dashboard jarvis:remote')}`);
  assert.equal(consent, false);
  assert.equal(params.get('avenox'), 'login');
  const r = await jv('/api/auth/avenox/redeem', null, { method: 'POST', body: JSON.stringify({ ticket: params.get('ticket') }) });
  assert.equal(r.status, 200);
  assert.equal((await jv('/api/me', r.json.token)).json.user.username, 'tony');
  assert.equal((await jv('/api/auth/avenox/redeem', null, { method: 'POST', body: JSON.stringify({ ticket: params.get('ticket') }) })).status, 400);
  globalThis.avxToken = r.json.token;
});

let agent, client;
await step('outils limités aux permissions accordées (modèle + double contrôle serveur)', async () => {
  const d = await jv('/api/devices', pwToken, { method: 'POST', body: JSON.stringify({ name: 'PC Bureau' }) });
  devId = d.json.id; devToken = d.json.token;
  agent = await socket(devToken);
  agent.send(JSON.stringify({ type: 'hello', info: { name: 'PC Bureau', os: 'test' } }));
  agent.addEventListener('message', (e) => {
    const m = typeof e.data === 'string' && e.data !== 'pong' ? JSON.parse(e.data) : null;
    if (m?.type === 'tool_call') agent.send(JSON.stringify({ type: 'tool_result', callId: m.callId, ok: true, text: `fait : ${m.name}` }));
  });
  client = await socket(pwToken);
  await waitFor(() => client.inbox.find((m) => m.type === 'state' && m.agents.length), 'PC connecté');
  client.send(JSON.stringify({ type: 'chat', text: 'outil delete_path', cid: 'c1' }));
  const denied = await waitFor(() => client.inbox.find((m) => m.type === 'tool_result' && m.name === 'delete_path'), 'refus delete_path');
  assert.equal(denied.ok, false);
  assert.equal(agent.inbox.some((m) => m.type === 'tool_call' && m.name === 'delete_path'), false, "l'outil n'a jamais atteint le PC");
  await waitFor(() => client.inbox.find((m) => m.type === 'status' && m.state === 'idle' && m.origin === 'c1'), 'fin c1');
  client.send(JSON.stringify({ type: 'chat', text: 'outil open_app', cid: 'c2' }));
  const okRes = await waitFor(() => client.inbox.find((m) => m.type === 'tool_result' && m.name === 'open_app'), 'open_app');
  assert.equal(okRes.ok, true);
  assert.ok(agent.inbox.some((m) => m.type === 'tool_call' && m.name === 'open_app'));
  const calls = await (await mf.dispatchFetch('https://ai.test/__calls')).json();
  const tools = calls[calls.length - 1].tools;
  assert.ok(tools.includes('open_app') && tools.includes('get_system_info'));
  for (const t of ['delete_path', 'run_command', 'write_file', 'keyboard_type', 'mail_send']) assert.ok(!tools.includes(t), `${t} ne doit pas être proposé au modèle`);
  // Voix non accordée.
  assert.equal((await jv('/api/tts', pwToken, { method: 'POST', body: JSON.stringify({ text: 'test' }) })).status, 403);
});

await step('Avenox Account : appareils et historique via le connecteur signé', async () => {
  const html = await b.fetch(`${ACC}/jarvis`).then((x) => x.text());
  assert.ok(html.includes('Connecté'));
  assert.ok(html.includes('PC Bureau'));
  assert.ok(html.includes('En ligne'));
  assert.ok(html.includes('Action « delete_path » refusée'), 'historique J.A.R.V.I.S. affiché');
  assert.ok(html.includes('Action « open_app » exécutée'));
});

await step('connecteur : signature, horloge et compte non relié vérifiés', async () => {
  const ts = String(Math.floor(Date.now() / 1000));
  assert.equal((await mf.dispatchFetch(`${JV}/api/avenox/devices?sub=${sub}`, { headers: { 'X-Avenox-Timestamp': ts, 'X-Avenox-Signature': 'a'.repeat(64) } })).status, 401);
  assert.equal((await mf.dispatchFetch(`${JV}/api/avenox/devices?sub=${sub}`)).status, 401);
  const sign = async (t, p) => {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(LINK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const empty = createHash('sha256').update('').digest('hex');
    return Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}\nGET\n${p}\n${empty}`))).toString('hex');
  };
  const old = String(Math.floor(Date.now() / 1000) - 900);
  assert.equal((await mf.dispatchFetch(`${JV}/api/avenox/devices?sub=${sub}`, { headers: { 'X-Avenox-Timestamp': old, 'X-Avenox-Signature': await sign(old, `/api/avenox/devices?sub=${sub}`) } })).status, 401);
  const r = await mf.dispatchFetch(`${JV}/api/avenox/devices?sub=inconnu`, { headers: { 'X-Avenox-Timestamp': ts, 'X-Avenox-Signature': await sign(ts, '/api/avenox/devices?sub=inconnu') } });
  assert.equal(r.status, 404);
  assert.equal(r.headers.get('X-Avenox-Reason'), 'not_linked');
});

await step('retrait d’une permission depuis Avenox : effet immédiat dans J.A.R.V.I.S.', async () => {
  const r = await b.post(`${ACC}/jarvis/permissions/retirer`, { scope: 'jarvis:apps' }, `${ACC}/jarvis`);
  assert.equal(r.headers.get('Location'), '/jarvis?msg=scope#permissions');
  const st = await waitFor(async () => { const s = (await jv('/api/avenox-link', pwToken)).json; return s.status === 'reauth' && s; }, 'retrait reçu');
  assert.deepEqual(st.scopes.sort(), ['jarvis:dashboard', 'jarvis:remote']);
  client.inbox.length = 0;
  client.send(JSON.stringify({ type: 'chat', text: 'outil open_app', cid: 'c3' }));
  const res = await waitFor(() => client.inbox.find((m) => m.type === 'tool_result' && m.name === 'open_app'), 'open_app refusé');
  assert.equal(res.ok, false);
});

await step('dissociation d’un PC depuis Avenox Account', async () => {
  const r = await b.post(`${ACC}/jarvis/appareils/dissocier`, { device: devId }, `${ACC}/jarvis`);
  assert.equal(r.headers.get('Location'), '/jarvis?msg=device#appareils');
  assert.equal((await jv('/api/devices', pwToken)).json.devices.length, 0);
  await waitFor(() => agent.closed, 'PC déconnecté');
  assert.equal((await mf.dispatchFetch(`${JV}/ws`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `jarvis.v1, ${devToken}` } })).status, 401);
});

await step('révocation totale : session Avenox fermée, plus aucune permission', async () => {
  assert.equal((await jv('/api/me', globalThis.avxToken)).status, 200);
  const r = await b.post(`${ACC}/jarvis/revoquer`, {}, `${ACC}/jarvis`);
  assert.equal(r.headers.get('Location'), '/jarvis?msg=revoked');
  await waitFor(async () => (await jv('/api/me', globalThis.avxToken)).status === 401, 'session Avenox refusée');
  const st = (await jv('/api/avenox-link', pwToken)).json;
  assert.deepEqual([st.status, st.scopes], ['revoked', []]);
  assert.ok((await b.fetch(`${ACC}/jarvis`).then((x) => x.text())).includes('Déconnecté'));
});

for (const ws of [agent, client]) try { ws?.close(); } catch {}
await mf.dispose();
console.log(failures ? `\n${failures} échec(s)\n` : '\nTout est vert.\n');
process.exit(failures ? 1 : 0);
