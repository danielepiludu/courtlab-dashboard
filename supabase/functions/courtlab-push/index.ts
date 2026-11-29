// Courtlab · notifiche "Manda l'RPE" a fine allenamento (Supabase Edge Function "courtlab-push").
//
// File unico, da incollare in Supabase → Edge Functions → Deploy a new function → Via Editor,
// con nome "courtlab-push" e "Verify JWT" disattivato (la chiamano il pianificatore del database
// con una chiave interna e l'app con l'accesso dello staff: i controlli sono qui sotto).
//
// - GET: chiave pubblica per le notifiche (le chiavi si creano da sole la prima volta).
// - POST con l'intestazione x-cron-key (dal database ogni 30 secondi, solo se c'è qualcosa da mandare):
//   manda le notifiche degli allenamenti appena finiti.
// - POST {"action":"test"} con l'accesso dello staff: notifica di prova sui dispositivi dell'utente.
//
// Web Push standard (RFC 8291 cifratura aes128gcm, RFC 8292 VAPID) con WebCrypto: nessuna dipendenza.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

// ---------- utilità ----------
const enc = new TextEncoder();
/** byte su ArrayBuffer (richiesto da WebCrypto e fetch con il controllo dei tipi di Deno, vecchie e nuove versioni) */
const newBytes = (n: number) => new Uint8Array(new ArrayBuffer(n));
type Bytes = ReturnType<typeof newBytes>;
const utf8 = (s: string): Bytes => new Uint8Array(enc.encode(s));
export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(s: string): Bytes {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function concat(...parts: Uint8Array[]): Bytes {
  const out = newBytes(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

// ---------- chiavi VAPID ----------
export interface VapidKeys {
  /** chiave pubblica non compressa (65 byte) in base64url: è quella che usa il browser */
  publicKey: string;
  /** chiave privata in formato JWK */
  privateJwk: JsonWebKey;
}
export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: b64url(raw), privateJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } };
}

/** Intestazione Authorization VAPID per il servizio di notifiche dell'endpoint. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const key = await crypto.subtle.importKey('jwk', { ...keys.privateJwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

/** Cifratura del messaggio per il dispositivo (RFC 8291, un solo record aes128gcm). */
export async function encryptPayload(payload: string, p256dh: string, auth: string, salt: Bytes = crypto.getRandomValues(newBytes(16))): Promise<Bytes> {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  const local = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as EcdhKeyDeriveParams, local.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(utf8('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(utf8(payload), new Uint8Array([2])); // 2 = ultimo record
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  app_url?: string | null;
}
export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  url: string;
}

/** Manda una notifica; restituisce lo stato HTTP del servizio (201 = consegnata, 404/410 = dispositivo non più valido). */
export async function sendPush(sub: Subscription, msg: PushMessage, keys: VapidKeys, subject: string): Promise<number> {
  const body = await encryptPayload(JSON.stringify(msg), sub.p256dh, sub.auth);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuthorization(sub.endpoint, keys, subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body,
  });
  await res.body?.cancel();
  return res.status;
}

// ---------- database (con la chiave segreta del progetto, solo qui sul server) ----------
declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Response | Promise<Response>): void };

function env() {
  const url = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  let key = '';
  try {
    key = (JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>).default ?? '';
  } catch {
    /* formato inatteso */
  }
  key ||= Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!url || !key) throw new Error('Chiavi del progetto non disponibili nella funzione');
  return { url, key };
}

async function db<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { url, key } = env();
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=representation', ...(init.headers as Record<string, string>) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Database ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

interface Config {
  cron_key: string;
  vapid_public: string | null;
  vapid_private: JsonWebKey | null;
  function_url: string | null;
}

async function config(): Promise<{ keys: VapidKeys; cfg: Config }> {
  const rows = await db<Config[]>('push_config?id=eq.1&select=cron_key,vapid_public,vapid_private,function_url');
  if (!rows?.length) throw new Error('Tabella push_config vuota: riesegui schema.sql');
  let cfg = rows[0];
  const fnUrl = `${env().url}/functions/v1/courtlab-push`;
  if (!cfg.vapid_public || !cfg.vapid_private) {
    // prima volta: crea le chiavi (solo se nessun'altra chiamata le ha già create)
    const k = await generateVapidKeys();
    await db(`push_config?id=eq.1&vapid_public=is.null`, { method: 'PATCH', body: JSON.stringify({ vapid_public: k.publicKey, vapid_private: k.privateJwk, function_url: fnUrl }) });
    cfg = (await db<Config[]>('push_config?id=eq.1&select=cron_key,vapid_public,vapid_private,function_url'))[0];
  } else if (cfg.function_url !== fnUrl) {
    await db('push_config?id=eq.1', { method: 'PATCH', body: JSON.stringify({ function_url: fnUrl }) });
  }
  return { cfg, keys: { publicKey: cfg.vapid_public!, privateJwk: cfg.vapid_private! } };
}

const subjectOf = (sub: Subscription) => (sub.app_url && /^https:\/\//.test(sub.app_url) ? sub.app_url : 'https://courtlab.invalid/');

async function deliver(subs: Subscription[], msgOf: (s: Subscription) => PushMessage, keys: VapidKeys) {
  const results = await Promise.all(
    subs.map(async (s) => {
      try {
        const status = await sendPush(s, msgOf(s), keys, subjectOf(s));
        // dispositivo disattivato o app disinstallata: si toglie
        if (status === 404 || status === 410) await db(`push_subscriptions?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' });
        return status;
      } catch (e) {
        console.error('invio', e);
        return 0;
      }
    }),
  );
  return { sent: results.filter((s) => s >= 200 && s < 300).length, statuses: results };
}

interface Due {
  owner: string;
  event_id: string;
  grp: string;
  start_hm: string;
  end_hm: string;
  venue: string | null;
}

async function sendDue(keys: VapidKeys) {
  const due = (await db<Due[]>('rpc/push_claim', { method: 'POST', body: '{}' })) ?? [];
  if (!due.length) return { events: 0, sent: 0 };
  const owners = [...new Set(due.map((d) => d.owner))];
  const subs = await db<(Subscription & { owner: string })[]>(`push_subscriptions?owner=in.(${owners.join(',')})&select=owner,endpoint,p256dh,auth,app_url`);
  let sent = 0;
  for (const d of due) {
    const mine = subs.filter((s) => s.owner === d.owner);
    const r = await deliver(
      mine,
      (s) => ({
        title: `Manda l'RPE · ${d.grp}`,
        body: `Allenamento finito alle ${d.end_hm}${d.venue ? ` (${d.venue})` : ''}. Tocca per creare la seduta e mandare il link.`,
        tag: `rpe-${d.event_id}`,
        url: `?rpeEvent=${encodeURIComponent(d.event_id)}`,
      }),
      keys,
    );
    sent += r.sent;
  }
  return { events: due.length, sent };
}

async function userOf(req: Request): Promise<string | null> {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { url, key } = env();
  const res = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const u = (await res.json()) as { id?: string };
  return u.id ?? null;
}

export async function handle(req: Request): Promise<Response> {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const { cfg, keys } = await config();
    if (req.method === 'GET') return json({ publicKey: keys.publicKey, version: 1 });
    if (req.method !== 'POST') return json({ error: 'Metodo non ammesso' }, 405);

    const cronKey = req.headers.get('x-cron-key');
    if (cronKey) {
      if (cronKey !== cfg.cron_key) return json({ error: 'Chiave non valida' }, 401);
      return json(await sendDue(keys));
    }

    const body = (await req.json().catch(() => ({}))) as { action?: string };
    if (body.action === 'test') {
      const uid = await userOf(req);
      if (!uid) return json({ error: 'Accedi a Courtlab Cloud' }, 401);
      const subs = await db<Subscription[]>(`push_subscriptions?owner=eq.${uid}&select=endpoint,p256dh,auth,app_url`);
      if (!subs.length) return json({ error: 'Nessun dispositivo attivato' }, 404);
      const r = await deliver(subs, (s) => ({ title: 'Courtlab', body: 'Notifiche attive: a fine allenamento ti arriverà "Manda l\'RPE".', tag: 'courtlab-test', url: '' }), keys);
      return json({ devices: subs.length, ...r });
    }
    return json({ error: 'Richiesta non valida' }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') Deno.serve(handle);
