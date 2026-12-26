// Before anything reads what the browser keeps
import './core/names';
import './core/messages';
import './styles/base.css';
import './app/app.css';
import { session } from './app/session';
import { watchInstallOffer } from './features/install/offer';

watchInstallOffer();
void session.start(document.getElementById('app') as HTMLElement);
