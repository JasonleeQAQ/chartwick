import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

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

/** A device that changes its network drops the requests under way: every import() is tried once more before it fails. */
function secondTry(): Plugin {
  const from = 'return baseModule().catch(handlePreloadError)';
  return {
    name: 'second-try',
    apply: 'build',
    transform(code, id) {
      if (id !== '\0vite/preload-helper.js') return null;
      if (!code.includes(from)) this.error('The code Vite puts around import() has changed: see secondTry() in vite.config.ts');
      return {
        code: code.replace(from, 'return baseModule().catch(() => new Promise((ok) => setTimeout(ok, 400)).then(baseModule)).catch(handlePreloadError)'),
        map: null,
      };
    },
  };
}

/**
 * One file for each of the steps the page is loaded in: Rollup alone would cut out every module that a dialog
 * shares with them, and make 45 requests of the second step. A module belongs to the first step that needs it.
 */
function parts(): (id: string, graph: { getModuleIds(): Iterable<string>; getModuleInfo(id: string): { importedIds: readonly string[] } | null }) => string | undefined {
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
  let partOf: Map<string, string> | null = null;
  return (id, graph) => {
    if (!partOf) {
      partOf = new Map();
      const ids = [...graph.getModuleIds()];
      for (const [name, file] of STEPS) {
        const add = (m: string): void => {
          if (partOf?.has(m)) return;
          partOf?.set(m, name);
          graph.getModuleInfo(m)?.importedIds.forEach(add);
        };
        ids.filter((x) => (file.endsWith('/') ? x.includes(file) : x.endsWith(file))).forEach(add);
      }
    }
    return partOf.get(id);
  };
}

/** Most the browser may have to load before the first chart shows, without the chart library: gzip, in bytes. */
const FIRST_SCREEN_LIMIT = 100_000;

/**
 * Fails the build when the first screen gets too heavy: index.html's script, src/app/boot.ts and all
 * they import statically. Load what the first picture can do without from src/app/later.ts or with import().
 */
function firstScreenBudget(): Plugin {
  return {
    name: 'first-screen-budget',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      const wanted = chunks.filter((c) => c.isEntry || c.moduleIds.some((id) => id.endsWith('/src/app/boot.ts')));
      if (wanted.length < 2) this.error('First screen: the chunk of src/app/boot.ts is not there. Has it moved?');
      for (const c of wanted) {
        for (const file of c.imports) {
          const next = chunks.find((x) => x.fileName === file);
          if (next && !wanted.includes(next) && next.name !== 'lightweight-charts') wanted.push(next);
        }
      }
      const sizes = wanted.map((c) => ({ name: c.name, size: gzipSync(c.code, { level: 9 }).length }));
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
  plugins: [secondTry(), firstScreenBudget(), precompressPlugin()],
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
    // Of the logos only those that are seen are loaded; small ones would else be part of the script.
    assetsInlineLimit: (file) => (file.includes('/ui/logos/') ? false : undefined),
    rollupOptions: {
      output: {
        manualChunks: parts(),
      },
    },
  },
});
