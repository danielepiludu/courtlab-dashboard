/* Courtlab · notifiche "Manda l'RPE" (caricato dal service worker dell'app). */
self.addEventListener('push', (event) => {
  const received = Date.now();
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (e) {
    d = { body: event.data ? event.data.text() : '' };
  }
  const scope = self.registration.scope;
  const title = d.title || 'Courtlab';
  const opts = {
    body: d.body || '',
    tag: d.tag || 'courtlab',
    renotify: true,
    timestamp: received,
    icon: new URL('icons/icon-192.png', scope).href,
    data: { url: new URL(d.url || '', scope).href },
  };
  event.waitUntil(
    (async () => {
      let error = '';
      try {
        await self.registration.showNotification(title, opts);
      } catch (e) {
        // ritenta senza icona (immagine non raggiungibile)
        error = String((e && e.message) || e);
        try {
          await self.registration.showNotification(title, { ...opts, icon: undefined });
          error += ' (mostrata senza icona)';
        } catch (e2) {
          error += ' · ' + String((e2 && e2.message) || e2);
        }
      }
      await logReceived({ at: received, tag: opts.tag, title, error }).catch(() => undefined);
    })(),
  );
});

/* Registro sul telefono delle notifiche ricevute (Cache Storage): l'app mostra se e quando sono arrivate. */
const PUSH_LOG = 'courtlab-push-log';
async function logReceived(entry) {
  const cache = await caches.open('courtlab-push');
  const res = await cache.match(PUSH_LOG);
  const list = res ? await res.json().catch(() => []) : [];
  const next = [entry, ...(Array.isArray(list) ? list : [])].slice(0, 30);
  await cache.put(PUSH_LOG, new Response(JSON.stringify(next), { headers: { 'Content-Type': 'application/json' } }));
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const scope = self.registration.scope;
  const url = (event.notification.data && event.notification.data.url) || scope;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const athletes = new URL('rpe/', scope).pathname; // pagina del link per gli atleti: non è l'app
      const app = wins.find((w) => w.url.startsWith(scope) && !new URL(w.url).pathname.startsWith(athletes));
      if (app) {
        // app già aperta: la porta in primo piano e le dice cosa aprire
        app.postMessage({ type: 'courtlab-open', url });
        return app.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});

/*
 * Il telefono ha cambiato (o perso) l'indirizzo per le notifiche, anche ad app chiusa:
 * se ne fa uno nuovo con la stessa chiave e lo si comunica al server al posto del vecchio.
 * I dati servono dall'app (Cache Storage "courtlab-push"); all'apertura l'app ricontrolla comunque.
 */
const PUSH_CACHE = 'courtlab-push';
const PUSH_CONFIG = 'courtlab-push-config';
const fromB64url = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const toB64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PUSH_CACHE);
      const res = await cache.match(PUSH_CONFIG);
      if (!res) return; // notifiche mai attivate o disattivate a mano
      const cfg = await res.json();
      let sub = event.newSubscription || (await self.registration.pushManager.getSubscription());
      if (!sub) sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(cfg.vapid) });
      const old = (event.oldSubscription && event.oldSubscription.endpoint) || cfg.endpoint;
      if (sub.endpoint !== old) {
        const r = await fetch(`${cfg.url}/rest/v1/rpc/push_resubscribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: cfg.key },
          body: JSON.stringify({ p_old_endpoint: old, p_endpoint: sub.endpoint, p_p256dh: toB64url(sub.getKey('p256dh')), p_auth: toB64url(sub.getKey('auth')) }),
        });
        if (r.ok && (await r.json()) === true) await cache.put(PUSH_CONFIG, new Response(JSON.stringify({ ...cfg, endpoint: sub.endpoint }), { headers: { 'Content-Type': 'application/json' } }));
      }
      // app aperta: ricontrolla subito
      for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) w.postMessage({ type: 'courtlab-push-changed' });
    })().catch(() => undefined),
  );
});
