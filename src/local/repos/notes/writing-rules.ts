/*
 * The Backend's text rules for Notes and Journal (packages/api-contracts/src/writing.ts), so a record written offline
 * is one the server would accept when it syncs. PRIVACY: these only answer yes/no; they never echo text.
 */

const TITLE_MAX = 300;
const CONTENT_MAX = 50000;
const CONTENT_BYTES_MAX = 100000;

/** writing.ts:12-13: no control characters, no lone surrogates. */
export const clean = (value: string): boolean => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(value);

/** writing.ts:14 (WritingTitle): trimmed, 1-300 characters. */
export function validTitle(title: string): boolean {
  const value = title.trim();
  return value.length > 0 && value.length <= TITLE_MAX && clean(value);
}

/** writing.ts:15-28 (WritingContentSchema): restricted Markdown, 50000 characters / 100000 bytes, no HTML, no script-like URLs. */
export function validContent(text: string): boolean {
  return (
    text.length <= CONTENT_MAX &&
    clean(text) &&
    new TextEncoder().encode(text).byteLength <= CONTENT_BYTES_MAX &&
    !/<\/?[a-z!][^>]*>/i.test(text) &&
    !/(?:javascript|vbscript|data)\s*:/i.test(text)
  );
}
