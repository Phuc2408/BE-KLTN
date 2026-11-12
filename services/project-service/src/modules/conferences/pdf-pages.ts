import { inflateSync } from 'node:zlib';

/** Inflating more than this in total is not worth it for a page count. */
const INFLATE_BUDGET_BYTES = 64 * 1024 * 1024;
const PAGE_OBJECT = /\/Type\s*\/Page(?![A-Za-z])/g;
/** `stream` that opens data, not the tail of `endstream`. */
const STREAM_START = /(?<!end)stream\r?\n/g;

export const isPdf = (bytes: Buffer): boolean =>
  bytes.subarray(0, 1024).toString('latin1').includes('%PDF-');

/**
 * Counts the page objects of a PDF without a PDF library. pdfLaTeX packs most
 * objects, the pages among them, into compressed object streams, so every
 * Flate stream is inflated and searched too. Returns null when no page is
 * found, e.g. for an encrypted file; the caller then falls back on what the
 * browser reported.
 */
export function countPdfPages(pdf: Buffer): number | null {
  const text = pdf.toString('latin1');
  let pages = text.match(PAGE_OBJECT)?.length ?? 0;
  let budget = INFLATE_BUDGET_BYTES;

  for (const start of text.matchAll(STREAM_START)) {
    const from = start.index + start[0].length;
    const to = text.indexOf('endstream', from);
    if (to < 0 || budget <= 0) break;
    // The stream's own dictionary sits between its `N 0 obj` header and `stream`.
    // Only Flate streams that are not images can hold objects worth reading.
    const header = text.lastIndexOf('obj', start.index);
    const dictionary = text.slice(Math.max(header, start.index - 4096, 0), start.index);
    if (!dictionary.includes('/FlateDecode') || dictionary.includes('/Image')) continue;
    try {
      const inflated = inflateSync(pdf.subarray(from, to), { maxOutputLength: budget });
      budget -= inflated.length;
      pages += inflated.toString('latin1').match(PAGE_OBJECT)?.length ?? 0;
    } catch {
      // Not deflate data after all, or over the budget: skip it.
    }
  }
  return pages > 0 ? pages : null;
}
