/**
 * Reading git history into commit facts.
 *
 * This is where the DECLARED half of the trace graph comes from. A commit whose
 * message ends with `Implements: REQ-014` is the engineering system stating a
 * link, and a statement is worth more than an inference: it enters the graph as
 * `declared` and needs no ratification (docs/setup/03-architecture.md section 4).
 * Everything a model proposes later is `inferred` and does need one.
 *
 * ## What leaves, and what does not
 *
 * Sha, author, date, subject, trailers, and the PATHS a commit touched. A path
 * is a name, not content - the distinction a security reviewer will probe, and
 * the line the collector contract draws in section 2. No diff, no blob, no
 * message body beyond the trailers it recognises.
 *
 * The body is deliberately NOT sent. It is free prose written by a developer
 * and is exactly where a stack trace, a customer name or a pasted snippet ends
 * up. Only the trailer block is read, and only trailers whose key is a
 * recognised relation.
 */

/** The relations a commit trailer may declare. Adding one is a schema decision. */
export const TRAILER_RELATIONS = ['implements', 'verifies', 'mitigates', 'refines'];

/**
 * A record separator no commit message can contain, and a field separator to
 * match. Newlines are legal inside a commit body, so splitting on them - the
 * obvious implementation - loses every multi-line message and silently
 * mis-attributes its trailers to the next commit.
 */
const RECORD = '\u001e';
const FIELD = '\u001f';

export const GIT_LOG_FORMAT = '%H%x1f%aI%x1f%an <%ae>%x1f%s%x1f%b%x1e';

/**
 * Parse the trailer block at the END of a commit body.
 *
 * Only the trailing run of `Key: value` lines counts. A `Implements:` written
 * halfway down a paragraph is prose, not a trailer, and treating it as one
 * would let an offhand mention become a regulatory claim.
 *
 * @param {string} body
 * @returns {Record<string, string[]>} lower-cased relation -> values
 */
export function parseTrailers(body) {
  /** @type {Record<string, string[]>} */
  const trailers = {};
  for (const line of trailerBlock(body)) {
    const at = line.indexOf(':');
    const key = line.slice(0, at).trim().toLowerCase();
    if (!TRAILER_RELATIONS.includes(key)) continue;
    const values = line
      .slice(at + 1)
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (!values.length) continue;
    trailers[key] = (trailers[key] ?? []).concat(values);
  }
  return trailers;
}

/**
 * The trailing run of `Key: value` lines, and nothing above it.
 *
 * Walks BACKWARDS from the end and stops at the first line that is not a
 * trailer. Blank lines after the block are skipped; a blank line before it ends
 * it - which is git's own rule, since `git interpret-trailers` treats the final
 * paragraph as the trailer block.
 *
 * @param {string} body
 * @returns {string[]}
 */
function trailerBlock(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  let i = lines.length - 1;
  while (i >= 0 && lines[i].trim() === '') i -= 1;
  const block = [];
  for (; i >= 0; i -= 1) {
    if (!/^[A-Za-z][A-Za-z-]*:\s*\S/.test(lines[i])) break;
    block.unshift(lines[i]);
  }
  return block;
}

/**
 * Relations written OUTSIDE the trailer block.
 *
 * Found by dogfooding: RegBuild's own commit put `Implements: REQ-3` in a
 * paragraph above its attribution footer, so git's rule - and therefore this
 * parser - correctly refused to read it as a trailer, and the link silently did
 * not exist. Being strict is right; being strict AND silent is not. So the
 * claim is reported as a note, which is the same discipline the lockfile reader
 * and the docs reader already follow: never invent, never drop quietly.
 *
 * Only the relation KEY and the line's position are reported - never the line
 * itself, which is body prose and does not leave.
 *
 * @param {string} body
 * @returns {string[]} relation keys mentioned outside the block
 */
export function orphanedRelations(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const block = new Set(trailerBlock(body));
  const found = new Set();
  for (const line of lines) {
    if (block.has(line)) continue;
    const match = /^([A-Za-z][A-Za-z-]*):\s*\S/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    if (TRAILER_RELATIONS.includes(key)) found.add(key);
  }
  return [...found].sort();
}

/**
 * Turn `git log`'s output into commit facts.
 *
 * @param {string} raw output produced with GIT_LOG_FORMAT
 * @param {Record<string, string[]>} [pathsBySha] optional touched paths per sha
 * @returns {{ facts: Record<string, any>[], notes: string[] }}
 */
export function parseGitLog(raw, pathsBySha = {}) {
  /** @type {Record<string, any>[]} */
  const facts = [];
  /** @type {string[]} */
  const notes = [];
  for (const record of String(raw ?? '').split(RECORD)) {
    const trimmed = record.replace(/^[\r\n]+/, '');
    if (!trimmed.trim()) continue;
    const [sha, authoredAt, author, subject, body = ''] = trimmed.split(FIELD);
    if (!sha || !authoredAt) {
      notes.push('a commit record was malformed and was not recorded');
      continue;
    }
    const trailers = parseTrailers(body);
    for (const relation of orphanedRelations(body)) {
      notes.push(
        `${sha.slice(0, 8)}: a "${relation}" line sits outside the commit's trailer block and was ` +
          'NOT recorded as a link. Git only reads the final paragraph as trailers; move it there.',
      );
    }
    /** @type {Record<string, any>} */
    const fact = {
      kind: 'commit',
      sha,
      authoredAt,
      author,
      subject: subject ?? '',
    };
    // Only send the key when there is something in it. An empty object on every
    // commit is noise in a record somebody has to read.
    const flat = {};
    for (const [key, values] of Object.entries(trailers)) flat[key] = values.join(',');
    if (Object.keys(flat).length) fact.trailers = flat;
    const paths = pathsBySha[sha];
    if (paths && paths.length) fact.paths = paths;
    facts.push(fact);
  }
  return { facts, notes };
}

/**
 * Read commits from a checkout.
 *
 * `exec` is injected so the parsing above can be tested without a repository,
 * and so a caller can bound the history it asks for. The first full-history
 * pass is the expensive one (collector contract section 7).
 *
 * @param {(args: string[]) => string | null} exec runs git, returns stdout or null
 * @param {{ maxCommits?: number, since?: string, withPaths?: boolean }} [options]
 */
export function readCommits(exec, options = {}) {
  const args = ['log', `--format=${GIT_LOG_FORMAT}`];
  if (options.maxCommits) args.push(`-n${options.maxCommits}`);
  if (options.since) args.push(`--since=${options.since}`);
  const raw = exec(args);
  if (raw === null) {
    return { facts: [], notes: ['git log could not be read; no commit facts were collected'] };
  }
  /** @type {Record<string, string[]>} */
  const pathsBySha = {};
  if (options.withPaths) {
    const rawPaths = exec([
      'log',
      '--name-only',
      '--format=%x1e%H',
      ...(options.maxCommits ? [`-n${options.maxCommits}`] : []),
    ]);
    if (rawPaths !== null) {
      for (const chunk of rawPaths.split(RECORD)) {
        const lines = chunk.split(/\r?\n/).filter(Boolean);
        if (!lines.length) continue;
        const [sha, ...paths] = lines;
        if (paths.length) pathsBySha[sha] = paths;
      }
    }
  }
  return parseGitLog(raw, pathsBySha);
}
