// Cross-platform helpers for the suite. The tests exercise POSIX-shaped
// artifacts (shell command lines, sandbox profiles, git output) and assert on
// paths, so they need one place that converts between host and POSIX form.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const isWindows = process.platform === 'win32';

/** Host path → POSIX string, for assertions on generated POSIX output. */
export const toPosix = (p) => String(p).replace(/\\/g, '/');

/** Absolute host path → file:// URL, for dynamic import(). */
export const toImportUrl = (p) => pathToFileURL(p).href;

/** Repository root, derived from this file's location. */
export const repoRoot = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The CLI entry point the spawn-based tests drive. */
export const cliEntry = () => path.join(repoRoot(), 'src', 'index.js');
