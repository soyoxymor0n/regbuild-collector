import { canonicalJson, sortBy } from './canonical.js';

/**
 * Assembling the bundle - the only thing that crosses the trust boundary.
 *
 * The contract lives in `docs/setup/08-collector-and-fact-bundle.md`. This file
 * enforces the two properties that make it worth anything:
 *
 *   1. **Deterministic.** The same checkout produces the same bytes, apart from
 *      `capturedAt` and the signature. Facts are sorted by a declared key, and
 *      serialised through the canonical form.
 *   2. **Counted.** `counts` is emitted per fact kind so a truncated upload is
 *      detectable rather than silently short. The server re-checks it and
 *      refuses a bundle whose counts disagree with its facts.
 */

export const COLLECTOR_VERSION = '0.1.0';
export const FACT_BUNDLE_SCHEMA_VERSION = 1;

/**
 * A fact's stable identity. Mirrors `factKey` in `src/domain/factBundle.ts`;
 * the parity test pins the two together.
 *
 * @param {Record<string, any>} fact
 * @returns {string}
 */
export function factKey(fact) {
  switch (fact.kind) {
    case 'dependency':
      return `dependency:${fact.ecosystem}:${fact.name}:${fact.version}:${fact.scope ?? 'runtime'}:${fact.origin}`;
    case 'commit':
      return `commit:${fact.sha}`;
    case 'test':
      return `test:${fact.origin}:${fact.suite}:${fact.name}`;
    case 'doc':
      return `doc:${fact.docType}:${fact.id}:${fact.origin}`;
    case 'build':
      return `build:${fact.ci}:${fact.runId}`;
    default:
      // Unreachable for facts this collector produces. Kept total rather than
      // throwing: a collector that crashes inside somebody's pipeline is a
      // collector that gets removed from it.
      return `unknown:${canonicalJson(fact)}`;
  }
}

/**
 * @param {{ productKey: string, sourceKey: string, commit: string, ref: string,
 *   capturedAt: string, facts: Record<string, any>[] }} input
 * @returns {Record<string, any>}
 */
export function assembleBundle(input) {
  const facts = sortBy(input.facts, factKey);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const fact of facts) counts[fact.kind] = (counts[fact.kind] ?? 0) + 1;
  return {
    schemaVersion: FACT_BUNDLE_SCHEMA_VERSION,
    collectorVersion: COLLECTOR_VERSION,
    productKey: input.productKey,
    sourceKey: input.sourceKey,
    commit: input.commit,
    ref: input.ref,
    capturedAt: input.capturedAt,
    facts,
    counts,
  };
}

/** Serialise a bundle for upload or for writing to disk. Deterministic. */
export function serialiseBundle(bundle) {
  return canonicalJson(bundle);
}

/**
 * Everything the collector is allowed to emit, per fact kind.
 *
 * This list is the machine-readable half of the promise in section 3 of the
 * collector contract, and `assertNoLeakage` enforces it: a field nobody
 * declared here cannot reach a bundle, so adding one is a deliberate edit to a
 * short list rather than an accident inside a reader.
 */
export const ALLOWED_FIELDS = {
  dependency: [
    'kind',
    'ecosystem',
    'name',
    'version',
    'supplier',
    'direct',
    'scope',
    'integrity',
    'license',
    'origin',
  ],
  commit: ['kind', 'sha', 'authoredAt', 'author', 'subject', 'trailers', 'paths'],
  test: ['kind', 'suite', 'name', 'status', 'durationMs', 'covers', 'origin'],
  doc: ['kind', 'docType', 'id', 'origin', 'fields'],
  build: ['kind', 'ci', 'runId', 'trigger'],
};

/**
 * Refuse to emit a fact carrying a field nobody declared.
 *
 * The failure this guards is the realistic one: a reader is extended to grab
 * "just one more useful thing" from a manifest, and that thing turns out to be
 * a path, a comment or a snippet of the customer's own source. A promise about
 * what leaves a network is worth what its enforcement is worth, so this throws.
 * It is the one place in the collector where crashing is better than continuing.
 *
 * @param {readonly Record<string, any>[]} facts
 */
export function assertNoLeakage(facts) {
  for (const fact of facts) {
    const allowed = ALLOWED_FIELDS[fact.kind];
    if (!allowed) throw new Error(`collector produced an undeclared fact kind: ${fact.kind}`);
    for (const key of Object.keys(fact)) {
      if (!allowed.includes(key)) {
        throw new Error(
          `collector produced an undeclared field "${key}" on a ${fact.kind} fact. ` +
            'Every field that crosses the trust boundary is listed in ALLOWED_FIELDS; ' +
            'add it there deliberately, or do not send it.',
        );
      }
    }
  }
}
