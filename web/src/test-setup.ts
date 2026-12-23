import { afterEach } from 'vitest';

// Taken before a test can put a fake clock in its place.
const later = globalThis.setTimeout;

/**
 * A breath after every test. Hundreds of tests that never wait keep the worker from reading the
 * answers of the main process, and after a minute of that (on a busy machine) vitest gives up on it.
 */
afterEach(() => new Promise<void>((r) => void later(r, 0)));
