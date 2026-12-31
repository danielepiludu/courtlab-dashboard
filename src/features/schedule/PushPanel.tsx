import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/db';
import { BellOff, BellRing, Check, Copy, ExternalLink, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { CLOUD } from '@/cloud/config';
import { useCloud } from '@/cloud/client';
import { currentSubscription, disablePush, ensurePush, fnUrl, enablePush, needsInstall, pushStatus, pushSupported, serverKey, testPush, receivedPushes, receiptLogSince, PUSH_DB_VERSION, PUSH_FUNCTION, type PushStatus, type ServerSend } from '@/cloud/push';
import { parseReceipts, receiptRows, type ReceiptRow } from './pushReceipts';
import { haptic } from '@/lib/haptics';
import { cx } from '@/lib/cx';
import { toast } from '@/store/feedback';
import schemaSql from '../../../supabase/schema.sql?raw';
import { sqlParts } from './sqlParts';
import { LockTestCard } from './LockTestCard';

// dal telefono un testo incollato si ferma a 20.000 caratteri: lo script si copia in parti
const SQL_PARTS = sqlParts(schemaSql);
import functionCode from '../../../supabase/functions/courtlab-push/index.ts?raw';

type State =
  | { k: 'loading' }
  | { k: 'unsupported'; why: string }
  | { k: 'login' }
  | { k: 'setup'; why: string }
  | { k: 'off'; status: PushStatus }
  | { k: 'on'; status: PushStatus }
  | { k: 'error'; why: string };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readState(): Promise<State> {
  if (!pushSupported()) return { k: 'unsupported', why: 'Questo browser non riceve notifiche. Usa Chrome su Android, o su iPhone aggiungi Courtlab alla schermata Home.' };
  if (needsInstall()) return { k: 'unsupported', why: 'Su iPhone le notifiche arrivano solo con Courtlab aggiunta alla schermata Home (Condividi → Aggiungi alla schermata Home): aprila da lì.' };
  if (!useCloud.getState().session) return { k: 'login' };
  let status: PushStatus;
  try {
    status = await pushStatus();
  } catch (e) {
    // funzione SQL mancante: schema.sql non ancora rieseguito
    return /push_status|404|PGRST202|Could not find/i.test(errMsg(e)) ? { k: 'setup', why: 'Database da aggiornare (passo 1)' } : { k: 'error', why: errMsg(e) };
  }
  if (!status.function) {
    try {
      await serverKey(); // la prima chiamata crea le chiavi
      status = await pushStatus();
    } catch (e) {
      return { k: 'setup', why: errMsg(e) };
    }
  }
  if (!status.cron) return { k: 'setup', why: 'Controllo automatico non attivo: riesegui schema.sql (passo 1)' };
  const sub = await currentSubscription();
  return sub && status.this_device && !status.this_device_gone && Notification.permission === 'granted' ? { k: 'on', status } : { k: 'off', status };
}

/** Notifica "Manda l'RPE" a fine allenamento tecnico: stato e attivazione su questo dispositivo. */
export function PushPanel({ compact }: { compact?: boolean }) {
  const [state, setState] = useState<State>({ k: 'loading' });
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState(false);
  const session = useCloud((s) => s.session);

  const refresh = useCallback(async () => {
    setState({ k: 'loading' });
    await ensurePush(); // se le notifiche erano volute ma si erano scollegate, le ricollega prima di mostrare lo stato
    setState(await readState().catch((e) => ({ k: 'error', why: errMsg(e) }) as State));
  }, []);
  useEffect(() => void refresh(), [refresh, session]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      haptic.warn();
      toast(errMsg(e), 'error', 5000);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const enable = () =>
    run(async () => {
      await enablePush();
      haptic.confirm();
      toast('Notifiche attive su questo dispositivo', 'success');
    });
  const test = () =>
    run(async () => {
      const r = await testPush();
      toast(r.sent ? `Notifica di prova inviata (${r.sent} ${r.sent === 1 ? 'dispositivo' : 'dispositivi'})` : 'Invio non riuscito: disattiva e riattiva', r.sent ? 'success' : 'error', 4000);
    });
  const disable = () =>
    run(async () => {
      await disablePush();
      toast('Notifiche disattivate su questo dispositivo', 'success');
    });

  const on = state.k === 'on';
  return (
    <div className={cx('rounded-2xl bg-surface p-3 text-left', !compact && 'mt-4')}>
      <div className="flex items-start gap-3">
        <span className={cx('mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl', on ? 'bg-ok/15 text-ok' : 'bg-brand/15 text-brand-text')}>{on ? <Check size={20} /> : <BellRing size={19} />}</span>
        <span className="min-w-0 flex-1">
          <b className="block text-[15px] leading-tight text-ink">Notifica a fine allenamento</b>
          <span className="mt-0.5 block text-[13px] leading-snug text-ink-muted">
            {state.k === 'loading' && 'Controllo…'}
            {state.k === 'on' && `Attiva su questo dispositivo. Alla fine di ogni allenamento tecnico con l'RPE arriva "Manda l'RPE", anche ad app chiusa. Resta collegata da sola, anche dopo gli aggiornamenti.`}
            {state.k === 'off' && "Alla fine di ogni allenamento tecnico con l'RPE ti arriva \"Manda l'RPE\", anche ad app chiusa: tocchi e la seduta è pronta da mandare."}
            {state.k === 'login' && 'Serve Courtlab Cloud: accedi dalle Impostazioni.'}
            {state.k === 'unsupported' && state.why}
            {state.k === 'setup' && 'Da configurare una volta su Supabase (circa 10 minuti).'}
            {state.k === 'error' && state.why}
          </span>
          {state.k === 'setup' && (
            <span className="mt-1 flex gap-1.5 text-[12px] leading-snug text-warn">
              <TriangleAlert size={14} className="mt-px shrink-0" />
              {state.why}
            </span>
          )}
          {state.k === 'on' && state.status.devices > 1 && <span className="mt-1 block text-[12px] text-ink-faint">Attiva anche su {state.status.devices - 1 === 1 ? 'un altro dispositivo' : `altri ${state.status.devices - 1} dispositivi`}</span>}
          {state.k === 'off' && state.status.devices > 0 && <span className="mt-1 block text-[12px] text-ink-faint">Già attiva su {state.status.devices === 1 ? 'un altro dispositivo' : `altri ${state.status.devices} dispositivi`}</span>}
          {(state.k === 'on' || state.k === 'off') && !(state.status.v && state.status.v >= PUSH_DB_VERSION) && (
            <span className="mt-1 flex gap-1.5 text-[12px] leading-snug text-warn">
              <TriangleAlert size={14} className="mt-px shrink-0" />
              Aggiorna il database (passo 1 della guida): il telefono conferma ogni notifica, se non arriva il server la rimanda, e puoi provarla a schermo spento.
            </span>
          )}
        </span>
      </div>

      {state.k === 'off' && (
        <Button variant="primary" className="mt-3 w-full" disabled={busy} icon={<BellRing size={18} />} onClick={() => void enable()}>
          {busy ? 'Attivazione…' : 'Attiva su questo dispositivo'}
        </Button>
      )}
      {(state.k === 'on' || state.k === 'off') && !(state.status.v && state.status.v >= PUSH_DB_VERSION) && (
        <Button className="mt-2 w-full" size="sm" onClick={() => setGuide(true)}>
          Come aggiornare il database
        </Button>
      )}
      {state.k === 'on' && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button disabled={busy} icon={<Send size={16} />} onClick={() => void test()}>
            Prova
          </Button>
          <Button disabled={busy} icon={<BellOff size={16} />} onClick={() => void disable()}>
            Disattiva
          </Button>
        </div>
      )}
      {(state.k === 'setup' || state.k === 'error') && (
        <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
          <Button variant="primary" onClick={() => setGuide(true)}>
            Come si configura
          </Button>
          <Button aria-label="Controlla di nuovo" icon={<RefreshCw size={16} />} onClick={() => void refresh()}>
            Verifica
          </Button>
        </div>
      )}
      {state.k === 'on' && (state.status.v ?? 0) >= PUSH_DB_VERSION && <LockTestCard />}
      {state.k === 'on' && <PushReceipts sent={state.status.sent} />}
      <PushSetupGuide open={guide} onClose={() => (setGuide(false), void refresh())} />
    </div>
  );
}

const hm = (t: number) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const dayShort = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'numeric' });

function receiptText(r: ReceiptRow): { text: string; tone: string } {
  if (r.state === 'ok') return { text: `Arrivata alle ${hm(r.receivedAt!)}`, tone: 'text-ok' };
  if (r.state === 'late') return { text: `Arrivata in ritardo alle ${hm(r.receivedAt!)} (+${r.delayMin} min)`, tone: 'text-warn' };
  if (r.state === 'missing') return { text: 'Non arrivata sul telefono', tone: 'text-danger' };
  return { text: 'Non registrata', tone: 'text-ink-faint' };
}

/** Ultimi allenamenti con l'RPE: se e quando la notifica è arrivata su questo telefono. */
function serverText(s: ServerSend | null | undefined): string {
  if (s === undefined) return '';
  if (s === null) return 'Server: nessun invio';
  let t = `Server: mandata alle ${hm(s.first)}`;
  if (s.attempts > 1) t += ` · ${s.attempts} invii (ultimo ${hm(s.last)})`;
  t += s.acked ? ` · confermata dal telefono alle ${hm(s.acked)}` : ' · nessuna conferma dal telefono';
  return t;
}

function PushReceipts({ sent }: { sent?: ServerSend[] }) {
  const [receipts, setReceipts] = useState<ReturnType<typeof parseReceipts>>([]);
  const since = useState(() => receiptLogSince())[0];
  useEffect(() => {
    void receivedPushes().then((r) => setReceipts(parseReceipts(r)));
  }, []);
  const rows = useLiveQuery(async () => receiptRows(await db.events.toArray(), receipts, since, Date.now(), 5, sent), [receipts, since, sent]);
  if (!rows?.length) return null;
  return (
    <div className="mt-3 border-t border-line pt-2.5">
      <b className="block text-[12px] font-semibold uppercase tracking-wide text-ink-faint">Ultimi allenamenti su questo telefono</b>
      <ul className="mt-1.5 space-y-1.5">
        {rows.map((r) => {
          const t = receiptText(r);
          return (
            <li key={r.event.id} className="text-[13px] leading-snug">
              <span className="text-ink">
                {dayShort(r.event.date)} · {r.event.group} · fine {r.event.end}
              </span>
              <span className={cx('block text-[12px]', t.tone)}>
                {t.text}
                {r.error ? ` · errore: ${r.error}` : ''}
              </span>
              {serverText(r.server) && <span className="block text-[11px] leading-snug text-ink-faint">{serverText(r.server)}</span>}
            </li>
          );
        })}
      </ul>
      {rows.some((r) => r.state === 'unknown') && <span className="mt-1.5 block text-[11px] leading-snug text-ink-faint">«Non registrata»: allenamento finito prima che il telefono iniziasse a tenere il registro.</span>}
    </div>
  );
}

function CopyButton({ text, label, doneLabel = 'Copiato' }: { text: string; label: string; doneLabel?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      icon={done ? <Check size={16} /> : <Copy size={16} />}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          haptic.confirm();
          setDone(true);
          setTimeout(() => setDone(false), 2500);
        } catch {
          toast('Copia non riuscita: fai questo passo dal computer', 'error', 4000);
        }
      }}
    >
      {done ? doneLabel : label}
    </Button>
  );
}

const ref = () => /^https:\/\/([a-z0-9]+)\.supabase\.co/.exec(CLOUD.url)?.[1];
const dash = (path: string) => (ref() ? `https://supabase.com/dashboard/project/${ref()}/${path}` : 'https://supabase.com/dashboard');

/** Guida passo passo (una volta sola): database e funzione su Supabase. Meglio dal computer. */
export function PushSetupGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const Step = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
    <section className="flex gap-3 border-t border-white/[.06] py-3 first:border-t-0">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand/20 text-[14px] font-bold text-brand-text">{n}</span>
      <div className="min-w-0 flex-1 text-[14px] leading-snug text-ink-muted">
        <b className="mb-1 block text-[15px] text-ink">{title}</b>
        {children}
      </div>
    </section>
  );
  const Link = ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-accent-light underline-offset-2 active:underline">
      {children} <ExternalLink size={13} />
    </a>
  );
  return (
    <Sheet open={open} onClose={onClose} title="Configura le notifiche" subtitle="Una volta sola, su Supabase. Più comodo dal computer." footer={<Button variant="primary" size="lg" className="w-full" onClick={onClose}>Fatto, verifica</Button>}>
      <Step n={1} title="Aggiorna il database">
        {SQL_PARTS.length === 1 ? (
          <>
            <p>
              Apri <Link href={dash('sql/new')}>SQL Editor</Link>, incolla lo script e premi <b className="text-ink">Run</b>. Attiva da solo il controllo ogni 30 secondi.
            </p>
            <div className="mt-2">
              <CopyButton text={schemaSql} label="Copia lo script SQL" />
            </div>
          </>
        ) : (
          <>
            <p>
              Apri <Link href={dash('sql/new')}>SQL Editor</Link>. Lo script è in {SQL_PARTS.length} parti, in ordine: per ognuna cancella tutto nell'editor, incolla e premi <b className="text-ink">Run</b>. Attiva da solo il controllo ogni 30 secondi.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {SQL_PARTS.map((part, i) => (
                <CopyButton key={i} text={part} label={`Copia parte ${i + 1} di ${SQL_PARTS.length}`} doneLabel={`Parte ${i + 1} copiata`} />
              ))}
            </div>
          </>
        )}
        <p className="mt-2 text-[12px] text-ink-faint">Se compare «Potential issues detected» premi «Run without RLS» (o «Run this query»): lo script non cancella dati.</p>
        <p className="mt-2 text-[12px] text-ink-faint">Se in fondo compare «Attiva le estensioni pg_cron e pg_net»: Database → Extensions, attiva pg_cron e pg_net, poi premi di nuovo Run.</p>
      </Step>
      <Step n={2} title={`Crea la funzione "${PUSH_FUNCTION}"`}>
        <p>
          Apri <Link href={dash('functions')}>Edge Functions</Link> → <b className="text-ink">Deploy a new function</b> → <b className="text-ink">Via Editor</b>.
        </p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>
            Nome: <b className="font-mono text-ink">{PUSH_FUNCTION}</b> (esatto)
          </li>
          <li>Cancella il codice di esempio e incolla questo:</li>
        </ul>
        <div className="mt-2">
          <CopyButton text={functionCode} label="Copia il codice" />
        </div>
        <p className="mt-2">
          In basso scrivi il nome <b className="font-mono text-ink">{PUSH_FUNCTION}</b> e premi <b className="text-ink">Deploy function</b>. Se c'era già una funzione con un altro nome, eliminala.
        </p>
        <p className="mt-2">
          Per controllare, apri <Link href={fnUrl()}>questo indirizzo</Link>. Se tutto è a posto vedi una riga che inizia con <span className="font-mono text-ink">{'{"publicKey"'}</span>. Se compare «not found», il nome non è esatto o il deploy non è riuscito.
        </p>
      </Step>
      <Step n={3} title='Disattiva "Verify JWT"'>
        <p>
          Nella funzione appena creata apri <b className="text-ink">Details</b> (o Settings), disattiva <b className="text-ink">Verify JWT</b> (o «Enforce JWT verification») e salva. Serve perché la chiama il database: la funzione controlla da sé chi la chiama. Se resta attivo, l'indirizzo del controllo qui sopra risponde «Invalid JWT» o «Missing authorization header».
        </p>
      </Step>
      <Step n={4} title="Attiva il telefono">
        <p>
          Torna qui (dal telefono): Orario → <b className="text-ink">Attiva su questo dispositivo</b>, consenti le notifiche e premi <b className="text-ink">Prova</b>.
        </p>
      </Step>
    </Sheet>
  );
}
