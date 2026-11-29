import { useUI } from '@/store/ui';
import { toast } from '@/store/feedback';

/**
 * Nuova versione pubblicata mentre l'app era aperta: un pezzo caricato al bisogno (lettore PDF,
 * export…) della versione vecchia non esiste più. Si ricarica l'app alla versione nuova
 * (mai durante una partita in corso, e non più di una volta ogni 30 secondi).
 */
const KEY = 'courtlab-stale-reload';

export const isStaleChunkError = (e: unknown) =>
  /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Failed to fetch dynamically/i.test(
    e instanceof Error ? e.message : String(e),
  );

/** true se l'app sta per essere ricaricata */
export function reloadForUpdate(): boolean {
  if (useUI.getState().substrate === 'live') {
    toast('Nuova versione di Courtlab: chiudi e riapri l’app a fine partita', 'info', 6000);
    return false;
  }
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* ignora */
  }
  toast('Courtlab si è aggiornata: la ricarico…', 'info', 3000);
  setTimeout(() => location.reload(), 900);
  return true;
}

export function installStaleChunkReload() {
  window.addEventListener('vite:preloadError', (e) => {
    console.warn('pezzo della versione precedente non trovato', (e as Event & { payload?: unknown }).payload);
    reloadForUpdate();
  });
}
