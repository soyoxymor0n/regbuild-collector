#!/usr/bin/env node
/**
 * regbuild-collect - read a checkout, write a fact bundle.
 *
 *   regbuild-collect --product <key> --source <key> [--root .] [--out bundle.json]
 *   regbuild-collect --check [--strict] [--root .] [--max-commits N]
 *
 * Reads git metadata and the manifests the build resolved. Writes identifiers,
 * hashes, versions and counts. Never reads source, never sends anything: this
 * command produces a FILE. Uploading it is a separate step on purpose, because
 * a regulated build agent often cannot reach the internet at all, and the two
 * halves have to be separable (`docs/setup/08-collector-and-fact-bundle.md`
 * section 7).
 *
 * `--check` is a second, unrelated mode: it inspects the checkout's own
 * declared trace (commit trailers, `.regbuild/*.json`) for inconsistencies
 * and prints findings. It is purely local - no network, no server - so it
 * runs in the same pipeline that cannot reach the internet at all.
 * **`--check` on its own always exits 0.** It only REPORTS. Gating a build on
 * a trace nobody has ratified yet is how a team switches this off in week
 * one, so failing the pipeline is an opt-in: pass `--strict` and a non-empty
 * finding list exits 1. Decide you are ready for that separately from
 * deciding you want the findings at all.
 *
 * Exit codes: without --check, 0 wrote a bundle, 1 could not. With --check,
 * 0 unless --strict is also given and there is at least one finding.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assembleBundle, assertNoLeakage, serialiseBundle } from '../src/bundle.js';
import { collectFindings, exitCode, formatFindings, summarizeFindings } from '../src/check.js';
import { readDocs } from '../src/docs.js';
import { readCommits } from '../src/git.js';
import { readManifests } from '../src/scan.js';

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const at = argv.indexOf(`--${name}`);
  return at !== -1 && argv[at + 1] ? argv[at + 1] : fallback;
};

const check = argv.includes('--check');
const strict = argv.includes('--strict');
const root = resolve(flag('root', '.'));
// Bounded by default. A decade of history is the expensive pass, and a
// collector that hangs is a collector that gets removed from the pipeline
// (docs/setup/08-collector-and-fact-bundle.md section 7). --max-commits 0 asks
// for all of it, deliberately.
const maxCommits = flag('max-commits') === '0' ? 0 : Number(flag('max-commits', '1000'));

/** Read one value from git, or null. Never throws out of here. */
function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

if (check) {
  const { findings, notes } = collectFindings({
    root,
    exec: (args) => git(args),
    maxCommits: maxCommits || undefined,
  });
  for (const note of notes) console.error(`note: ${note}`);
  for (const line of formatFindings(findings)) console.log(line);
  console.error(summarizeFindings(findings));
  if (strict && findings.length > 0) {
    console.error('failing because --strict was passed and at least one finding was reported');
  }
  process.exit(exitCode(findings, strict));
}

const productKey = flag('product');
const sourceKey = flag('source');
const out = flag('out');

if (!productKey || !sourceKey) {
  console.error(
    'Usage: regbuild-collect --product <key> --source <key> [--root .] [--out bundle.json]\n' +
      '       regbuild-collect --check [--strict] [--root .] [--max-commits N]\n' +
      '\n' +
      '--check inspects the trace already declared in this checkout (commit\n' +
      'trailers, .regbuild/*.json) and prints findings. It is report-only by\n' +
      'default and always exits 0. Add --strict once your team has ratified\n' +
      'the trace and wants a broken one to fail the build.',
  );
  process.exit(1);
}

const commit = git(['rev-parse', 'HEAD']);
const ref = git(['rev-parse', '--symbolic-full-name', 'HEAD']);
if (!commit) {
  console.error(
    `Not a git checkout, or git is unavailable: ${root}\n` +
      'A bundle without a commit cannot be attached to anything, so none is written.',
  );
  process.exit(1);
}

const manifests = readManifests(root);
// Trailers are the DECLARED half of the trace graph: a commit saying
// "Implements: REQ-014" is the engineering system stating a link, which needs
// no ratification. Paths come too, because "which code implements this" cannot
// be answered from a sha alone - and a path is a name, not content.
const commits = readCommits((args) => git(args), {
  maxCommits: maxCommits || undefined,
  withPaths: true,
});
// What has no system of record: risk controls, GSPR mappings, intended purpose.
const docs = readDocs(root);

const facts = [...manifests.facts, ...commits.facts, ...docs.facts];
const notes = [...manifests.notes, ...commits.notes, ...docs.notes];
assertNoLeakage(facts);

const bundle = assembleBundle({
  productKey,
  sourceKey,
  commit,
  ref: ref ?? 'HEAD',
  // The one field that legitimately differs between two runs of the same
  // checkout, and it is declared here once rather than read wherever a date is
  // printed - the same rule the compiler follows.
  capturedAt: new Date().toISOString(),
  facts,
});

const serialised = serialiseBundle(bundle);
if (out) writeFileSync(resolve(out), serialised);
else process.stdout.write(serialised);

for (const note of notes) console.error(`note: ${note}`);
const per = Object.entries(bundle.counts)
  .map(([kind, n]) => `${n} ${kind}`)
  .join(', ');
console.error(
  `collected ${facts.length} facts (${per}) from ${root} at ${commit.slice(0, 8)}` +
    (out ? ` -> ${out}` : ''),
);
