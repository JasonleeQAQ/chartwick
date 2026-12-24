import type { Plugin } from 'vite';
import type { Graph } from './vite.config';

type Table = Record<'en' | 'zh', Record<string, string>>;

/** The files are called texts-<part>-<language>. */
export const TEXTS = 'texts';
const LANGS = ['en', 'zh'] as const;
/** Steps of loading whose texts are taken out of the code. What is loaded at first use keeps both languages: it is small. */
const PART_OF: Record<string, string | undefined> = { index: 'first', boot: 'first', later: 'later' };
const PARTS = ['first', 'later'];
/** What the page says when these files cannot be loaded either */
const STAYS = '/src/app/card-messages.ts';
/** Round a table until its module's place is known; as a call of something unknown nothing drops it before. */
const MARK = '__textsOf';
const ID = 'virtual:texts';

interface Node {
  type: string;
  start: number;
  end: number;
}
type Call = Node & { callee: Node & { name?: string }; arguments: Array<Node & { value?: unknown }> };

/**
 * Nobody reads two languages, and the texts are a tenth of the page: the build takes the tables of `defineMessages`
 * out of the first two steps of loading and writes one file for each language, which src/core/texts.ts fetches.
 * A table must be `export default defineMessages({…})` in a file `…messages.ts`, as they all are; one with more in it
 * than plain texts, or that is used by its name, stays in the code. In tests and in development all of them do.
 */
export function textsApart(stepsOf: (graph: Graph) => Map<string, string>): Plugin {
  let build = false;
  const tables = new Map<string, Table>();
  const refs = new Map<string, string>();
  let steps = new Map<string, string>();
  /** The part whose file has the texts of this module */
  const partOf = (id: string): string | undefined => (tables.has(id) ? PART_OF[steps.get(id) ?? ''] : undefined);
  const callOf = (n: Node | undefined): Call | null => (n?.type === 'CallExpression' ? (n as Call) : null);

  return {
    name: 'texts-apart',
    enforce: 'post',
    configResolved(cfg) {
      build = cfg.command === 'build' && !cfg.build.ssr;
    },
    buildStart() {
      if (!build) return;
      tables.clear();
      for (const part of PARTS) for (const lang of LANGS) refs.set(`${part}-${lang}`, this.emitFile({ type: 'asset', name: `${TEXTS}-${part}-${lang}.json` }));
    },
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      const urls = PARTS.map((part) => `${part}: { ${LANGS.map((l) => `${l}: import.meta.ROLLUP_FILE_URL_${refs.get(`${part}-${l}`)}`).join(', ')} }`);
      return `export default { ${build ? urls.join(', ') : ''} };`;
    },
    transform(code, id) {
      if (!build || !id.endsWith('messages.ts') || id.endsWith(STAYS)) return null;
      const found = this.parse(code).body.find((n) => n.type === 'ExportDefaultDeclaration') as (Node & { declaration: Node }) | undefined;
      const call = callOf(found?.declaration);
      const [arg] = call?.arguments ?? [];
      if (!call || call.callee.name !== 'defineMessages' || !arg) return null;
      try {
        tables.set(id, new Function(`return ${code.slice(arg.start, arg.end)}`)() as Table);
      } catch {
        return null; // More than texts.
      }
      return { code: `${code.slice(0, arg.start)}${MARK}(${JSON.stringify(id)}, ${code.slice(arg.start, arg.end)})${code.slice(arg.end)}`, map: null };
    },
    buildEnd(err) {
      if (!build || err) return;
      steps = stepsOf(this);
      const ids = [...tables.keys()].sort();
      for (const part of PARTS) {
        const own = ids.filter((id) => partOf(id) === part);
        for (const lang of LANGS) this.setAssetSource(refs.get(`${part}-${lang}`) ?? '', JSON.stringify(Object.assign({}, ...own.map((id) => tables.get(id)?.[lang]))));
      }
    },
    renderChunk(code, chunk) {
      if (!code.includes(MARK)) return null;
      const cuts: Array<[number, number]> = [];
      for (const n of this.parse(code).body as Array<Node & { expression?: Node; declarations?: Array<{ init?: Node }> }>) {
        for (const call of [callOf(n.expression), ...(n.declarations ?? []).map((d) => callOf(d.init))]) {
          const mark = callOf(call?.arguments[0]);
          const [of, table] = mark?.arguments ?? [];
          if (!mark || mark.callee.name !== MARK || typeof of?.value !== 'string' || !table) continue;
          const unused = n.expression && chunk.modules[of.value]?.removedExports.includes('default');
          if (unused && partOf(of.value)) cuts.push([n.start, n.end]);
          else cuts.push([mark.start, table.start], [table.end, mark.end]);
        }
      }
      let out = code;
      for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + out.slice(to);
      if (out.includes(MARK)) this.error(`A table of texts in ${chunk.name} was not understood: see texts-apart.ts`);
      return { code: out, map: null };
    },
  };
}
