import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Lock } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { lastLockTest, pushStatus, receivedPushes, scheduleLockTest, type LockTest, type ServerSend } from '@/cloud/push';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { toast } from '@/store/feedback';
import { parseReceipts, type PushReceipt } from './pushReceipts';
import { lockTestResult } from './lockTest';

const hm = (t: number) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

/** Impostazioni del telefono (Android) che fanno arrivare le notifiche anche a schermo spento. */
export function LockScreenHelp({ open: start = false }: { open?: boolean }) {
  const [open, setOpen] = useState(start);
  useEffect(() => setOpen(start), [start]);
  return (
    <div className="mt-2 rounded-xl bg-surface-2/60 px-3 py-2">
      <button className="flex w-full items-center justify-between gap-2 text-left text-[13px] font-semibold text-ink" onClick={() => (haptic.select(), setOpen((o) => !o))}>
        Arriva solo a telefono sbloccato?
        <ChevronDown size={16} className={cx('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-1.5 text-[12.5px] leading-snug text-ink-muted">
          <p>Android trattiene le notifiche di Chrome per risparmiare batteria. Su Pixel (i nomi possono cambiare un po'):</p>
          <ol className="mt-1.5 list-decimal space-y-1 pl-4">
            <li>
              <b className="text-ink">Batteria di Chrome</b>: Impostazioni → App → Chrome → Utilizzo della batteria dell'app → <b className="text-ink">Senza limitazioni</b>. Se c'è anche l'app Courtlab, fai lo stesso.
            </li>
            <li>
              <b className="text-ink">Risparmio energetico</b> spento (Impostazioni → Batteria): acceso, ritarda le notifiche.
            </li>
            <li>
              <b className="text-ink">Schermata di blocco</b>: Impostazioni → Notifiche → Notifiche sulla schermata di blocco → mostra anche quelle silenziose.
            </li>
            <li>
              <b className="text-ink">Suono</b>: Impostazioni → App → Chrome → Notifiche → Siti (o l'app Courtlab → Notifiche) → <b className="text-ink">Predefinita</b>, non Silenziosa.
            </li>
            <li>
              <b className="text-ink">Non disturbare</b> e modalità Riposo: spente, oppure Chrome tra le eccezioni.
            </li>
          </ol>
          <p className="mt-1.5">Poi rifai la prova a schermo spento.</p>
        </div>
      )}
    </div>
  );
}

/** Prova a schermo spento: il server manda la notifica tra 2 minuti, si blocca il telefono e si vede se arriva in tempo. */
export function LockTestCard() {
  const [test, setTest] = useState<LockTest | null>(() => lastLockTest());
  const [receipts, setReceipts] = useState<PushReceipt[]>([]);
  const [sent, setSent] = useState<ServerSend[] | undefined>(undefined);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setNow(Date.now());
    setReceipts(parseReceipts(await receivedPushes()));
    const t = lastLockTest();
    if (t && Date.now() > t.due) setSent((await pushStatus().catch(() => null))?.sent);
  }, []);
  useEffect(() => {
    void reload();
    const onVis = () => document.visibilityState === 'visible' && void reload();
    document.addEventListener('visibilitychange', onVis);
    const timer = setInterval(() => void reload(), 15_000);
    return () => (document.removeEventListener('visibilitychange', onVis), clearInterval(timer));
  }, [reload, test]);

  const start = async () => {
    setBusy(true);
    try {
      const t = await scheduleLockTest(2);
      setTest(t);
      setSent(undefined);
      haptic.confirm();
    } catch (e) {
      haptic.warn();
      toast(e instanceof Error ? e.message : String(e), 'error', 5000);
    } finally {
      setBusy(false);
    }
  };

  // una prova di più di 2 ore fa non interessa più
  const current = test && now - test.due < 2 * 3_600_000 ? test : null;
  const r = current ? lockTestResult(current, receipts, sent, now) : null;

  return (
    <div className="mt-3 border-t border-line pt-2.5">
      <b className="block text-[12px] font-semibold uppercase tracking-wide text-ink-faint">Prova a schermo spento</b>
      {!r && <p className="mt-1 text-[13px] leading-snug text-ink-muted">Controlla che la notifica arrivi anche con il telefono bloccato, come a fine allenamento.</p>}
      {r?.k === 'waiting' && (
        <p className="mt-1 text-[13px] leading-snug text-ink">
          Blocca il telefono <b>adesso</b> e lascialo giù. Alle <b>{hm(current!.due)}</b> deve suonare «Manda l'RPE · PROVA». Poi sbloccalo e torna qui.
        </p>
      )}
      {r?.k === 'on-time' && <p className="mt-1 text-[13px] leading-snug text-ok">Arrivata alle {hm(r.at)}, puntuale: con il telefono bloccato le notifiche arrivano.</p>}
      {r?.k === 'late' && (
        <p className="mt-1 text-[13px] leading-snug text-warn">
          Arrivata solo alle {hm(r.at)} (+{r.min} min), invece che alle {hm(current!.due)}: il telefono trattiene le notifiche a schermo spento. Sistema le impostazioni qui sotto e rifai la prova.
        </p>
      )}
      {r?.k === 'missing' && (
        <p className="mt-1 text-[13px] leading-snug text-danger">
          Non arrivata.{' '}
          {r.sent === null
            ? 'Il server non l\'ha ancora mandata: controlla che Courtlab Cloud sia collegato e riprova.'
            : r.sent
              ? `Il server l'ha mandata alle ${hm(r.sent.first)}${r.sent.attempts > 1 ? ` (${r.sent.attempts} invii)` : ''}, ma il telefono non l'ha ricevuta. Sistema le impostazioni qui sotto e rifai la prova.`
              : 'Sistema le impostazioni qui sotto e rifai la prova.'}
        </p>
      )}
      <Button className="mt-2 w-full" size="sm" disabled={busy || r?.k === 'waiting'} icon={<Lock size={15} />} onClick={() => void start()}>
        {busy ? 'Programmo…' : r ? 'Rifai la prova (tra 2 minuti)' : 'Prova a schermo spento (tra 2 minuti)'}
      </Button>
      <LockScreenHelp open={r?.k === 'late' || r?.k === 'missing'} />
    </div>
  );
}
