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

Four files, all optional, all read verbatim into the bundle. They exist because
half of a technical file has no system of record: requirements usually live in
a tracker, but risk controls, interfaces and safety segregation usually live in
a Word document, which is to say nowhere a machine can read.

| File | What it declares |
|---|---|
| `.regbuild/requirements.json` | Requirements, and which risk controls each one mitigates |
| `.regbuild/risk-controls.json` | Risk controls |
| `.regbuild/architecture-interfaces.json` | Interfaces between components — `id`, `from`, `to`, `description` |
| `.regbuild/architecture-segregation.json` | Segregation and software safety class — `id`, `component`, `class`, `rationale` |

Every entry needs a string `id`; the remaining keys are yours and are carried
through untouched. An entry without an id is counted and reported, never
silently dropped.

The two architecture files are the answer to a question the facts cannot
answer. A lockfile states what you depend on and a commit states what changed,
but neither states how your components talk to each other or which of them can
harm a patient — those are decisions, and IEC 62304 5.3 asks for them in
writing. Until you declare them, the architecture record reports both as gaps
by name rather than pretending they are absent because nothing exists.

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
