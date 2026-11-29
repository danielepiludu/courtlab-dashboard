import { CLOUD } from './config';
import { CloudError, accessToken, rest, useCloud } from './client';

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
  try {
    localStorage.setItem('courtlab-push-refresh', String(Date.now()));
  } catch {
    /* ignora */
  }
}

export async function disablePush(): Promise<void> {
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
}

export async function pushStatus(): Promise<PushStatus> {
  const sub = await currentSubscription();
  return rest<PushStatus>('rpc/push_status', { method: 'POST', body: JSON.stringify({ p_endpoint: sub?.endpoint ?? null }) });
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
 * All'avvio (una volta al giorno): riconferma l'iscrizione di questo dispositivo, così il server
 * ha sempre il fuso orario giusto e la ritrova se era stata tolta.
 */
export async function refreshPushSubscription(): Promise<void> {
  try {
    if (!pushSupported() || Notification.permission !== 'granted' || !useCloud.getState().session) return;
    const last = Number(localStorage.getItem('courtlab-push-refresh') ?? 0);
    if (Date.now() - last < 86_400_000) return;
    const sub = await currentSubscription();
    if (!sub) return;
    await register(sub);
    localStorage.setItem('courtlab-push-refresh', String(Date.now()));
  } catch {
    /* riprova al prossimo avvio */
  }
}
