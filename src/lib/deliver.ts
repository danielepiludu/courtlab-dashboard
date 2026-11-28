import { confirmDialog } from '@/store/feedback';

export type DeliverResult = 'shared' | 'downloaded' | 'cancelled';

const errName = (e: unknown) => (e as DOMException | undefined)?.name;

/**
 * Salva il file oppure lo condivide (WhatsApp, Drive, email…) se il dispositivo lo permette.
 *
 * Su iPhone (e a volte su Android) la condivisione è permessa solo subito dopo un tocco: se il file
 * ha richiesto qualche istante per essere creato, il sistema la rifiuta (NotAllowedError). In quel caso
 * si chiede un nuovo tocco ("Condividi") e si riprova, invece di mostrare un errore.
 */
export async function deliverFile(blob: Blob, name: string, mode: 'download' | 'share'): Promise<DeliverResult> {
  if (mode === 'share') {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      const share = () => navigator.share({ files: [file], title: name });
      try {
        await share();
        return 'shared';
      } catch (e) {
        if (errName(e) === 'AbortError') return 'cancelled';
        if (errName(e) === 'NotAllowedError') {
          const ok = await confirmDialog({ title: 'File pronto', message: name, confirmLabel: 'Condividi' });
          if (!ok) return 'cancelled';
          try {
            await share();
            return 'shared';
          } catch (e2) {
            if (errName(e2) === 'AbortError') return 'cancelled';
          }
        }
        // altri errori: si scarica il file
      }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return 'downloaded';
}
