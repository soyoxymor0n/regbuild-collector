import { sortBy } from './canonical.js';
import { readCommits } from './git.js';
import { readDocs } from './docs.js';

/**
 * The CI gate - `regbuild-collect --check`.
 *
 * Everything here reads only what the checkout already declares: commit
 * trailers and `.regbuild/*.json`. No network call, no server, no API - the
 * same boundary the rest of the collector respects (README "What it never
 * reads or sends"). That is what makes it usable in a pipeline that cannot
 * reach the internet at all.
 *
 * `--check` on its own only REPORTS; nothing in this module decides whether a
 * pipeline fails. `bin/regbuild-collect.js` turns findings into an exit code,
 * and only when the caller passes `--strict`. Report-only is the default on
 * purpose: gating on a trace nobody has ratified yet gets the tool switched
 * off in week one (docs/setup/02-features.md slice S5).
 *
 * Every finding is built from facts already produced by `git.js` and
 * `docs.js`, so it inherits their promise: a path, a sha or a docs-as-code id
 * may appear, never a commit body, a requirement's free-text field, or a file
 * beyond what those readers already touch.
 */

/** A note from `git.js` reporting a relation that missed the trailer block. */
const ORPHAN_NOTE = /^([0-9a-f]{4,40}): a "([a-z-]+)" line sits outside the commit's trailer block/;

/**
 * @typedef {{ rule: string, locator: string, message: string }} Finding
 */

/**
 * Split a flattened trailer value (`git.js` joins multi-value trailers with a
 * comma) back into its targets.
 *
 * @param {string} joined
 * @returns {string[]}
 */
function trailerTargets(joined) {
  return joined
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Read the checkout's own declared trace and report what does not add up.
 *
 * Never throws. A reader that dies inside somebody's pipeline is a reader
 * that gets removed from it - the same rule every other module in this
 * package follows, and `--check` is the one place a broken input is most
 * likely to show up first.
 *
 * @param {{ root: string, exec: (args: string[]) => string | null,
 *   read?: (path: string) => string, maxCommits?: number }} options
 * @returns {{ findings: Finding[], notes: string[] }}
 */
export function collectFindings(options) {
  const { root, exec, read, maxCommits } = options;
  const commits = readCommits(exec, { maxCommits });
  const docs = read ? readDocs(root, read) : readDocs(root);

  /** @type {Finding[]} */
  const findings = [];
  /** @type {string[]} */
  const notes = [];

  // A relation written above the trailer block never became a link. `git.js`
  // already found this while parsing the log; surface it as a finding rather
  // than reparsing commit bodies here, which would mean carrying them past
  // the one function allowed to see them.
  for (const note of commits.notes) {
    const match = ORPHAN_NOTE.exec(note);
    if (match) {
      findings.push({
        rule: 'orphaned-relation',
        locator: match[1],
        message: `a "${match[2]}" relation is written outside the commit's trailer block and was not recorded as a link`,
      });
    } else {
      notes.push(note);
    }
  }
  notes.push(...docs.notes);

  const requirementDocs = docs.facts.filter((f) => f.docType === 'requirement');
  const riskControlDocs = docs.facts.filter((f) => f.docType === 'risk-control');
  const requirementIds = new Set(requirementDocs.map((f) => f.id));
  const riskControlIds = new Set(riskControlDocs.map((f) => f.id));

  // A commit trailer names a requirement (or, for `mitigates`, a risk
  // control) that the docs-as-code files do not declare - a claim pointing at
  // nothing.
  for (const commit of commits.facts) {
    if (!commit.trailers) continue;
    const locator = commit.sha.slice(0, 8);
    for (const [relation, joined] of Object.entries(commit.trailers)) {
      const isControl = relation === 'mitigates';
      const known = isControl ? riskControlIds : requirementIds;
      const file = isControl ? 'risk-controls.json' : 'requirements.json';
      for (const target of trailerTargets(joined)) {
        if (known.has(target)) continue;
        findings.push({
          rule: 'trailer-target-undeclared',
          locator,
          message: `declares "${relation}: ${target}" but ${target} is not declared in .regbuild/${file}`,
        });
      }
    }
  }

  // A requirement declares `mitigates: ["RC-3"]` and risk-controls.json has
  // no RC-3.
  for (const req of requirementDocs) {
    const mitigates = req.fields?.mitigates;
    if (!Array.isArray(mitigates)) continue;
    for (const target of mitigates) {
      if (typeof target !== 'string' || !target || riskControlIds.has(target)) continue;
      findings.push({
        rule: 'requirement-mitigates-undeclared',
        locator: req.origin,
        message: `${req.id} declares "mitigates: ${target}" but .regbuild/risk-controls.json has no ${target}`,
      });
    }
  }

  // A duplicate id inside one docs-as-code file. Two entries with the same id
  // is not the collector's to resolve, only to name.
  /** @type {Map<string, Map<string, number>>} */
  const idCountsByOrigin = new Map();
  for (const fact of docs.facts) {
    const byId = idCountsByOrigin.get(fact.origin) ?? new Map();
    byId.set(fact.id, (byId.get(fact.id) ?? 0) + 1);
    idCountsByOrigin.set(fact.origin, byId);
  }
  for (const [origin, byId] of idCountsByOrigin) {
    for (const [id, count] of byId) {
      if (count < 2) continue;
      findings.push({
        rule: 'duplicate-id',
        locator: origin,
        message: `${id} is declared ${count} times`,
      });
    }
  }

  // A risk control nothing declares it realises - not a requirement's
  // `mitigates` list, not a commit's `Mitigates:` trailer.
  const realised = new Set();
  for (const req of requirementDocs) {
    const mitigates = req.fields?.mitigates;
    if (!Array.isArray(mitigates)) continue;
    for (const target of mitigates) if (typeof target === 'string' && target) realised.add(target);
  }
  for (const commit of commits.facts) {
    if (!commit.trailers?.mitigates) continue;
    for (const target of trailerTargets(commit.trailers.mitigates)) realised.add(target);
  }
  const originByRiskControl = new Map(riskControlDocs.map((f) => [f.id, f.origin]));
  for (const id of riskControlIds) {
    if (realised.has(id)) continue;
    findings.push({
      rule: 'risk-control-unrealised',
      locator: originByRiskControl.get(id) ?? '.regbuild/risk-controls.json',
      message: `nothing declares that it realises ${id}`,
    });
  }

  return {
    findings: sortBy(findings, (f) => f.rule, (f) => f.locator, (f) => f.message),
    notes: [...new Set(notes)].sort(),
  };
}

/**
 * One line per finding, readable in a CI log: what rule, where, what is
 * wrong. Never the underlying file content.
 *
 * @param {readonly Finding[]} findings
 * @returns {string[]}
 */
export function formatFindings(findings) {
  return findings.map((f) => `${f.rule} ${f.locator}: ${f.message}`);
}

/**
 * `--check` alone always exits 0: report-only is the deliberate default. Only
 * `--strict` turns a non-empty finding list into a failing pipeline step, and
 * it changes nothing else - not which findings are produced, not their order.
 *
 * @param {readonly Finding[]} findings
 * @param {boolean} strict
 * @returns {number}
 */
export function exitCode(findings, strict) {
  return strict && findings.length > 0 ? 1 : 0;
}

/**
 * A one-line summary count for the end of the CI log.
 *
 * @param {readonly Finding[]} findings
 * @returns {string}
 */
export function summarizeFindings(findings) {
  if (findings.length === 0) return 'regbuild check: 0 findings';
  /** @type {Record<string, number>} */
  const byRule = {};
  for (const f of findings) byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
  const per = Object.keys(byRule)
    .sort()
    .map((rule) => `${byRule[rule]} ${rule}`)
    .join(', ');
  return `regbuild check: ${findings.length} finding${findings.length === 1 ? '' : 's'} (${per})`;
}
