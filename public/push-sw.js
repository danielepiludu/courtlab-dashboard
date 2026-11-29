/* Courtlab · notifiche "Manda l'RPE" (caricato dal service worker dell'app). */
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (e) {
    d = { body: event.data ? event.data.text() : '' };
  }
  const scope = self.registration.scope;
  event.waitUntil(
    self.registration.showNotification(d.title || 'Courtlab', {
      body: d.body || '',
      tag: d.tag || 'courtlab',
      renotify: true,
      icon: new URL('icons/icon-192.png', scope).href,
      data: { url: new URL(d.url || '', scope).href },
    }),
  );
});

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
