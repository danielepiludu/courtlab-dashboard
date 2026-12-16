import { useEffect } from 'react';
import { useCloud } from './client';
import { ensurePush, receiptLogSince, usePushHealth } from './push';

/**
 * Controlla le notifiche "Manda l'RPE" su questo dispositivo e le ricollega da sole:
 * all'avvio, dopo l'accesso, quando l'app torna in primo piano o online (al massimo ogni 2 minuti)
 * e quando il service worker segnala un nuovo indirizzo.
 */
export function usePushKeeper() {
  const session = useCloud((s) => !!s.session);
  useEffect(() => {
    if (!session) return;
    receiptLogSince(); // da adesso il telefono registra le notifiche ricevute
    const run = (force = false) => {
      if (!force && Date.now() - usePushHealth.getState().checkedAt < 120_000) return;
      void ensurePush();
    };
    run(true);
    const onVisible = () => document.visibilityState === 'visible' && run();
    const onOnline = () => run(true);
    const onMessage = (e: MessageEvent) => (e.data as { type?: string } | null)?.type === 'courtlab-push-changed' && run(true);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [session]);
}
