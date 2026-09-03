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
| Docs-as-code | `.regbuild/requirements.json`, `.regbuild/risk-controls.json`, verbatim |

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

## Licence

Apache-2.0. See `LICENSE`.

---

Part of [RegBuild](https://regbuild.regops.systems), a module of the RegOps
suite. This repository is a published copy: the source of truth is the
`collector/` directory of the RegBuild application repository, and the two are
kept in step by a one-way sync.
