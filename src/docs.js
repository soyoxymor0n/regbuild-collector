import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Docs-as-code: the half of the trace that has no system of record.
 *
 * Requirements usually live in a tracker. Risk controls, GSPR mappings and the
 * intended-purpose sentence usually live in a Word file, which is to say
 * nowhere a machine can read. D-B6 puts those in the customer's OWN repository
 * as structured files, so the hand-written half is still versioned, diffed and
 * reviewed by the process they already have - and still a byproduct of the
 * build rather than something typed into RegBuild.
 *
 * JSON, not YAML, and that is a real constraint rather than a preference: this
 * package has zero dependencies so that a security team can read it in one
 * sitting, and a YAML parser is several thousand lines. YAML is worth adding
 * only when a customer asks and someone has decided which parser to trust.
 *
 * The files are read VERBATIM into `fields`. The customer wrote them to be
 * read, and normalising them here would mean RegBuild deciding what their own
 * risk register means.
 */

/** File name -> the docType its entries carry. Adding one is a schema decision. */
export const DOC_FILES = {
  'requirements.json': 'requirement',
  'risk-controls.json': 'risk-control',
  // IEC 62304 5.3 asks for interfaces and segregation, and neither is
  // derivable from a fact bundle: there is no import graph in one, and no
  // architectural decision record. The architecture section reports both as
  // gaps unless the customer declares them, and these are where they do it.
  // One file per doc type, because the reader maps a file to a single type
  // and a smarter reader would be a schema nobody asked for yet.
  'architecture-interfaces.json': 'architecture-interface',
  'architecture-segregation.json': 'architecture-segregation',
  // MDR Annex I. Which GSPR clause a piece of software satisfies is a
  // regulatory judgement about a device, and nothing in a git history or a
  // lockfile states one - so the GSPR checklist reads its applicability and its
  // answers from here, and derives only the evidence. An entry's `id` IS the
  // clause number ("17", or "17.2" for a sub-clause).
  'gspr.json': 'gspr',
};

/** Where the customer's structured files live, relative to the checkout root. */
export const DOCS_DIR = '.regbuild';

/**
 * @param {string} root
 * @param {(path: string) => string} [read] injectable for tests
 * @returns {{ facts: Record<string, any>[], notes: string[] }}
 */
export function readDocs(root, read = (p) => readFileSync(p, 'utf8')) {
  /** @type {Record<string, any>[]} */
  const facts = [];
  /** @type {string[]} */
  const notes = [];

  for (const [file, docType] of Object.entries(DOC_FILES)) {
    const origin = `${DOCS_DIR}/${file}`;
    let text;
    try {
      text = read(join(root, DOCS_DIR, file));
    } catch {
      // Absent is the normal case, not an error. A customer who has not
      // adopted docs-as-code yet still gets a SOUP list.
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      // The path is named; the content is not quoted. An error message is
      // content, and content does not leave.
      notes.push(`${origin}: could not be parsed as JSON`);
      continue;
    }
    if (!Array.isArray(parsed)) {
      notes.push(`${origin}: expected an array of entries`);
      continue;
    }
    let skipped = 0;
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) {
        skipped += 1;
        continue;
      }
      const { id, ...fields } = entry;
      facts.push({ kind: 'doc', docType, id, origin, fields });
    }
    if (skipped) {
      // Counted rather than silently dropped: "we read your risk register and
      // ignored four of it" is a fact somebody has to see.
      notes.push(`${origin}: ${skipped} entr${skipped === 1 ? 'y' : 'ies'} had no id and were skipped`);
    }
  }

  return { facts, notes };
}
