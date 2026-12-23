import { defineMessages, t } from '../../core/i18n';

// Apart from ./messages: the list of alerts needs these names, and nothing else of the profiles.
export default defineMessages({
  en: {
    'profile.session.Asia': 'Asia',
    'profile.session.London': 'London',
    'profile.session.New York': 'New York',
    'profile.level.poc': 'POC',
    'profile.level.vah': 'VAH',
    'profile.level.val': 'VAL',
    'profile.level.single': 'Single prints',
    'profile.level.poorHigh': 'Poor high',
    'profile.level.poorLow': 'Poor low',
  },
  zh: {
    'profile.session.Asia': '亚洲',
    'profile.session.London': '伦敦',
    'profile.session.New York': '纽约',
    'profile.level.poc': 'POC',
    'profile.level.vah': 'VAH',
    'profile.level.val': 'VAL',
    'profile.level.single': '单印',
    'profile.level.poorHigh': '弱高点',
    'profile.level.poorLow': '弱低点',
  },
});

const KNOWN = ['Asia', 'London', 'New York'];

/** The three a chart begins with are called as in the language of the page; the owner's own names stay. */
export const sessionName = (name: string): string => (KNOWN.includes(name) ? t(`profile.session.${name}`) : name);
