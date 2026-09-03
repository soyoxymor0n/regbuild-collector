import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { readNpmLock } from './manifests/npm.js';

/**
 * Walking the checkout.
 *
 * Bounded on purpose: this runs on a build agent we do not control, on a
 * repository that may carry a decade of history and a very deep tree, and a
 * collector that hangs is a collector that gets removed from the pipeline
 * (`docs/setup/08-collector-and-fact-bundle.md` section 7).
 *
 * Only files this collector knows how to read are opened. Nothing else in the
 * tree is read, listed into the bundle, or reported anywhere.
 */

/** Directories never descended into. Not a performance list - a correctness one. */
export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.turbo',
  'vendor',
  '__pycache__',
  '.venv',
]);

const MAX_DEPTH = 8;

/**
 * Find every manifest the collector can read, relative to `root`, sorted.
 *
 * @param {string} root
 * @param {{ maxDepth?: number }} [options]
 * @returns {string[]} POSIX-style relative paths
 */
export function findManifests(root, options = {}) {
  const maxDepth = options.maxDepth ?? MAX_DEPTH;
  /** @type {string[]} */
  const found = [];
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // An unreadable directory is not fatal. The manifests we did find are
      // still true; a collector that dies on one permission error reports
      // nothing at all, which is strictly worse.
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        walk(join(dir, entry.name), depth + 1);
      } else if (entry.isFile() && entry.name === 'package-lock.json') {
        found.push(relative(root, join(dir, entry.name)).split(sep).join('/'));
      }
    }
  };
  walk(root, 0);
  return found.sort();
}

/**
 * Read every manifest under `root` into dependency facts.
 *
 * @param {string} root
 * @param {string[]} [manifests] defaults to `findManifests(root)`
 * @returns {{ facts: Record<string, any>[], notes: string[] }}
 */
export function readManifests(root, manifests) {
  const paths = manifests ?? findManifests(root);
  /** @type {Record<string, any>[]} */
  const facts = [];
  /** @type {string[]} */
  const notes = [];
  for (const path of paths) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(root, path), 'utf8'));
    } catch (error) {
      // The path is named, the reason is not quoted. A parse error message can
      // carry a fragment of the file, and file contents do not leave.
      notes.push(`${path}: could not be parsed as JSON`);
      void error;
      continue;
    }
    const result = readNpmLock(parsed, path);
    facts.push(...result.facts);
    notes.push(...result.notes);
  }
  return { facts, notes };
}
