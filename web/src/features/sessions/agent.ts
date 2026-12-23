/** What a browser says of itself, as far as it can be told from its `User-Agent`. */
export interface Device {
  browser: string;
  os: string;
  /** Major version of the browser, '' when unknown */
  version: string;
  phone: boolean;
}

// The first that fits: most browsers also name the ones they come from.
const BROWSERS: ReadonlyArray<[string, RegExp]> = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /\b(?:OPR|Opera)\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:HeadlessChrome|Chrome|CriOS|Chromium)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+)[\d.]* (?:Mobile\/\w+ )?Safari\//],
];

const SYSTEMS: ReadonlyArray<[string, RegExp]> = [
  ['iPhone', /\biPhone\b/],
  ['iPad', /\biPad\b/],
  ['Android', /\bAndroid\b/],
  ['Windows', /\bWindows\b/],
  ['ChromeOS', /\bCrOS\b/],
  ['macOS', /\bMac OS X\b/],
  ['Linux', /\bLinux\b/],
];

export function deviceOf(agent: string): Device {
  let [browser, version] = ['', ''];
  for (const [name, re] of BROWSERS) {
    const m = re.exec(agent);
    if (!m) continue;
    [browser, version] = [name, m[1]];
    break;
  }
  const os = SYSTEMS.find(([, re]) => re.test(agent))?.[0] ?? '';
  return { browser, version, os, phone: os === 'iPhone' || (os === 'Android' && /\bMobile\b/.test(agent)) };
}
