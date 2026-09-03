/**
 * Deterministic serialisation - the collector's own copy.
 *
 * DUPLICATED from `src/domain/canonical.ts` on purpose, and the duplication is
 * guarded rather than trusted: `tests/collector-parity.test.ts` runs both
 * implementations over the same inputs and fails if they ever disagree.
 *
 * The reason is the whole point of this package. The collector has zero
 * dependencies and no build step, because its job is to be READ - a security
 * team that can read it in one sitting is a security team that says yes
 * (`docs/setup/08-collector-and-fact-bundle.md` section 1). Importing the app's
 * TypeScript would mean a build step, a dependency, and a bundle nobody can
 * audit by opening a file. That trade is worth twenty duplicated lines.
 *
 * The same call was made in the blueprint for `spoken-text.mjs`, for the same
 * reason, with the same instruction: promote it to shared code once it has
 * proven itself, not because it was written twice.
 */

/**
 * JSON with object keys in a fixed order and no incidental whitespace.
 *
 * Keys sort by code unit. Arrays keep their order, because order is data. An
 * undefined value hashes the same as an absent key, so two code paths that
 * build the same fact differently cannot produce two digests.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  const parts = [];
  for (const key of keys) {
    const entry = value[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(entry)}`);
  }
  return `{${parts.join(',')}}`;
}

/**
 * Sort by a list of key functions, first non-equal wins. Never mutates.
 *
 * @template T
 * @param {readonly T[]} items
 * @param {...((item: T) => string | number)} keys
 * @returns {T[]}
 */
export function sortBy(items, ...keys) {
  return [...items].sort((a, b) => {
    for (const key of keys) {
      const ka = key(a);
      const kb = key(b);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
    }
    return 0;
  });
}
