import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { textsApart, TEXTS } from './texts-apart';

const COMPRESS_EXTS = new Set(['.js', '.css', '.html', '.svg', '.json']);

/**
 * Generates .gz and .br siblings in dist/ using Node's built-in zlib so the
 * Go server can serve precompressed embedded assets with zero extra deps.
 */
function precompressPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'precompress-assets',
    configResolved(cfg) {
      outDir = cfg.build.outDir;
    },
    closeBundle() {
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          const st = statSync(full);
          if (st.isDirectory()) {
            walk(full);
            continue;
          }
          if (!COMPRESS_EXTS.has(extname(full)) || st.size < 512) continue;
          const raw = readFileSync(full);
          writeFileSync(full + '.gz', gzipSync(raw, { level: 9 }));
          writeFileSync(
            full + '.br',
            brotliCompressSync(raw, {
              params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
            }),
          );
        }
      };
      try {
        walk(outDir);
      } catch {
        // Ignore when running tests without an output directory.
      }
    },
  };
}

/**
 * A device that changes its network drops the requests under way: every import() is tried once more before it fails.
 * What leans on app/later.ts needs its texts too, which come apart from it (texts-apart.ts).
 */
function secondTry(): Plugin {
  const from = 'return baseModule().catch(handlePreloadError)';
  const texts = '.then((m) => (deps?.some((d) => d.includes("/later-")) ? textsUnderWay().then(() => m) : m))';
  return {
    name: 'second-try',
    apply: 'build',
    transform(code, id) {
      if (id !== '\0vite/preload-helper.js') return null;
      if (!code.includes(from)) this.error('The code Vite puts around import() has changed: see secondTry() in vite.config.ts');
      return {
        code: `import { textsUnderWay } from '/src/core/texts.ts';\n${code.replace(from, `return baseModule().catch(() => new Promise((ok) => setTimeout(ok, 400)).then(baseModule))${texts}.catch(handlePreloadError)`)}`,
        map: null,
      };
    },
  };
}

/** Icons without the line breaks and the names of their classes, of which nothing here makes use; ui/icons.ts names their licence. */
function slimIcons(): Plugin {
  return {
    name: 'slim-icons',
    enforce: 'pre',
    load(id) {
      const file = id.split('?', 1)[0];
      if (!id.endsWith('.svg?raw') || !file.includes('/lucide-static/')) return null;
      const svg = readFileSync(file, 'utf8')
        .replace(/<!--.*?-->|\sclass="[^"]*"/gs, '')
        .replace(/\s+/g, ' ')
        .replace(/ ?(\/?>) ?/g, '$1')
        .trim();
      return `export default ${JSON.stringify(svg)}`;
    },
  };
}

const STEPS = [
  ['lightweight-charts', '/node_modules/lightweight-charts/'],
  ['index', '/src/main.ts'],
  ['boot', '/src/app/boot.ts'],
  // May be needed before the charts, see typesFor
  ['types', '/src/chart/types/more.ts'],
  // For signing in, too, where nothing else is loaded
  ['dialog', '/src/ui/dialog.ts'],
  ['later', '/src/app/later.ts'],
] as const;

export interface Graph {
  getModuleIds(): Iterable<string>;
  getModuleInfo(id: string): { importedIds: readonly string[] } | null;
}

/** The step each module belongs to: the first that needs it. Not in it: what is loaded at first use. */
function stepsOf(graph: Graph): Map<string, string> {
  const partOf = new Map<string, string>();
  const ids = [...graph.getModuleIds()];
  for (const [name, file] of STEPS) {
    const add = (m: string): void => {
      if (partOf.has(m)) return;
      partOf.set(m, name);
      graph.getModuleInfo(m)?.importedIds.forEach(add);
    };
    ids.filter((x) => (file.endsWith('/') ? x.includes(file) : x.endsWith(file))).forEach(add);
  }
  return partOf;
}

/**
 * One file for each of the steps the page is loaded in: Rollup alone would cut out every module that a dialog
 * shares with them, and make 45 requests of the second step.
 */
function parts(): (id: string, graph: Graph) => string | undefined {
  let partOf: Map<string, string> | null = null;
  return (id, graph) => (partOf ??= stepsOf(graph)).get(id);
}

/** Most the browser may have to load before the first chart shows, without the chart library: gzip, in bytes. */
const FIRST_SCREEN_LIMIT = 90_000;

/**
 * Fails the build when the first screen gets too heavy: index.html's script, src/app/boot.ts and all
 * they import statically, and their texts in the language that takes more. Load what the first picture can do
 * without from src/app/later.ts or with import().
 */
function firstScreenBudget(): Plugin {
  return {
    name: 'first-screen-budget',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      // Vite writes the entry into index.html when it has nothing but an import of the first.
      const wanted = ['/src/main.ts', '/src/app/boot.ts'].map((file) => chunks.find((c) => c.moduleIds.some((id) => id.endsWith(file))) ?? this.error(`First screen: the chunk of ${file} is not there. Has it moved?`));
      for (const c of wanted) {
        for (const file of c.imports) {
          const next = chunks.find((x) => x.fileName === file);
          if (next && !wanted.includes(next) && next.name !== 'lightweight-charts') wanted.push(next);
        }
      }
      const gz = (x: string | Uint8Array): number => gzipSync(x, { level: 9 }).length;
      const sizes = wanted.map((c) => ({ name: c.name, size: gz(c.code) }));
      const texts = Object.values(bundle).flatMap((c) => (c.type === 'asset' && c.names.some((n) => n.startsWith(`${TEXTS}-first-`)) ? [gz(c.source)] : []));
      if (texts.length !== 2) this.error('First screen: its texts are not there, see texts-apart.ts');
      sizes.push({ name: 'texts', size: Math.max(...texts) });
      const total = sizes.reduce((sum, c) => sum + c.size, 0);
      const kb = (n: number) => (n / 1000).toFixed(1);
      const text = `First screen: ${kb(total)} of ${kb(FIRST_SCREEN_LIMIT)} kB gzip (${sizes.map((c) => `${c.name} ${kb(c.size)}`).join(', ')})`;
      if (total <= FIRST_SCREEN_LIMIT) return this.info(text);
      const largest = wanted
        .flatMap((c) => Object.entries(c.modules))
        .sort(([, a], [, b]) => b.renderedLength - a.renderedLength)
        .slice(0, 15)
        .map(([id, m]) => `  ${kb(m.renderedLength).padStart(6)} kB  ${id.replace(/^.*\/web\//, '')}`);
      this.error(`${text}. Load something later: see src/app/later.ts. Largest modules, before minifying:\n${largest.join('\n')}`);
    },
  };
}

export default defineConfig({
  plugins: [slimIcons(), secondTry(), textsApart(stepsOf), firstScreenBudget(), precompressPlugin()],
  test: { setupFiles: ['src/test-setup.ts'] },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    // Browsers from before 2023 do without the preloading.
    modulePreload: { polyfill: false },
    // Of the logos only those that are seen are loaded; small ones would else be part of the script.
    assetsInlineLimit: (file) => (file.includes('/ui/logos/') ? false : undefined),
    rollupOptions: {
      output: {
        manualChunks: parts(),
      },
    },
  },
});
