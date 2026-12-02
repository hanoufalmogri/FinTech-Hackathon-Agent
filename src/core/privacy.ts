import { createHash } from 'node:crypto';
import { fail } from './errors.ts';
import {
  countJoined,
  matchersFor,
  normalize,
  replaceJoined,
  type Identities,
  type IdentityMatcher,
} from './identity.ts';

export const MASK_VERSION = 'mask-v2';

export interface MaskableSource {
  text: string;
}

const MARK = {
  contact: '[CONTACT LINE REMOVED]',
  email: '[EMAIL REMOVED]',
  link: '[LINK REMOVED]',
  number: '[NUMBER REMOVED]',
  handle: '[HANDLE REMOVED]',
  name: '[REDACTED]',
} as const;

const AT = String.raw`(?:\s*@\s*|\s*[([{]\s*at\s*[)\]}]\s*|\s+at\s+)`;
const DOT = String.raw`(?:\s*\.\s*|\s*[([{]\s*dot\s*[)\]}]\s*|\s+dot\s+)`;
const TLD = '(?:com|net|org|edu|gov|sa|io|me|co|ai|dev|info|uk|us)';

const PATTERNS = {
  contactLine: new RegExp(
    String.raw`^.*(?:\b(?:address|passport|national id|date of birth|name|contact)\s*[:：]` +
      String.raw`|(?:العنوان|الاسم|رقم الهوية|تاريخ الميلاد)\s*[:：]).*$`,
    'gimu',
  ),
  email: /[\p{L}\p{N}._%+-]+\s*@\s*[\p{L}\p{N}.-]+\s*\.\s*[a-z]{2,}/giu,
  spelledEmail: new RegExp(
    String.raw`[\p{L}\p{N}._%+-]+${AT}[\p{L}\p{N}-]+(?:${DOT}[\p{L}\p{N}-]+)*${DOT}${TLD}` +
      String.raw`(?![\p{L}])`,
    'giu',
  ),
  url: /(?:https?:\/\/|www\.)[^\s<>"]+/giu,
  bareUrl: new RegExp(
    String.raw`(?<![\p{L}\p{N}@.\-])(?:[\p{L}\p{N}-]+\.)+` +
      String.raw`(?:(?:[a-z]{2,})(?=\/)\/[^\s<>"]*|(?:com|sa|io|me|dev|org|app|ly|xyz|link|bio)` +
      String.raw`(?![\p{L}\p{N}]))`,
    'giu',
  ),
  phone: /(?<!\d)\+?\d(?:[\s().\-–/]*\d){7,14}(?!\d)/gu,
  handle: /@[\p{L}\p{N}_-]+/gu,
} as const;

/** Patterns that the final gate re-checks. The contact-line heuristic is masking only. */
const GATE_PATTERNS: readonly RegExp[] = [
  PATTERNS.email,
  PATTERNS.spelledEmail,
  PATTERNS.url,
  PATTERNS.bareUrl,
  PATTERNS.phone,
  PATTERNS.handle,
];

function maskContacts(text: string): string {
  return text
    .replace(PATTERNS.contactLine, MARK.contact)
    .replace(PATTERNS.email, MARK.email)
    .replace(PATTERNS.spelledEmail, MARK.email)
    .replace(PATTERNS.url, MARK.link)
    .replace(PATTERNS.bareUrl, MARK.link)
    .replace(PATTERNS.phone, MARK.number)
    .replace(PATTERNS.handle, MARK.handle);
}

function maskWith(text: string, matcher: IdentityMatcher): string {
  let result = text;
  if (matcher.phones) result = result.replace(matcher.phones, MARK.number);
  if (matcher.phrases) result = result.replace(matcher.phrases, MARK.name);
  if (matcher.words) result = result.replace(matcher.words, MARK.name);
  return replaceJoined(result, matcher.latinParts, MARK.name);
}

/**
 * Masks contact details and every known identity value and part. Returns normalised text.
 * Masking is a best effort: the redacted preview and assertPrivate() remain mandatory.
 */
function maskIdentities(text: string, matchers: readonly IdentityMatcher[]): string {
  return matchers.reduce(maskWith, text);
}

export function mask(text: string, identities: Identities): string {
  const matchers = matchersFor(identities);
  const once = maskIdentities(maskContacts(normalize(text)), matchers);
  return maskIdentities(maskContacts(once), matchers);
}

/** Undo JSON string escapes that would hide a word boundary (e.g. "\nNoura"). */
function scannable(serialized: string): string {
  return normalize(
    serialized
      .replace(/\\u[0-9a-f]{4}/giu, ' ')
      .replace(/\\[nrtbf]/gu, ' ')
      .replace(/\\["\\/]/gu, ' '),
  );
}

function count(pattern: RegExp | null, text: string): number {
  if (!pattern) return 0;
  return text.match(pattern)?.length ?? 0;
}

/** Baselines (organiser text) repeat across teams; their counts are cached per matcher. */
const baselineHits = new WeakMap<IdentityMatcher, Map<string, number>>();

function cachedHits(text: string, matcher: IdentityMatcher): number {
  let cache = baselineHits.get(matcher);
  if (!cache) {
    cache = new Map();
    baselineHits.set(matcher, cache);
  }
  let hits = cache.get(text);
  if (hits === undefined) {
    hits = identityHits(text, matcher);
    if (cache.size > 256) cache.clear();
    cache.set(text, hits);
  }
  return hits;
}

function totalHits(text: string, matchers: readonly IdentityMatcher[], cached: boolean): number {
  return matchers.reduce(
    (sum, matcher) => sum + (cached ? cachedHits(text, matcher) : identityHits(text, matcher)),
    0,
  );
}

function identityHits(text: string, matcher: IdentityMatcher): number {
  return (
    count(matcher.words, text) +
    count(matcher.phrases, text) +
    count(matcher.phones, text) +
    countJoined(text, matcher.latinParts)
  );
}

/**
 * Final gate before anything leaves the machine. Blocks when the serialized payload contains
 * any known identity value or part, or any contact pattern.
 *
 * `baseline` is the same payload built with no applicant sources (system prompt, rubric,
 * official catalog). Matches that also occur there come from organiser-written text, so only
 * occurrences beyond the baseline count. Without a baseline every occurrence counts.
 */
export function assertPrivate(serialized: string, identities: Identities, baseline = ''): void {
  const matchers = matchersFor(identities);
  const text = scannable(serialized);
  const base = scannable(baseline);
  if (totalHits(text, matchers, false) > totalHits(base, matchers, true)) {
    fail('privacy_identity_detected', 'Privacy gate blocked a known identifier. Review locally.');
  }
  for (const pattern of GATE_PATTERNS) {
    if (count(pattern, text) > count(pattern, base)) {
      fail('privacy_contact_detected', 'Privacy gate blocked a contact pattern. Review locally.');
    }
  }
}

export function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function sanitizeSources<T extends MaskableSource>(
  sources: readonly T[],
  identities: Identities,
): T[] {
  const matchers = { matchers: matchersFor(identities) };
  return sources.map((source) => ({ ...source, text: mask(source.text, matchers) }));
}
