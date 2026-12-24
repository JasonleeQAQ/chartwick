import { charts } from '../../chart/host';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { toast } from '../../ui/toast';
import { fillText, orderText, reasonText, signedMoney } from './format';
import { options } from './options';
import { paper } from './service';
import type { PaperAccount, PaperEvent } from './types';

let audio: AudioContext | null = null;

/** Two short tones: up for a buy, down for a sale. */
function chime(up: boolean): void {
  try {
    audio ??= new AudioContext();
    const start = audio.currentTime + 0.01;
    for (const [i, hz] of (up ? [660, 880] : [880, 660]).entries()) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = hz;
      gain.gain.setValueAtTime(0, start + i * 0.11);
      gain.gain.linearRampToValueAtTime(0.12, start + i * 0.11 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + i * 0.11 + 0.14);
      osc.connect(gain).connect(audio.destination);
      osc.start(start + i * 0.11);
      osc.stop(start + i * 0.11 + 0.15);
    }
  } catch {
    // Browsers refuse sound before the first click.
  }
}

function say(a: PaperAccount, e: PaperEvent): void {
  const { kind, order, fill, payout } = e;
  if (kind === 'modified' || kind === 'protected') return;
  // What the user has just done by hand needs no message.
  if (kind === 'cancelled' && ['by_user', 'replaced', 'position_closed', 'other_side_filled'].includes(order?.reason ?? '')) return;
  const title = `${t('paper.title')}: ${t(`paper.event.${kind}`)}`;
  const body = payout ? `${shortSymbol(payout.symbol)} ${signedMoney(payout.amount, a.currency)}` : fill ? fillText(a, fill) : order ? orderText(a, order) : '';
  const note = [fill?.closed ? t('paper.event.pnl', { pnl: signedMoney(fill.pnl, a.currency) }) : '', kind === 'rejected' || kind === 'expired' || kind === 'cancelled' ? reasonText(order?.reason) : ''].filter(Boolean).join(' · ');
  const bad = kind === 'rejected' || kind === 'margin_call';
  if (options.flag('toast') || bad) {
    const symbol = fill?.symbol ?? order?.symbol ?? payout?.symbol;
    toast({ title, body, note, kind: bad ? 'error' : 'info', keep: kind !== 'placed', onClick: symbol && a.kind === 'paper' ? () => charts.host?.setSymbol(symbol) : undefined });
  }
  if ((kind === 'filled' || kind === 'margin_call') && options.flag('sound')) chime(fill?.side === 'buy');
  if (options.flag('system') && document.hidden && kind !== 'placed' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, { body: [body, note].filter(Boolean).join('\n'), tag: `paper:${order?.id ?? payout?.symbol ?? ''}` });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Phones only allow notifications from a service worker.
    }
  }
}

/** Tells of fills and refusals: in the page, by sound, and by the system when the tab is hidden. */
export const registerPaperMessages = (): (() => void) => paper.events.on('happened', ({ account, event }) => say(account, event));

export async function askForNotifications(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'default') await Notification.requestPermission().catch(() => undefined);
  return Notification.permission === 'granted';
}
