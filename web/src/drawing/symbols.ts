/** Symbols to put on a chart: icons from Lucide (ISC, see docs/THIRD-PARTY.md) and the system's own emoji. */

const files = import.meta.glob<string>(
  '/node_modules/lucide-static/icons/{heart,star,flag,bell,bookmark,thumbs-up,thumbs-down,check,x,circle-check,circle-x,circle-alert,triangle-alert,info,circle-question-mark,zap,flame,rocket,trending-up,trending-down,arrow-big-up,arrow-big-down,arrow-big-left,arrow-big-right,target,crosshair,eye,lightbulb,lock,lock-open,key,clock,calendar,alarm-clock,hourglass,dollar-sign,euro,bitcoin,coins,banknote,wallet,piggy-bank,landmark,building,briefcase,scale,shield,shield-alert,skull,bomb,anchor,sun,moon,cloud,cloud-lightning,snowflake,droplet,leaf,trophy,medal,gift,crown,gem,smile,frown,meh,angry,user,users,message-circle,megaphone,newspaper,globe,map-pin,house,activity,chart-candlestick,percent,hash,tag,pin,scissors,hammer,wrench,settings,cpu,car,plane,ship,factory,fuel,wheat}.svg',
  { query: '?raw', import: 'default', eager: true },
);

const attrs = (tag: string): Record<string, string> => Object.fromEntries(Array.from(tag.matchAll(/([\w-]+)="([^"]*)"/g), (m) => [m[1], m[2]]));

/** Path data for one element of an icon: a canvas can only draw paths. */
export function elementPath(name: string, a: Record<string, string>): string {
  const n = (key: string, dflt = 0): number => (a[key] === undefined ? dflt : Number(a[key]));
  const oval = (rx: number, ry: number): string => `M${n('cx') - rx} ${n('cy')}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`;
  switch (name) {
    case 'path':
      return a.d ?? '';
    case 'circle':
      return oval(n('r'), n('r'));
    case 'ellipse':
      return oval(n('rx'), n('ry'));
    case 'line':
      return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
    case 'polyline':
      return `M${a.points ?? ''}`;
    case 'polygon':
      return `M${a.points ?? ''}z`;
    case 'rect': {
      const [w, h, r] = [n('width'), n('height'), Math.min(n('rx', n('ry')), n('width') / 2, n('height') / 2)];
      const corner = (dx: number, dy: number): string => (r > 0 ? `a${r} ${r} 0 0 1 ${dx} ${dy}` : '');
      return `M${n('x') + r} ${n('y')}h${w - 2 * r}${corner(r, r)}v${h - 2 * r}${corner(-r, r)}h${2 * r - w}${corner(-r, -r)}v${2 * r - h}${corner(r, -r)}z`;
    }
    default:
      return '';
  }
}

const paths = new Map<string, string[]>(
  Object.entries(files).map(([file, svg]) => [
    file.replace(/^.*\/|\.svg$/g, ''),
    Array.from(svg.replace(/<svg[^>]*>/, '').matchAll(/<([a-z]+)\s([^>]*)>/g), (m) => elementPath(m[1], attrs(m[2]))).filter(Boolean),
  ]),
);

export const ICONS: readonly string[] = Array.from(paths.keys());
export const iconPaths = (name: string): readonly string[] => paths.get(name) ?? paths.get('star') ?? [];
export const iconName = (name: string): string => name.replaceAll('-', ' ');

const list = (s: string): string[] => s.trim().split(/\s+/);

export const EMOJI: Record<string, readonly string[]> = {
  smileys: list('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👹 👺 👻 👽 👾 🤖'),
  people: list('👋 🤚 ✋ 🖖 👌 🤏 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 👀 👁️ 🧠 👶 👦 👧 👨 👩 👴 👵 🙅 🙆 💁 🙋 🤦 🤷 👮 🕵️ 💂 👷 🤴 👸 🎅 🧙 🧛 🧟 🏃 💃 🕺 🧘'),
  nature: list('🐵 🐶 🐺 🦊 🐱 🦁 🐯 🐴 🦄 🐮 🐂 🐃 🐷 🐑 🐐 🐘 🐭 🐹 🐰 🐻 🐼 🐨 🐔 🐣 🐧 🐦 🦅 🦆 🦉 🐸 🐊 🐢 🐍 🐲 🐳 🐬 🐟 🦈 🐙 🦀 🐌 🦋 🐛 🐜 🐝 🐞 🕷️ 💐 🌸 🌹 🌻 🌷 🌱 🌲 🌳 🌴 🌵 🍀 🍁 🍂 🌍 🌎 🌏 🌙 ⭐ 🌟 ☀️ ⛅ ⛈️ 🌧️ ❄️ ⛄ ⚡ 🔥 💧 🌊 🌈 🌪️'),
  food: list('🍇 🍉 🍊 🍋 🍌 🍍 🍎 🍏 🍐 🍑 🍒 🍓 🥝 🍅 🥑 🍆 🥕 🌽 🌶️ 🥦 🍄 🥜 🍞 🥐 🧀 🍖 🍗 🥩 🍔 🍟 🍕 🌭 🥪 🌮 🥚 🍿 🍱 🍙 🍚 🍜 🍣 🍤 🥟 🍦 🍩 🍪 🎂 🍰 🍫 🍬 🍯 ☕ 🍵 🍶 🍾 🍷 🍸 🍹 🍺 🍻 🥂 🧊'),
  travel: list('🚗 🚕 🚌 🏎️ 🚓 🚑 🚒 🚚 🚜 🏍️ 🚲 🚂 🚆 🚇 ✈️ 🛫 🛬 🚀 🛸 🚁 ⛵ 🚤 🚢 ⚓ ⛽ 🚧 🚦 🏠 🏢 🏦 🏭 🏰 🗼 🗽 ⛩️ ⛰️ 🌋 🏝️ 🏖️ 🌅 🌃 🎢 🎪 🧭 🗺️'),
  activities: list('🎉 🎊 🎈 🎁 🎀 🏆 🏅 🥇 🥈 🥉 ⚽ 🏀 🏈 ⚾ 🎾 🏐 🎱 🏓 🥊 ⛳ 🎣 🎿 🏂 🎯 🎲 🎰 🧩 ♟️ 🃏 🎮 🎨 🎬 🎤 🎧 🎸 🎹 🥁'),
  objects: list('💰 💴 💵 💶 💷 💸 💳 🧾 💹 💎 ⚖️ 📈 📉 📊 📋 📌 📍 📎 📅 📰 📖 📝 ✏️ 🔍 🔒 🔓 🔑 🔨 ⚒️ 🛠️ ⚙️ 🔧 🧲 💣 🔪 🛡️ 🔮 🧪 🔬 🔭 📡 💡 🔦 🕯️ 🛢️ 💼 📦 ✉️ 📣 📢 🔔 🔕 ⏰ ⏳ ⌛ ⌚ 📱 💻 🖥️ 💾 📷 📺 👑 🎩 👓 💊 🚪 🛒'),
  symbols: list('❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 💢 💥 💫 💦 💨 💬 💭 💤 ✅ ❌ ❎ ⭕ 🚫 ⛔ ❗ ❓ ⚠️ ♻️ ⬆️ ↗️ ➡️ ↘️ ⬇️ ↙️ ⬅️ ↖️ ↕️ ↔️ 🔄 🔝 🔜 🆕 🆗 🆒 🆘 ➕ ➖ ➗ ✖️ ♾️ 💲 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟥 🟩 🟦 🔺 🔻 🔷 🔶 🏁 🚩 1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣'),
  flags: list('🇺🇸 🇨🇳 🇭🇰 🇯🇵 🇰🇷 🇸🇬 🇮🇳 🇪🇺 🇬🇧 🇩🇪 🇫🇷 🇮🇹 🇪🇸 🇳🇱 🇨🇭 🇸🇪 🇳🇴 🇨🇦 🇦🇺 🇳🇿 🇧🇷 🇲🇽 🇦🇷 🇿🇦 🇹🇷 🇸🇦 🇦🇪 🇮🇱 🇮🇩 🇲🇾 🇹🇭 🇻🇳 🇵🇭'),
};
