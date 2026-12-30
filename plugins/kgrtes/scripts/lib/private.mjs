// Raw-text check for references to the private ~/.kgrtes area.
import { mentionsKgrtesPrivate } from './paths.mjs';

// mentionsKgrtesPrivate covers `.kgrtes` spellings (trailing dot, mixed case,
// either slash). On NTFS the same directory also has an 8.3 short name
// (`KGRTES~1`) that contains no `.kgrtes` at all, so refuse that too.
export function refsKgrtesPrivate(text) {
  const s = String(text);
  return mentionsKgrtesPrivate(s) || /kgrtes~\d/i.test(s);
}
