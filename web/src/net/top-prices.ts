import { socket } from './market';
import { TopHub } from './tops';

/** Apart from market.ts, since nothing shows them before app/later.ts is there. */
export const tops = new TopHub((symbols) => socket.subTops(symbols));
socket.events.on('top', (m) => tops.receive(m));
socket.events.on('status', (s) => tops.status(s));
