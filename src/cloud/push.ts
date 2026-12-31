import { create } from 'zustand';
import { CLOUD } from './config';
import { CloudError, accessToken, rest, useCloud } from './client';
import { db } from '@/db/db';
import { PUSH_DB_VERSION, missingOnServer } from './pushCheck';
import { resendRecords, syncNow } from './sync';

export { PUSH_DB_VERSION };

/**
 * Notifiche "Manda l'RPE" a fine allenamento, anche ad app chiusa (Web Push).
 * Il server (Supabase: schema.sql + Edge Function "courtlab-push") sa quando finisce ogni allenamento
 * tecnico dall'orario sincronizzato e manda la notifica ai dispositivi attivati qui.
 */

export const PUSH_FUNCTION = 'courtlab-push';
export const fnUrl = () => `${CLOUD.url}/functions/v1/${PUSH_FUNCTION}`;

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** iPhone/iPad: le notifiche arrivano solo con Courtlab aggiunta alla schermata Home. */
export const needsInstall = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) && !(window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone);

function b64urlToBytes(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

/** Chiave pubblica del server; l'errore spiega cosa manca nella configurazione. */
export async function serverKey(): Promise<string> {
  let res: Response;
  try {
    res = await fetch(fnUrl());
  } catch {
    // la funzione manca o chiede il JWT: il server risponde senza i permessi per il browser
    throw new CloudError(navigator.onLine === false ? 'Sei offline' : 'Funzione "courtlab-push" non raggiungibile: controlla che esista con questo nome e che "Verify JWT" sia disattivato');
  }
  if (res.status === 404) throw new CloudError('Supabase non trova la funzione "courtlab-push": controlla che il nome sia esatto e che il deploy sia riuscito (passo 2)', 404);
  if (res.status === 401) throw new CloudError('Nella funzione "courtlab-push" disattiva "Verify JWT" e salva', 401);
  const j = (await res.json().catch(() => ({}))) as { publicKey?: string; error?: string };
  if (!res.ok || !j.publicKey) throw new CloudError(j.error ? `Funzione: ${j.error}` : `Funzione: errore ${res.status}`, res.status);
  return j.publicKey;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, no) => setTimeout(() => no(new CloudError('Courtlab non è installata come app su questo dispositivo')), 8000))]);
  return reg;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    return await (await registration()).pushManager.getSubscription();
  } catch {
    return null;
  }
}

function deviceName() {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iPhone';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Browser';
}

async function register(sub: PushSubscription) {
  const j = sub.toJSON() as { endpoint: string; keys?: { p256dh?: string; auth?: string } };
  await rest('rpc/push_subscribe', {
    method: 'POST',
    body: JSON.stringify({
      p_endpoint: j.endpoint,
      p_p256dh: j.keys?.p256dh ?? '',
      p_auth: j.keys?.auth ?? '',
      p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Rome',
      p_app_url: `${location.origin}${import.meta.env.BASE_URL}`,
      p_device: deviceName(),
    }),
  });
}

// ── scelta fatta su questo dispositivo: 'on' = notifiche volute, 'off' = disattivate a mano ──
const PREF_KEY = 'courtlab-push';
export function pushPref(): 'on' | 'off' | null {
  try {
    const v = localStorage.getItem(PREF_KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}
function setPref(v: 'on' | 'off') {
  try {
    localStorage.setItem(PREF_KEY, v);
  } catch {
    /* ignora */
  }
}

/**
 * Dati per il service worker (Cache Storage): se il telefono cambia l'indirizzo delle notifiche
 * mentre l'app è chiusa, il service worker si riscrive da solo e avvisa il server.
 */
export const SW_CACHE = 'courtlab-push';
export const SW_CONFIG_URL = 'courtlab-push-config';
async function saveSwConfig(sub: PushSubscription, vapid: string) {
  try {
    const c = await caches.open(SW_CACHE);
    await c.put(SW_CONFIG_URL, new Response(JSON.stringify({ url: CLOUD.url, key: CLOUD.key, endpoint: sub.endpoint, vapid }), { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    /* Cache Storage non disponibile */
  }
}
/** Notifiche ricevute da questo telefono (le registra il service worker), dalla più recente. */
export const SW_LOG_URL = 'courtlab-push-log';
export async function receivedPushes(): Promise<unknown> {
  try {
    const res = await (await caches.open(SW_CACHE)).match(SW_LOG_URL);
    return res ? await res.json() : [];
  } catch {
    return [];
  }
}
/** Da quando questo telefono tiene il registro delle notifiche ricevute (la prima volta: adesso). */
const LOG_SINCE_KEY = 'courtlab-push-log-since';
export function receiptLogSince(): number {
  try {
    const v = Number(localStorage.getItem(LOG_SINCE_KEY));
    if (v > 0) return v;
    const now = Date.now();
    localStorage.setItem(LOG_SINCE_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

async function clearSwConfig() {
  try {
    await (await caches.open(SW_CACHE)).delete(SW_CONFIG_URL);
  } catch {
    /* ignora */
  }
}

/** Attiva le notifiche su questo dispositivo (da chiamare dopo un tocco). */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new CloudError('Questo browser non supporta le notifiche');
  if (!useCloud.getState().session) throw new CloudError('Accedi a Courtlab Cloud dalle Impostazioni');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new CloudError(perm === 'denied' ? 'Notifiche bloccate: consentile nelle impostazioni del sito (lucchetto accanto all’indirizzo) o dell’app' : 'Permesso per le notifiche non concesso');
  const key = b64urlToBytes(await serverKey());
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // iscrizione fatta con chiavi diverse (server ricreato): si rifà
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await register(sub);
  setPref('on');
  markRegistered();
  await saveSwConfig(sub, bytesToB64url(key));
  usePushHealth.setState({ health: 'ok', checkedAt: Date.now() });
}

function bytesToB64url(b: Uint8Array) {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const REFRESH_KEY = 'courtlab-push-refresh';
function markRegistered() {
  try {
    localStorage.setItem(REFRESH_KEY, String(Date.now()));
  } catch {
    /* ignora */
  }
}

export async function disablePush(): Promise<void> {
  setPref('off');
  await clearSwConfig();
  usePushHealth.setState({ health: 'off', checkedAt: Date.now() });
  const sub = await currentSubscription();
  if (!sub) return;
  await rest('rpc/push_unsubscribe', { method: 'POST', body: JSON.stringify({ p_endpoint: sub.endpoint }) }).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}

export interface PushStatus {
  /** chiavi create e funzione raggiungibile dal database */
  function: boolean;
  /** controllo automatico ogni 30 secondi attivo */
  cron: boolean;
  /** dispositivi attivati per questo account */
  devices: number;
  /** questo dispositivo è attivato sul server */
  this_device: boolean;
  /** l'indirizzo di questo dispositivo è stato rifiutato dal servizio di notifiche (va rifatto) */
  this_device_gone?: boolean;
  /** versione del database: 2 = ricollegamento automatico, 3 = conferma del telefono e invii ripetuti */
  v?: number;
  /** ultime notifiche mandate dal server (v3) */
  sent?: ServerSend[];
  /** allenamenti con RPE presenti sul server, da ieri ai prossimi 14 giorni (v3) */
  events?: string[];
}

/** Notifica mandata dal server: primo e ultimo invio, numero di invii, conferma del telefono (ms). */
export interface ServerSend {
  event: string;
  first: number;
  last: number;
  attempts: number;
  acked: number | null;
}

export async function pushStatus(): Promise<PushStatus> {
  const sub = await currentSubscription();
  return rest<PushStatus>('rpc/push_status', { method: 'POST', body: JSON.stringify({ p_endpoint: sub?.endpoint ?? null }) });
}

/** Prova a schermo spento: il server manda la notifica tra qualche minuto (database v4). */
export interface LockTest {
  id: string;
  /** quando il server la manda (ms) */
  due: number;
}
const LOCK_TEST_KEY = 'courtlab-push-locktest';
export async function scheduleLockTest(minutes = 2): Promise<LockTest> {
  const t = await rest<LockTest>('rpc/push_test_later', { method: 'POST', body: JSON.stringify({ p_minutes: minutes }) });
  localStorage.setItem(LOCK_TEST_KEY, JSON.stringify(t));
  return t;
}
export function lastLockTest(): LockTest | null {
  try {
    const t = JSON.parse(localStorage.getItem(LOCK_TEST_KEY) ?? 'null') as LockTest | null;
    return t && typeof t.id === 'string' && Number.isFinite(t.due) ? t : null;
  } catch {
    return null;
  }
}

/** Notifica di prova su tutti i dispositivi attivati. */
export async function testPush(): Promise<{ devices: number; sent: number }> {
  const res = await fetch(fnUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken()}`, apikey: CLOUD.key },
    body: JSON.stringify({ action: 'test' }),
  });
  const j = (await res.json().catch(() => ({}))) as { devices?: number; sent?: number; error?: string };
  if (!res.ok) throw new CloudError(j.error ?? `Errore ${res.status}`, res.status);
  return { devices: j.devices ?? 0, sent: j.sent ?? 0 };
}

/**
 * Stato delle notifiche su questo dispositivo, controllato all'avvio e quando l'app torna in primo piano:
 * - ok: attive e registrate sul server
 * - off: mai attivate qui o disattivate a mano
 * - permission: il permesso è stato tolto (serve un tocco per richiederlo)
 * - blocked: notifiche bloccate nelle impostazioni del telefono
 * - update-db: il database va aggiornato (schema.sql) per il ricollegamento automatico e la conferma
 * - not-synced: allenamenti con RPE che non sono arrivati sul server (la notifica non partirebbe)
 * - unknown: non verificabile adesso (offline, server non raggiungibile, non configurato)
 */
export type PushHealth = 'ok' | 'off' | 'permission' | 'blocked' | 'update-db' | 'not-synced' | 'unknown';
export const usePushHealth = create<{ health: PushHealth | null; checkedAt: number; missing: number }>(() => ({ health: null, checkedAt: 0, missing: 0 }));

let running: Promise<PushHealth> | null = null;

/**
 * Tiene collegato questo dispositivo, senza tocchi: se il telefono ha perso l'iscrizione, se il server
 * l'ha tolta o se il servizio di notifiche ha rifiutato l'indirizzo, la rifà e la registra di nuovo.
 */
export function ensurePush(): Promise<PushHealth> {
  running ??= check()
    .catch((): { health: PushHealth; missing: number } => ({ health: 'unknown', missing: 0 }))
    .then(({ health, missing }) => {
      usePushHealth.setState({ health, checkedAt: Date.now(), missing });
      return health;
    })
    .finally(() => (running = null));
  return running;
}

async function check(): Promise<{ health: PushHealth; missing: number }> {
  const health = await checkDevice();
  if (health.h !== 'ok') return { health: health.h, missing: 0 };
  // gli allenamenti con RPE devono essere sul server, altrimenti la notifica non parte
  const pending = async (st: PushStatus) => missingOnServer(await db.events.toArray(), st.events ?? []);
  let missing = await pending(health.status!);
  if (missing.length) {
    // prima una sincronizzazione normale (es. orario appena caricato), poi si rimandano apposta quelli che mancano ancora
    await syncNow().catch(() => undefined);
    const again = async () => pending(await rest<PushStatus>('rpc/push_status', { method: 'POST', body: JSON.stringify({ p_endpoint: health.endpoint }) }));
    missing = await again();
    if (missing.length) {
      await resendRecords('events', missing.map((e) => String(e.id))).catch(() => undefined);
      missing = await again();
    }
  }
  return { health: missing.length ? 'not-synced' : 'ok', missing: missing.length };
}

async function checkDevice(): Promise<{ h: PushHealth; status?: PushStatus; endpoint?: string }> {
  const out = (h: PushHealth) => ({ h });
  if (!pushSupported() || needsInstall() || !useCloud.getState().session) return out('unknown');
  let pref = pushPref();
  const perm = Notification.permission;
  let sub = await currentSubscription();
  // dispositivi attivati con una versione precedente: la scelta non era salvata
  if (pref == null && sub && perm === 'granted') {
    pref = 'on';
    setPref('on');
  }
  if (pref !== 'on') return out('off');
  if (perm === 'denied') return out('blocked');
  if (perm !== 'granted') return out('permission');
  if (navigator.onLine === false) return out('unknown');

  const status = await rest<PushStatus>('rpc/push_status', { method: 'POST', body: JSON.stringify({ p_endpoint: sub?.endpoint ?? null }) });
  if (!status.function) return out('unknown');
  const vapid = await serverKey();
  const key = b64urlToBytes(vapid);
  // indirizzo rifiutato dal servizio di notifiche o creato con chiavi diverse: se ne fa uno nuovo
  if (sub && (status.this_device_gone || !sameKey(sub.options?.applicationServerKey, key))) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  const reg = await registration();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  // registrazione a ogni controllo (all'apertura e quando l'app torna in primo piano, al massimo ogni 2 minuti):
  // se il telefono ha cambiato indirizzo per le notifiche senza avvisare, il server ha subito quello giusto
  await register(sub);
  markRegistered();
  await saveSwConfig(sub, vapid);
  return { h: status.v && status.v >= PUSH_DB_VERSION ? 'ok' : 'update-db', status, endpoint: sub.endpoint };
}

