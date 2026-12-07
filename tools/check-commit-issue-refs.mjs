#!/usr/bin/env node
/**
 * check-commit-issue-refs - a feat:/fix: commit needs a #<number> in its
 * subject or body. Merge and revert commits are exempt.
 *
 *   node tools/check-commit-issue-refs.mjs <base>..<head>   a commit range (CI, PR)
 *   node tools/check-commit-issue-refs.mjs --pre-push       read git's pre-push stdin lines
 *                                                           "<local_ref> <local_sha> <remote_ref> <remote_sha>"
 *   node tools/check-commit-issue-refs.mjs --message <file> one commit message (the commit-msg hook): the cited
 *                                                           issue must EXIST in this repo (gh api, #1991)
 *
 * In --pre-push mode only refs/heads/alpha, beta and main are checked (blueprint#370). A new
 * branch (all-zero remote sha) checks only the commits that are on no remote yet.
 * The range and pre-push checks test FORMAT only. --message also asks gh whether the cited issue exists;
 * when gh cannot answer, the commit is let through with a warning, never refused on a network error.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A scope - `feat(discover):` - and a breaking `!` are still a feat/fix. The
// first version of this rule only matched the bare `feat:` and so waved through
// every scoped commit.
const FEAT_FIX = /^(feat|fix)(\([^)]*\))?!?:/i;
const ISSUE_REF = /#[0-9]+/;
const MERGE_SUBJECT = /^Merge\s/;
const REVERT_SUBJECT = /^Revert\s"/;
const ZERO = /^0+$/;
export const CHECKED_REFS = ['refs/heads/alpha', 'refs/heads/beta', 'refs/heads/main'];

// Commits that reached trunk before this rule and cannot be reworded without rewriting trunk history.
// Listed by sha prefix (owner 2026-11-28, #1522). Never add a commit made after the rule.
export const GRANDFATHERED = ['0daf499'];

/** @returns commits that break the rule */
export function findViolations(commits) {
  return commits.filter(({ sha, subject, body }) => {
    if (MERGE_SUBJECT.test(subject) || REVERT_SUBJECT.test(subject)) return false;
    if (GRANDFATHERED.some((prefix) => String(sha || '').startsWith(prefix))) return false;
    if (!FEAT_FIX.test(subject)) return false;
    return !ISSUE_REF.test(subject) && !ISSUE_REF.test(body || '');
  });
}

/**
 * Parse pre-push stdin into git-log argument lists, one per checked ref.
 * Deletions and unchecked refs are skipped. New branch => `<sha> --not --remotes`.
 */
export function rangesFromPushLines(text, refs = CHECKED_REFS) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const [, localSha, remoteRef, remoteSha] = parts;
    if (!refs.includes(remoteRef) || ZERO.test(localSha)) continue;
    if (ZERO.test(remoteSha)) out.push({ ref: remoteRef, args: [localSha, '--not', '--remotes'] });
    else out.push({ ref: remoteRef, args: [`${remoteSha}..${localSha}`], fallback: [localSha, '--not', '--remotes'] });
  }
  return out;
}

function log(args) {
  const out = execFileSync('git', ['log', '--format=%H%x1f%s%x1f%b%x1e', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.split('\x1e').map((r) => r.trim()).filter(Boolean).map((r) => {
    const [sha, subject, body] = r.split('\x1f');
    return { sha, subject: subject || '', body: body || '' };
  });
}

function report(commits) {
  const bad = findViolations(commits);
  if (!bad.length) {
    console.log(`check-commit-issue-refs: ${commits.length} commit(s) checked, all clear.`);
    return 0;
  }
  console.error(`check-commit-issue-refs: ${bad.length} commit(s) missing an issue reference:\n`);
  for (const { sha, subject } of bad) console.error(`  ${sha.slice(0, 7)}  ${subject}`);
  console.error('\nA feat:/fix: commit needs a "#<number>" for the GitHub issue it closes or advances.' +
    '\nFile one (gh issue create), then reword: git rebase -i / git commit --amend.');
  return 1;
}

/** `gh api` for one issue number in this repo; throws when gh cannot answer or the number is not there. */
function ghIssue(n) {
  execFileSync('gh', ['api', `repos/:owner/:repo/issues/${n}`, '--jq', '.number'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
}

/**
 * 'yes' the issue exists here; 'no' gh says it does not (HTTP 404); 'unknown' gh cannot say (offline, no auth).
 * `ask` is injectable for tests.
 */
export function issueState(n, ask = ghIssue) {
  try {
    ask(n);
    return 'yes';
  } catch (err) {
    return /HTTP 404|Not Found/i.test(`${err.stderr ?? ''}${err.message ?? ''}`) ? 'no' : 'unknown';
  }
}

/**
 * One commit message (the commit-msg hook). A feat/fix subject must cite an issue that exists here.
 * Merge and revert subjects and every other type pass. Returns { ok, reason?, warn? }.
 */
export function checkMessage(text, state = issueState) {
  const lines = String(text).split(/\r?\n/);
  const subject = lines[0] ?? '';
  if (MERGE_SUBJECT.test(subject) || REVERT_SUBJECT.test(subject) || !FEAT_FIX.test(subject)) return { ok: true };
  const cited = [...new Set([...lines.join('\n').matchAll(/#([0-9]+)/g)].map((m) => m[1]))];
  if (!cited.length) return { ok: false, reason: 'this feat/fix commit cites no GitHub issue (#<number>).' };
  const refs = cited.map((n) => `#${n}`).join(', ');
  const states = cited.map((n) => state(n));
  if (states.includes('yes')) return { ok: true };
  if (states.every((s) => s === 'no')) return { ok: false, reason: `no cited issue exists in this repo: ${refs}.` };
  return { ok: true, warn: `issue existence not checked (gh could not answer for ${refs}); the commit is let through` };
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const [arg] = process.argv.slice(2);
  if (!arg) {
    console.error('Usage: node tools/check-commit-issue-refs.mjs <base>..<head> | --pre-push');
    process.exit(2);
  }
  if (arg === '--message') {
    let text;
    try {
      text = readFileSync(process.argv[3] ?? '', 'utf8');
    } catch (err) {
      console.error(`commit-msg: cannot read the commit message (${err.message}); the commit is refused.`);
      process.exit(1);
    }
    const r = checkMessage(text);
    if (r.warn) console.error(`check-commit-issue-refs: ${r.warn}`);
    if (!r.ok) console.error(`commit-msg: ${r.reason}`);
    process.exit(r.ok ? 0 : 1);
  }
  if (arg === '--pre-push') {
    const commits = [];
    for (const r of rangesFromPushLines(await readStdin())) {
      try { commits.push(...log(r.args)); } catch { if (r.fallback) commits.push(...log(r.fallback)); }
    }
    process.exit(report(commits));
  }
  process.exit(report(log([arg])));
}

// <is-main> (canonical: tools/is-main.mjs; every copy must match)
function isMain(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}
// </is-main>

if (isMain(import.meta.url)) await main();
