import { useEffect, useState } from 'react';
import { useScheduleEvents } from '@/db/hooks';
import { haptic } from '@/lib/haptics';
import { toast } from '@/store/feedback';
import { nextReminder, reminderAt } from './scheduleRepo';

/** Notifica di sistema (se permessa): funziona con l'app aperta o in background. */
async function notify(title: string, body: string, tag: string, url: string) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, tag, icon: `${import.meta.env.BASE_URL}icons/icon-192.png`, data: { url } });
    else new Notification(title, { body, tag });
  } catch {
    /* non disponibile */
  }
}

/** Chiede il permesso per le notifiche (da chiamare dopo un tocco). */
export function askNotificationPermission() {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission();
  } catch {
    /* non disponibile */
  }
}

/** A fine allenamento tecnico (con RPE) avvisa: vibrazione, messaggio e notifica. */
export function useReminderAlarm() {
  const events = useScheduleEvents();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const next = nextReminder(events ?? []);
    if (!next) return;
    const ms = reminderAt(next) - Date.now();
    if (ms > 2_000_000_000) return; // limite di setTimeout (~23 giorni)
    const t = setTimeout(() => {
      haptic.alarm();
      toast(`Fine allenamento ${next.group}: manda l'RPE`, 'info', 8000);
      void notify(
        `Manda l'RPE · ${next.group}`,
        `Allenamento finito alle ${next.end}${next.venue ? ` (${next.venue})` : ''}. Tocca per creare la seduta e mandare il link.`,
        `rpe-${next.id}`, // stesso tag della notifica dal server: non si doppia
        new URL(`?rpeEvent=${next.id}`, `${location.origin}${import.meta.env.BASE_URL}`).href,
      );
      setTick((n) => n + 1);
    }, Math.max(0, ms) + 1000);
    return () => clearTimeout(t);
  }, [events, tick]);
}
