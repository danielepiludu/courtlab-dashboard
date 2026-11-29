import { useEffect } from 'react';
import { db } from '@/db/db';
import { useUI } from '@/store/ui';
import { toast } from '@/store/feedback';
import { sessionForEvent } from './scheduleRepo';

const PARAM = 'rpeEvent';

/** Attende l'allenamento (appena aperta l'app potrebbe arrivare con la sincronizzazione). */
async function findEvent(id: number, waitMs = 15_000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const e = await db.events.get(id);
    if (e || Date.now() > until) return e;
    await new Promise((r) => setTimeout(r, 700));
  }
}

export async function openRpeEvent(raw: string) {
  const id = Number(raw);
  if (!Number.isFinite(id)) return;
  const e = await findEvent(id);
  if (!e) {
    toast("Allenamento non trovato: carica l'orario o sincronizza", 'error', 4000);
    return;
  }
  try {
    const sessionId = await sessionForEvent(e);
    // la seduta è della squadra dell'orario: se è aperta un'altra squadra, si passa a quella
    const ui = useUI.getState();
    if (ui.activeTeamId !== e.teamId && (await db.teams.get(e.teamId))) ui.setActiveTeam(e.teamId);
    ui.openRpeSession(sessionId);
  } catch (err) {
    console.error(err);
    toast('Seduta non creata', 'error');
  }
}

function takeParam(url: string): string | null {
  try {
    return new URL(url).searchParams.get(PARAM);
  } catch {
    return null;
  }
}

/** Tocco sulla notifica "Manda l'RPE": crea (o apre) la seduta dell'allenamento. */
export function useRpeEventLink() {
  useEffect(() => {
    const first = takeParam(location.href);
    if (first) {
      // toglie il parametro dall'indirizzo (un ricaricamento non riapre la seduta)
      const u = new URL(location.href);
      u.searchParams.delete(PARAM);
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
      void openRpeEvent(first);
    }
    // app già aperta: il service worker la porta in primo piano e manda il collegamento
    const onMsg = (ev: MessageEvent) => {
      const d = ev.data as { type?: string; url?: string } | undefined;
      if (d?.type !== 'courtlab-open' || !d.url) return;
      const id = takeParam(d.url);
      if (id) void openRpeEvent(id);
    };
    navigator.serviceWorker?.addEventListener('message', onMsg);
    return () => navigator.serviceWorker?.removeEventListener('message', onMsg);
  }, []);
}
