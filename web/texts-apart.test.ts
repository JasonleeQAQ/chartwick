import { rollup, type OutputAsset, type OutputChunk } from 'rollup';
import { expect, it } from 'vitest';
import { textsApart } from './texts-apart';
import type { Graph } from './vite.config';

const table = (en: string, zh: string): string => `import { defineMessages } from '/i18n.js';\nexport default defineMessages({ en: { ${en} }, zh: { ${zh} } });`;
const FILES: Record<string, string> = {
  '/i18n.js': 'export const defineMessages = (m) => (globalThis.said.push(m), m);',
  '/main.js': `import urls from 'virtual:texts'; import '/first-messages.ts'; import '/src/app/card-messages.ts'; import '/odd-messages.ts'; globalThis.urls = urls; export const more = () => Promise.all([import('/later.js'), import('/dialog.js')]);`,
  '/later.js': `import '/later-messages.ts'; import named from '/named-messages.ts'; export default named.en.n;`,
  '/dialog.js': `import '/dialog-messages.ts'; export default 1;`,
  '/first-messages.ts': table(`'a.one': 'One', 'a.b': 'It\\'s "b"'`, `'a.one': '一', 'a.b': '乙'`),
  '/src/app/card-messages.ts': table(`'card': 'Card'`, `'card': '卡'`),
  '/odd-messages.ts': `import { defineMessages } from '/i18n.js'; const x = 'X'; export default defineMessages({ en: { odd: x }, zh: { odd: x } });`,
  '/later-messages.ts': table(`'l': 'Later'`, `'l': '后来'`),
  '/named-messages.ts': table(`'n': 'Named'`, `'n': '有名'`),
  '/dialog-messages.ts': table(`'d': 'Dialog'`, `'d': '对话框'`),
};
const STEP: Record<string, string> = { '/main.js': 'index', '/first-messages.ts': 'boot', '/src/app/card-messages.ts': 'index', '/odd-messages.ts': 'index', '/later.js': 'later', '/later-messages.ts': 'later', '/named-messages.ts': 'later' };

async function build(): Promise<Array<OutputChunk | OutputAsset>> {
  const plugin = textsApart((g: Graph) => new Map([...g.getModuleIds()].flatMap((id) => (STEP[id] ? [[id, STEP[id]]] : []))));
  (plugin.configResolved as (c: unknown) => void)({ command: 'build', build: {} });
  const bundle = await rollup({
    input: '/main.js',
    treeshake: { moduleSideEffects: true },
    plugins: [{ name: 'files', resolveId: (id) => (id in FILES ? id : null), load: (id) => FILES[id] ?? null }, plugin],
  });
  return (await bundle.generate({ format: 'es', assetFileNames: '[name][extname]' })).output;
}

it('takes the tables of the first two steps out of the code, a file for each language', async () => {
  const out = await build();
  const file = (name: string): unknown => JSON.parse(String(out.find((x): x is OutputAsset => x.type === 'asset' && x.fileName === name)?.source));
  expect(file('texts-first-en.json')).toEqual({ 'a.one': 'One', 'a.b': 'It\'s "b"' });
  expect(file('texts-first-zh.json')).toEqual({ 'a.one': '一', 'a.b': '乙' });
  expect(file('texts-later-zh.json')).toEqual({ l: '后来', n: '有名' });
  const code = out.map((x) => (x.type === 'chunk' ? x.code : '')).join('\n');
  expect(code).not.toContain('__textsOf');
  for (const gone of ['One', '一', 'Later', '后来']) expect(code).not.toContain(gone);
  // In the code: what must show without the files, what is no plain table, what is used by its name, what is loaded at first use.
  for (const there of ['Card', '卡', "'X'", 'Named', '有名', 'Dialog', '对话框']) expect(code).toContain(there);
  for (const name of ['texts-first-en.json', 'texts-later-zh.json']) expect(code).toContain(name);
});
