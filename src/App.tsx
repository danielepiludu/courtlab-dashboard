import { useEffect, useState } from 'react';
import { TabBar } from '@/components/TabBar';
import { Splash } from '@/components/Splash';
import { FeedbackHost } from '@/components/ui/FeedbackHost';
import { HomeScreen } from '@/features/home/HomeScreen';
import { PlayersScreen } from '@/features/players/PlayersScreen';
import { MatchSetupScreen } from '@/features/match/MatchSetupScreen';
import { ReportsScreen } from '@/features/reports/ReportsScreen';
import { RpeScreen } from '@/features/rpe/RpeScreen';
import { LiveScreen } from '@/features/live/LiveScreen';
import { TeamsScreen } from '@/features/teams/TeamsScreen';
import { ReportScreen } from '@/features/report/ReportScreen';
import { ThemeController } from '@/theme/ThemeController';
import { db, requestPersistentStorage } from '@/db/db';
import { ensureTeam, importLegacyOnce } from '@/db/repo';
import { migrateMatchDuration } from '@/db/rpeRepo';
import { useUI } from '@/store/ui';
import { useLive } from '@/store/live';
import { toast } from '@/store/feedback';
import { SPLASH_MIN_MS } from '@/config';
import { initSync } from '@/cloud/sync';
import { useReminderAlarm } from '@/features/schedule/useReminderAlarm';
import { useRpeEventLink } from '@/features/schedule/useRpeEventLink';
import { refreshPushSubscription } from '@/cloud/push';
import { installStaleChunkReload } from '@/lib/staleChunk';

// nuova versione pubblicata con l'app aperta: si ricarica invece di dare errore
installStaleChunkReload();

/** Avvio: apre il database, importa eventuali dati legacy e ripristina la squadra attiva. */
function useBoot() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t0 = Date.now();
    void (async () => {
      try {
        await db.open();
        const n = await importLegacyOnce();
        if (n) toast(`Importati ${n} elementi dalla versione precedente`, 'success', 3500);
        const m = await migrateMatchDuration().catch(() => 0);
        if (m) toast(`Durata delle partite impostata a 120′ (${m} ${m === 1 ? 'seduta' : 'sedute'})`, 'info', 4000);
        const ui = useUI.getState();
        // Partita in corso (es. app chiusa per sbaglio): si riprende da dove era
        const live = await useLive.getState().load();
        const id = await ensureTeam(live?.teamId ?? ui.activeTeamId);
        if (id !== ui.activeTeamId) ui.setActiveTeam(id);
        ui.setSubstrate(live ? 'live' : 'tabs');
      } catch (e) {
        console.error(e);
        toast('Errore di accesso ai dati locali', 'error', 5000);
      }
      void requestPersistentStorage();
      // sincronizzazione tra dispositivi (se l'utente ha fatto l'accesso a Courtlab Cloud)
      initSync();
      setTimeout(() => setReady(true), Math.max(0, SPLASH_MIN_MS - (Date.now() - t0)));
    })();
  }, []);
  return ready;
}

/** Avvisi di fine allenamento (dopo l'avvio, con il database pronto). */
function ReminderAlarm() {
  useReminderAlarm();
  // tocco sulla notifica "Manda l'RPE" e iscrizione alle notifiche sempre aggiornata
  useRpeEventLink();
  useEffect(() => void refreshPushSubscription(), []);
  return null;
}

export default function App() {
  const ready = useBoot();
  const [splashGone, setSplashGone] = useState(false);
  const tab = useUI((s) => s.tab);
  const substrate = useUI((s) => s.substrate);
  const teamId = useUI((s) => s.activeTeamId);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => setSplashGone(true), 520);
    return () => clearTimeout(t);
  }, [ready]);

  return (
    <>
      {ready && <ThemeController />}
      {ready && <ReminderAlarm />}
      {ready &&
        (substrate === 'live' ? (
          <LiveScreen />
        ) : (
          <div className="flex h-full flex-col">
            <main
              id="tab-scroll"
              key={`${tab}-${teamId}`}
              className="anim-fade flex-1 overflow-y-auto overscroll-contain"
              style={{ paddingBottom: 'calc(var(--tabbar-h) + var(--safe-bottom))' }}
            >
              {tab === 'home' && <HomeScreen />}
              {tab === 'players' && <PlayersScreen />}
              {tab === 'match' && <MatchSetupScreen />}
              {tab === 'rpe' && <RpeScreen />}
              {tab === 'reports' && <ReportsScreen />}
            </main>
            <TabBar />
            <TeamsScreen />
            <ReportScreen />
          </div>
        ))}
      {!splashGone && <Splash leaving={ready} />}
      <FeedbackHost />
    </>
  );
}
