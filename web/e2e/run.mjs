// node web/e2e/run.mjs [spec …]   — without names all specs. Needs "make web fixture" (or web/dist and bin/chartwick-fixture).
// CHARTWICK_E2E_MORE names a second folder with specs of your own. They run like the others; what they import from here
// they find in CHARTWICK_E2E: const { until } = await import(`${process.env.CHARTWICK_E2E}/lib.mjs`);
import { spawnSync } from 'node:child_process';
import { appendFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, ROOT, startServer, Test } from './lib.mjs';
import { share } from './shares.mjs';

// A network of its own with nothing but this machine in it: a change of the real one breaks off requests in every
// open page (net::ERR_NETWORK_CHANGED), and no spec should reach the internet. Where the system refuses, it goes without.
if (!process.env.CHARTWICK_E2E_NET && process.execve && spawnSync('unshare', ['-Urn', 'true']).status === 0) {
  const unshare = spawnSync('sh', ['-c', 'command -v unshare']).stdout.toString().trim();
  const inside = ['sh', '-c', 'ip link set lo up && exec "$@"', 'sh', process.execPath, ...process.argv.slice(1)];
  process.execve(unshare, ['unshare', '-Urn', ...inside], { ...process.env, CHARTWICK_E2E_NET: 'own' });
}
if (process.env.CHARTWICK_E2E_NET !== 'own') console.warn('these specs run in the real network, not in one of their own');

process.env.CHARTWICK_E2E = pathToFileURL(join(ROOT, 'web/e2e')).href;
const dir = join(ROOT, 'web/e2e/specs');
const specs = (folder) => readdirSync(folder).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4));
const more = process.env.CHARTWICK_E2E_MORE ? resolve(process.env.CHARTWICK_E2E_MORE) : '';
const own = more ? specs(more) : [];
const both = own.filter((n) => specs(dir).includes(n));
if (both.length > 0) throw new Error(`in both folders: ${both.join(', ')}`);
const all = [...specs(dir), ...own].sort();
const wanted = process.argv.slice(2);
// "contextmenu*" also runs "contextmenu-input" and the like.
// Those in long/ take hours and run only when they are named.
const long = specs(join(dir, '../long'));
const chosen = wanted.length > 0 ? all.filter((n) => wanted.some((w) => (w.endsWith('*') ? n.startsWith(w.slice(0, -1)) : n === w))).concat(long.filter((n) => wanted.includes(n))) : all;
if (chosen.length === 0) throw new Error(`no such spec; there are: ${all.join(', ')}; long ones: ${long.join(', ')}`);

// CHARTWICK_SHARD=2/10 runs the second of ten shares; CHARTWICK_AGAIN=1 runs what failed once more, and only what fails twice counts.
const twice = !['', '0', undefined].includes(process.env.CHARTWICK_AGAIN);
const names = process.env.CHARTWICK_SHARD ? share(chosen, process.env.CHARTWICK_SHARD) : chosen;

const browser = await launch();
/** Runs one spec; what went wrong, or null. */
async function one(name, out = name) {
  console.log(out);
  const start = Date.now();
  const spec = await import(pathToFileURL(join(own.includes(name) ? more : long.includes(name) ? join(dir, '../long') : dir, `${name}.mjs`)).href);
  const server = await startServer(spec.serverArgs, spec.serverEnv);
  const t = new Test(out, server, browser);
  try {
    await spec.default(t);
    await t.settled();
    if (t.problems.length > 0) throw new Error(`errors in the page:\n${t.problems.join('\n')}`);
    console.log(`  passed (${Math.round((Date.now() - start) / 1000)} s)`);
    return null;
  } catch (err) {
    console.error(`  FAILED ${err.stack ?? err}`);
    for (const c of t.pages) for (const p of c.pages()) await t.shot(p, 'failed').catch(() => undefined);
    if (t.problems.length > 0) console.error(t.problems.join('\n'));
    return String(err.message ?? err);
  } finally {
    await t.close();
    await server.stop();
  }
}
/** On GitHub a line on the page of the run, which everybody can read, and one in its summary; the log is only for who has signed in. */
function tell(kind, title, text) {
  const plain = text.replace(/\x1b\[\d+m/g, '').slice(0, 600);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- **${title}**: \`${plain.split('\n')[0].replaceAll('`', "'")}\`\n`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::${kind} title=${title}::${plain.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
}
let failed = 0;
const again = [];
for (const name of names) {
  const why = await one(name);
  if (why === null) continue;
  if (twice) again.push([name, why]);
  else failed++;
}
for (const [name, first] of again) {
  const why = await one(name, `${name}-again`);
  if (why !== null) failed++;
  tell(why === null ? 'warning' : 'error', why === null ? `${name} failed once and passed the second time` : `${name} failed twice`, why ?? first);
  if (why === null) console.log(`  ${name} is not steady: it had failed with ${first}`);
}
await browser.close();
console.log(failed ? `${failed} of ${names.length} specs failed` : `${names.length} specs passed`);
process.exit(failed ? 1 : 0);
