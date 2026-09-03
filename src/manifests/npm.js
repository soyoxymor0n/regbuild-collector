/**
 * npm lockfile reader.
 *
 * Turns an already-parsed `package-lock.json` into dependency facts. Pure: it
 * takes parsed JSON and a path, and returns facts plus NOTES. It never reads a
 * file, never touches the network, and never resolves anything itself - the
 * lockfile is the record of what the build resolved, and re-resolving would
 * produce a different, unreproducible answer.
 *
 * ## What it deliberately does not do
 *
 * **It does not guess a manufacturer.** npm lockfiles do not record a
 * publisher, so almost every entry comes back without a supplier and lands in
 * the SOUP compiler's `supplier-undeclared` gap. That is not a defect of this
 * reader, it is the true state of the evidence, and printing it is the product
 * (`docs/setup/07-evidence-integrity.md` section 6). Deriving "the npm
 * registry" or a GitHub owner from a URL would be inventing the one field IEC
 * 62304 8.1.2 actually asks for.
 *
 * **It does not silently skip a lockfile it cannot read.** A v1 lockfile
 * returns a note rather than an empty list, because zero dependencies and
 * "I could not read this" look identical in a document and mean opposite things.
 */

/**
 * @typedef {{ kind: 'dependency', ecosystem: 'npm', name: string, version: string,
 *   direct: boolean, scope: 'runtime'|'development', integrity?: string,
 *   license?: string, origin: string }} DependencyFact
 * @typedef {{ facts: DependencyFact[], notes: string[] }} ReadResult
 */

/** `node_modules/@scope/pkg` and nested copies both resolve to the package name. */
function nameFromPath(key) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  if (at === -1) return null;
  const name = key.slice(at + marker.length);
  return name.length ? name : null;
}

/**
 * @param {unknown} lock parsed package-lock.json
 * @param {string} origin path of the lockfile, relative to the checkout root
 * @returns {ReadResult}
 */
export function readNpmLock(lock, origin) {
  /** @type {DependencyFact[]} */
  const facts = [];
  /** @type {string[]} */
  const notes = [];

  if (!lock || typeof lock !== 'object') {
    return { facts, notes: [`${origin}: not a JSON object`] };
  }
  const packages = lock.packages;
  if (!packages || typeof packages !== 'object') {
    notes.push(
      `${origin}: lockfileVersion ${String(lock.lockfileVersion)} has no "packages" map. ` +
        'Only lockfile v2 and v3 are read; v1 records no integrity or scope per resolved ' +
        'package, so reading it would produce a less complete record without saying so.',
    );
    return { facts, notes };
  }

  const root = packages[''] ?? {};
  const declared = new Set([
    ...Object.keys(root.dependencies ?? {}),
    ...Object.keys(root.devDependencies ?? {}),
    ...Object.keys(root.optionalDependencies ?? {}),
    ...Object.keys(root.peerDependencies ?? {}),
  ]);

  for (const [key, entry] of Object.entries(packages)) {
    if (key === '' || !entry || typeof entry !== 'object') continue;
    // A workspace member is the customer's own code, not software of unknown
    // provenance. `link: true` marks the symlink npm writes for one.
    if (entry.link === true) continue;
    const name = nameFromPath(key);
    if (!name) continue;
    if (typeof entry.version !== 'string' || !entry.version) {
      notes.push(`${origin}: ${key} has no resolved version and was not recorded`);
      continue;
    }
    /** @type {DependencyFact} */
    const fact = {
      kind: 'dependency',
      ecosystem: 'npm',
      name,
      version: entry.version,
      direct: declared.has(name),
      // `devOptional` means "reachable only through a dev or optional edge", so
      // it is development for this purpose. Anything else ships.
      scope: entry.dev === true || entry.devOptional === true ? 'development' : 'runtime',
      origin,
    };
    if (typeof entry.integrity === 'string' && entry.integrity) fact.integrity = entry.integrity;
    if (typeof entry.license === 'string' && entry.license) fact.license = entry.license;
    facts.push(fact);
  }

  if (facts.length === 0 && notes.length === 0) {
    notes.push(`${origin}: parsed cleanly and declared no dependencies`);
  }
  return { facts, notes };
}
