import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from './commands';

const cmd = (id: string, run: () => void | Promise<void> = () => undefined) => ({
  id,
  title: id,
  category: 'view' as const,
  run,
});

describe('command registry', () => {
  it('registers, runs with an argument and unregisters', () => {
    const r = new CommandRegistry();
    const run = vi.fn();
    const off = r.register([cmd('a', run), cmd('b')]);
    r.run('a', 5);
    expect(run).toHaveBeenCalledWith(5);
    expect(r.list().map((c) => c.id)).toEqual(['a', 'b']);
    off();
    expect(r.get('a')).toBeUndefined();
    r.run('a');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps a command that is still being loaded, and forgets one that never came', async () => {
    const r = new CommandRegistry();
    const run = vi.fn();
    let done = (): void => undefined;
    r.more = new Promise<void>((ok) => (done = ok)).then(() => void (r.more = null));
    r.run('late', 5);
    r.run('never');
    r.register(cmd('late', run));
    expect(run).not.toHaveBeenCalled();
    done();
    await r.more;
    await Promise.resolve();
    expect(run).toHaveBeenCalledExactlyOnceWith(5);
    r.run('never');
  });

  it('refuses a duplicate id', () => {
    const r = new CommandRegistry();
    r.register(cmd('a'));
    expect(() => r.register(cmd('a'))).toThrow(/already registered/);
  });

  it('does not run a command whose condition is false', () => {
    const r = new CommandRegistry();
    const run = vi.fn();
    let on = false;
    r.register({ ...cmd('a', run), when: () => on });
    r.run('a');
    expect(run).not.toHaveBeenCalled();
    expect(r.enabled('a')).toBe(false);
    on = true;
    r.run('a');
    expect(run).toHaveBeenCalledOnce();
  });

  it('reports thrown and rejected errors as events', async () => {
    const r = new CommandRegistry();
    const errors: string[] = [];
    r.events.on('error', (e) => errors.push(`${e.id}:${(e.error as Error).message}`));
    r.register([
      cmd('sync', () => {
        throw new Error('one');
      }),
      cmd('async', () => Promise.reject(new Error('two'))),
    ]);
    r.run('sync');
    r.run('async');
    await Promise.resolve();
    await Promise.resolve();
    expect(errors).toEqual(['sync:one', 'async:two']);
  });
});
