import { useState } from 'react';
import { retrySync } from '@/cloud/sync';
import { BellOff, BellRing, TriangleAlert } from 'lucide-react';
import { enablePush, ensurePush, pushPref, usePushHealth } from '@/cloud/push';
import type { ScheduleEvent } from '@/db/types';
import { haptic } from '@/lib/haptics';
import { todayISO } from '@/lib/dates';
import { toast } from '@/store/feedback';
import { PushSetupGuide } from './PushPanel';

const isPhone = () => /Android|iPhone|iPad|iPod/.test(navigator.userAgent);

/**
 * Avviso in Home quando la notifica "Manda l'RPE" non può arrivare su questo dispositivo:
 * permesso tolto, notifiche bloccate, database da aggiornare, allenamenti non arrivati sul server, o telefono mai attivato
 * (solo se in orario ci sono allenamenti con l'RPE). Un tocco la riattiva.
 */
export function PushHealthBanner({ events }: { events: ScheduleEvent[] | undefined }) {
  const health = usePushHealth((s) => s.health);
  const missing = usePushHealth((s) => s.missing);
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState(false);
  const upcoming = (events ?? []).some((e) => e.rpe && !e.done && e.date >= todayISO());
  const neverOnPhone = health === 'off' && pushPref() == null && isPhone() && upcoming;
  if (!(health === 'permission' || health === 'blocked' || health === 'update-db' || health === 'not-synced' || neverOnPhone)) return null;

  const resync = async () => {
    setBusy(true);
    try {
      await retrySync();
      const h = await ensurePush();
      toast(h === 'not-synced' ? 'Ancora non sul server: controlla la sincronizzazione nelle Impostazioni' : 'Orario sul server: le notifiche partiranno', h === 'not-synced' ? 'error' : 'success', 5000);
    } finally {
      setBusy(false);
    }
  };

  const enable = async () => {
    setBusy(true);
    try {
      await enablePush();
      haptic.confirm();
      toast('Notifiche attive su questo dispositivo', 'success');
    } catch (e) {
      haptic.warn();
      toast(e instanceof Error ? e.message : String(e), 'error', 6000);
      void ensurePush();
    } finally {
      setBusy(false);
    }
  };

  const text =
    health === 'blocked'
      ? { title: 'Notifiche RPE bloccate', sub: 'Consentile nelle impostazioni del telefono: App → Courtlab (o Chrome) → Notifiche.', action: 'Riprova', run: () => void ensurePush() }
      : health === 'update-db'
        ? { title: 'Aggiorna il database delle notifiche', sub: 'Riesegui lo script SQL (passo 1): il telefono conferma ogni notifica e, se non arriva, il server la rimanda.', action: 'Come fare', run: () => setGuide(true) }
        : health === 'not-synced'
          ? {
              title: missing === 1 ? 'Un allenamento non è sul server' : `${missing} allenamenti non sono sul server`,
              sub: 'Senza, la notifica "Manda l\'RPE" non può partire. Sincronizza adesso.',
              action: 'Sincronizza',
              run: () => void resync(),
            }
        : health === 'permission'
          ? { title: 'Notifiche RPE spente su questo telefono', sub: 'A fine allenamento non ti arriverebbe "Manda l\'RPE".', action: 'Riattiva', run: () => void enable() }
          : { title: 'Notifica a fine allenamento non attiva', sub: 'Attivala su questo telefono per ricevere "Manda l\'RPE".', action: 'Attiva', run: () => void enable() };

  return (
    <>
      <div className="anim-pop mb-3 flex items-center gap-3 rounded-2xl bg-warn/15 px-3 py-2.5 ring-1 ring-warn/40">
        {health === 'blocked' ? <BellOff size={20} className="shrink-0 text-warn" /> : health === 'update-db' || health === 'not-synced' ? <TriangleAlert size={20} className="shrink-0 text-warn" /> : <BellRing size={20} className="shrink-0 text-warn" />}
        <div className="min-w-0 flex-1">
          <b className="block text-[15px] leading-tight">{text.title}</b>
          <span className="block text-[12px] leading-snug text-ink-muted">{text.sub}</span>
        </div>
        <button disabled={busy} onClick={() => (haptic.select(), text.run())} className="flex h-10 shrink-0 items-center rounded-xl bg-warn px-3 text-[14px] font-bold text-night active:scale-95 disabled:opacity-60">
          {busy ? '…' : text.action}
        </button>
      </div>
      <PushSetupGuide open={guide} onClose={() => (setGuide(false), void ensurePush())} />
    </>
  );
}
