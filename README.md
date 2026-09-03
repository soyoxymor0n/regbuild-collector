# regbuild-collect

Reads a checkout and writes a **fact bundle**: identifiers, hashes, versions,
links, counts and timestamps. **Source code does not leave your network.**

Zero dependencies, no build step, plain ESM JavaScript — what ships is what you
read. That is deliberate: this package's whole job is to be auditable in one
sitting by whoever has to approve it running inside your pipeline.

```bash
node bin/regbuild-collect.js --product <key> --source <key> [--root .] [--out bundle.json]
```

It produces a **file**. Uploading it is a separate step, on purpose: a regulated
build agent often cannot reach the internet at all, and the two halves have to
be separable.

## What it reads

| Source | What is read |
|---|---|
| Git metadata | Commit shas, authors, dates, subjects, recognised trailers, touched paths |
| Manifests and lockfiles | Resolved dependencies, versions, integrity hashes, declared licences |
| Docs-as-code | The `.regbuild/*.json` files below, verbatim |

Code structure — module names, file paths — is read as **identifiers only**. A
path is a name, not content.

## What it never reads or sends

- File contents of source, configuration or test files, in whole or in part
- Diffs, patches or blobs
- Environment variables, secrets or tokens
- Customer data or database contents
- Anything outside the declared path scope

The one deliberate exception is **commit author identity**, which a trace link's
provenance needs. A pseudonymisation mode replaces it with a stable per-product
hash for teams whose works council or DPO requires it.

These are not promises in prose. `src/bundle.js` declares `ALLOWED_FIELDS` —
every field permitted to cross the boundary, per fact kind — and
`assertNoLeakage` **throws** on anything else. It is the one place in this
package where crashing is better than continuing, because the realistic failure
is a reader extended to grab "one more useful thing" that turns out to be a
path, a comment, or a snippet of your source.

## Docs-as-code

Five files, all optional, all read verbatim into the bundle. They exist because
half of a technical file has no system of record: requirements usually live in
a tracker, but risk controls, interfaces, safety segregation and the GSPR
mapping usually live in a Word document, which is to say nowhere a machine can
read.

| File | What it declares |
|---|---|
| `.regbuild/requirements.json` | Requirements, and which risk controls each one mitigates |
| `.regbuild/risk-controls.json` | Risk controls |
| `.regbuild/architecture-interfaces.json` | Interfaces between components — `id`, `from`, `to`, `description` |
| `.regbuild/architecture-segregation.json` | Segregation and software safety class — `id`, `component`, `class`, `rationale` |
| `.regbuild/gspr.json` | MDR Annex I mapping — `id` is the clause number, plus `applicable`, `justification`, `satisfiedBy`, `standards` |

Every entry needs a string `id`; the remaining keys are yours and are carried
through untouched. An entry without an id is counted and reported, never
silently dropped.

The two architecture files are the answer to a question the facts cannot
answer. A lockfile states what you depend on and a commit states what changed,
but neither states how your components talk to each other or which of them can
harm a patient — those are decisions, and IEC 62304 5.3 asks for them in
writing. Until you declare them, the architecture record reports both as gaps
by name rather than pretending they are absent because nothing exists.

`.regbuild/gspr.json` is the same kind of answer, for the same kind of question.
Nothing in your history or your lockfiles states which General Safety and
Performance Requirement your software satisfies — that is a regulatory
judgement about your device. So you declare applicability and the answer, and
RegBuild derives only the evidence, by resolving what you cite against the
ratified trace graph:

```json
[
  {
    "id": "17",
    "applicable": true,
    "satisfiedBy": ["REQ-14", "RC-3"],
    "standards": ["IEC 62304:2006+A1:2015"]
  },
  {
    "id": "19",
    "applicable": false,
    "justification": "Not an active implantable device; no implantable component exists."
  }
]
```

- `id` is the Annex I clause number. Sub-clauses (`17.2`) are accepted; they are
  noted as outside the clause list RegBuild carries, and they answer for their
  parent clause.
- `applicable` must be a real boolean. `"yes"`, `"N/A"` or a missing field is
  reported and nothing is claimed about the clause — there is no safe direction
  to guess in.
- **An exclusion needs a `justification` the same way an inclusion needs
  evidence.** `applicable: false` on its own is a printed gap.
- `satisfiedBy` lists requirement and risk-control ids. An id nothing in the
  graph declares or references is reported by name rather than dropped, and a
  citation whose target has no ratified link implementing, verifying or
  realising it is reported as a citation with no evidence behind it.
- Anything else you put in an entry is carried through untouched.

RegBuild carries the Annex I clause numbers and headings as **reference data you
map against** — never as a statement that a clause is met, and never as the
legal text, which you read in the Official Journal. Carrying them is what lets
the checklist tell you that clause 14 has no answer; a sheet assembled only from
the clauses you remembered to list would look complete instead.

## Determinism

The same checkout produces the same bundle, byte for byte, apart from the
declared capture time. Sorted keys, sorted arrays, no map iteration order, no
locale-dependent formatting. Everything downstream rests on that.

## Trailers

A commit whose message ends with a recognised trailer declares a trace link:

```
Cap the dose

Implements: REQ-014
Verifies: REQ-014
```

Recognised: `Implements`, `Verifies`, `Mitigates`, `Refines`. **Only the final
paragraph counts** — that is git's own rule, and a relation written above a
blank line is reported as a note rather than silently recorded.

## The CI gate

```bash
node bin/regbuild-collect.js --check [--root .] [--max-commits N]
```

Inspects the checkout's own declared trace for inconsistencies: a commit
trailer naming a requirement `.regbuild/requirements.json` does not declare, a
requirement's `mitigates` list naming a risk control `.regbuild/risk-controls.json`
does not declare, a relation written outside the trailer block so git never
read it as one, a duplicate id inside a docs-as-code file, and a risk control
nothing declares it realises. Purely local - no network call, no server -
because that is what makes it usable in a pipeline that cannot reach the
internet at all.

**Report-only by default, and it stays that way until you opt in.** `--check`
on its own always exits 0; it prints findings and nothing else changes. Pass
`--strict` to exit non-zero when at least one finding is reported:

```bash
node bin/regbuild-collect.js --check --strict
```

Turn `--strict` on once your team has actually ratified the trace it is
checking. A gate that fails a build on a trace nobody agreed to yet is a gate
that gets deleted from the pipeline in week one - so the default reports, and
enforcing is a decision a team makes, not something this command decides for
them.

`workflows/regbuild-check.yml` is a copy-paste GitHub Actions workflow that
runs the report-only form on every pull request. It comments where to add
`--strict` once you are ready.

## Licence

Apache-2.0. See `LICENSE`.

---

Part of [RegBuild](https://regbuild.regops.systems), a module of the RegOps
suite. This repository is a published copy: the source of truth is the
`collector/` directory of the RegBuild application repository, and the two are
kept in step by a one-way sync.
