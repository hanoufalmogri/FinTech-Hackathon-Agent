/**
 * Builds the masking dictionary from registered identity values.
 *
 * Every value becomes regular-expression fragments that match it as a whole phrase, and
 * (for names, places, organisations and team names) each meaningful part on its own,
 * including common Arabic and Latin spelling variants. The same compiled matcher is used
 * by mask() and by the final gate assertPrivate(), so anything the gate can detect is
 * also something the masker removes.
 */

export type IdentityKind =
  | 'person_name'
  | 'team_name'
  | 'place'
  | 'organisation'
  | 'email'
  | 'phone'
  | 'url'
  | 'code'
  | 'custom';

export interface IdentityEntry {
  kind: IdentityKind;
  value: string;
}

/** A plain string is treated as a person name unless it looks like an email, phone or URL. */
export type IdentityInput = string | IdentityEntry;

export interface IdentityMatcher {
  /** Single words and name parts, with letter boundaries. */
  words: RegExp | null;
  /** Whole values (full names, team names, codes, emails, URLs, institutions). */
  phrases: RegExp | null;
  /** Known phone numbers, digits with any separators. */
  phones: RegExp | null;
  /** Lower-case Latin parts for detecting joined tokens such as "NouraAlotaibi". */
  latinParts: ReadonlySet<string>;
}

const ARABIC_LETTER = /\p{Script=Arabic}/u;
const LETTER = /\p{L}/gu;
const MIN_PERSON_PART = 2;
const MIN_OTHER_PART = 3;
const LONG_PHRASE = 6;

/** Connecting words never masked on their own. */
const CONNECTORS = new Set([
  'بن',
  'بنت',
  'ابن',
  'ابو',
  'ام',
  'ال',
  'عبد',
  'al',
  'el',
  'bin',
  'bint',
  'ibn',
  'abu',
  'um',
  'umm',
  'ben',
  'abd',
  'abdul',
  'abdel',
  'abdal',
  'abdu',
  'abdur',
  'de',
  'van',
  'von',
]);

/** Prefixes that join «عبد» to the following word ("عبد الله", "Abdul Rahman"). */
const ABD_PREFIX = /^(?:عبد|abd(?:ul|el|al|ol|ur|u)?)$/iu;
const ABD_GLUED_ARABIC = /^عبد(.{2,})$/u;
const ABD_GLUED_LATIN = /^abd(?:ul|el|al|ol|ur|u)?(.{3,})$/iu;

/**
 * Generic words in team, institution, place and custom values. They stay visible because
 * masking them would wipe ordinary application text. Person-name parts ignore this list.
 */
const GENERIC_WORDS = new Set([
  // Required by the task: team, the, ال (handled by stripping), numbers (handled separately).
  'فريق',
  'team',
  'the',
  // Small additions so that institutional and fintech vocabulary survives.
  'and',
  'of',
  'for',
  'in',
  'at',
  'on',
  'to',
  'with',
  'by',
  'group',
  'club',
  'university',
  'college',
  'institute',
  'school',
  'academy',
  'faculty',
  'company',
  'inc',
  'ltd',
  'llc',
  'corp',
  'holding',
  'bank',
  'national',
  'international',
  'saudi',
  'arabia',
  'kingdom',
  'king',
  'prince',
  'princess',
  'city',
  'region',
  'center',
  'centre',
  'tech',
  'technology',
  'technologies',
  'digital',
  'data',
  'smart',
  'solutions',
  'lab',
  'labs',
  'fintech',
  'finance',
  'financial',
  'pay',
  'payments',
  'innovation',
  'systems',
  'services',
  'science',
  'sciences',
  'engineering',
  'research',
  'ministry',
  'authority',
  'general',
  'جامعة',
  'جامعه',
  'كلية',
  'كليه',
  'معهد',
  'اكاديمية',
  'اكاديميه',
  'مدرسة',
  'مدرسه',
  'شركة',
  'شركه',
  'مؤسسة',
  'مؤسسه',
  'مجموعة',
  'مجموعه',
  'بنك',
  'مصرف',
  'وطني',
  'وطنية',
  'وطنيه',
  'سعودية',
  'سعوديه',
  'سعودي',
  'مملكة',
  'مملكه',
  'عربية',
  'عربيه',
  'ملك',
  'امير',
  'اميرة',
  'اميره',
  'مدينة',
  'مدينه',
  'منطقة',
  'منطقه',
  'مركز',
  'تقنية',
  'تقنيه',
  'رقمية',
  'رقميه',
  'رقمي',
  'بيانات',
  'ذكاء',
  'اصطناعي',
  'ذكي',
  'ذكية',
  'ذكيه',
  'مالية',
  'ماليه',
  'مالي',
  'حلول',
  'علوم',
  'هندسة',
  'هندسه',
  'وزارة',
  'وزاره',
  'هيئة',
  'هيئه',
  'عامة',
  'عامه',
  'في',
  'من',
  'على',
  'و',
]);

/** Words in profile URLs that do not identify anyone. */
const URL_WORDS = new Set([
  'www',
  'http',
  'https',
  'com',
  'org',
  'net',
  'linkedin',
  'github',
  'gitlab',
  'twitter',
  'behance',
  'dribbble',
  'kaggle',
  'medium',
  'in',
  'pub',
  'profile',
  'profiles',
  'user',
  'users',
  'portfolio',
  'demo',
  'dev',
  'app',
  'project',
  'projects',
  'home',
  'page',
  'site',
  'cv',
  'resume',
  'about',
]);

/** Removes invisible characters and Arabic variation so that spellings compare equal. */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function letterCount(text: string): number {
  return text.match(LETTER)?.length ?? 0;
}

function isArabic(text: string): boolean {
  return ARABIC_LETTER.test(text);
}

function splitWords(value: string): string[] {
  return normalize(value)
    .split(/[\s\-_.,،|/\\()[\]'"’:;+&]+/u)
    .filter((word) => word.length > 0);
}

function stripArabicArticle(word: string): string {
  return word.startsWith('ال') && letterCount(word) - 2 >= 3 ? word.slice(2) : word;
}

/** Generic after removing a joined prefix: «للتقنية», «والبيانات», «بالجامعة». */
function isGeneric(word: string): boolean {
  const lower = word.toLowerCase();
  const forms = [lower, lower.replace(/^[وف]?(?:لل|[بكل]?ال|[بكل])/u, '')];
  return forms.some(
    (form) => GENERIC_WORDS.has(form) || GENERIC_WORDS.has(stripArabicArticle(form)),
  );
}

function isNumeric(word: string): boolean {
  return /^\p{N}+$/u.test(word);
}

// ---------------------------------------------------------------------------------------
// Fragment builders. Each returns regular-expression source for one surface form family.
// ---------------------------------------------------------------------------------------

/**
 * Final-letter variants: ة/ه always; ي/ى only for parts of four letters or more, so that the
 * name «علي» never matches the preposition «على». Feminine forms (العتيبية) are not added
 * because they also match ordinary adjectives (الشهري → شهرية, "monthly").
 */
function arabicEnding(core: string): string {
  const last = core.slice(-1);
  const stem = escapeRegExp(core.slice(0, -1));
  if (last === 'ة' || last === 'ه') return `${stem}[ةه]`;
  if ((last === 'ي' || last === 'ى') && letterCount(core) >= 4) return `${stem}[يى]`;
  return escapeRegExp(core);
}

/** Arabic word: optional و/ف, then ب/ك/ل, then optional «ال» when allowed. */
function arabicFragment(word: string, allowArticle: boolean): string | null {
  const hadArticle = word.startsWith('ال') && word !== stripArabicArticle(word);
  const core = stripArabicArticle(word);
  if (letterCount(core) < MIN_PERSON_PART) return null;
  const body = arabicEnding(core);
  const article = hadArticle || allowArticle;
  const prefix = article ? '(?:[وف]?[بكل]?(?:ال)?|[وف]?لل)?' : '(?:[وف]?[بكل]?)?';
  return prefix + body;
}

function latinEnding(core: string): string {
  if (core.endsWith('ah')) return `${escapeRegExp(core.slice(0, -1))}h?`;
  if (core.endsWith('a')) return `${escapeRegExp(core)}h?`;
  return escapeRegExp(core);
}

/** Latin word: optional "Al-"/"El "/"Al", optional "'s" possessive. */
function latinFragment(word: string): string | null {
  const lower = word.toLowerCase();
  const article = /^(?:al|el)(.{4,})$/u.exec(lower);
  const core = article ? article[1] : lower;
  if (letterCount(core) < MIN_PERSON_PART) return null;
  return `(?:(?:al|el)[\\s-]?)?${latinEnding(core)}(?:['’]s)?`;
}

/** «عبد» + next word, matched glued or spaced, with an optional article between. */
function abdFragment(rest: string, arabic: boolean): string | null {
  const core = arabic ? stripArabicArticle(rest) : rest.replace(/^(?:al|el|ar|ur)-?/iu, '');
  if (letterCount(core) < MIN_PERSON_PART) return null;
  if (arabic) return `(?:[وف]?[بكل]?)?عبد\\s*(?:ال)?${arabicEnding(core)}`;
  const link = '(?:ul|el|al|ol|ur|u|e|a)?[\\s-]*(?:(?:al|el|ar|ur|ul|an|as|ad)[\\s-]*)?';
  return `abd${link}${latinEnding(core.toLowerCase())}(?:['’]s)?`;
}

function wordFragment(word: string, allowArabicArticle: boolean): string | null {
  return isArabic(word) ? arabicFragment(word, allowArabicArticle) : latinFragment(word);
}

function phraseFragment(value: string): string | null {
  const words = splitWords(value);
  if (!words.length || letterCount(value) + (value.match(/\d/g)?.length ?? 0) < 2) return null;
  const body = words.map(escapeRegExp).join('[\\s\\-_.,،]*');
  if (normalize(value).length >= LONG_PHRASE) return body;
  return `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
}

// ---------------------------------------------------------------------------------------
// Per-kind expansion.
// ---------------------------------------------------------------------------------------

interface Fragments {
  words: Set<string>;
  phrases: Set<string>;
  phones: Set<string>;
  latinParts: Set<string>;
}

function addLatinPart(target: Fragments, word: string): void {
  if (isArabic(word) || letterCount(word) < MIN_OTHER_PART) return;
  const lower = word.toLowerCase();
  target.latinParts.add(lower);
  const article = /^(?:al|el)(.{4,})$/u.exec(lower);
  if (article) target.latinParts.add(article[1]);
}

/** Groups «عبد»/"Abdul" with the word after it, and drops connectors. */
function nameParts(value: string): { word: string; abd: boolean }[] {
  const words = splitWords(value);
  const parts: { word: string; abd: boolean }[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (ABD_PREFIX.test(word) && i + 1 < words.length) {
      let rest = words[i + 1];
      if (/^(?:al|el|ال)$/iu.test(rest) && i + 2 < words.length) {
        rest = words[i + 2];
        i++;
      }
      parts.push({ word: rest, abd: true });
      i++;
      continue;
    }
    if (CONNECTORS.has(word.toLowerCase())) continue;
    const gluedArabic = ABD_GLUED_ARABIC.exec(word);
    const gluedLatin = isArabic(word) ? null : ABD_GLUED_LATIN.exec(word);
    const glued = gluedArabic ?? gluedLatin;
    if (glued) parts.push({ word: glued[1], abd: true });
    else parts.push({ word, abd: false });
  }
  return parts;
}

function expandPersonName(value: string, target: Fragments): void {
  const phrase = phraseFragment(value);
  if (phrase) target.phrases.add(phrase);
  nameParts(value).forEach(({ word, abd }, index) => {
    const arabic = isArabic(word);
    // «ال» is optional on family-style parts (not the given name) to avoid wiping «العمر».
    const allowArticle = index > 0 && /[يى]$/u.test(word);
    const fragment = abd ? abdFragment(word, arabic) : wordFragment(word, allowArticle);
    if (fragment) target.words.add(fragment);
    if (!abd) addLatinPart(target, word);
  });
}

function expandDistinctiveWords(value: string, target: Fragments): void {
  const phrase = phraseFragment(value);
  if (phrase) target.phrases.add(phrase);
  for (const word of splitWords(value)) {
    if (isNumeric(word) || isGeneric(word) || CONNECTORS.has(word.toLowerCase())) continue;
    if (letterCount(stripArabicArticle(word)) < MIN_OTHER_PART) continue;
    const fragment = wordFragment(word, false);
    if (fragment) target.words.add(fragment);
    addLatinPart(target, word);
  }
}

function expandEmail(value: string, target: Fragments): void {
  const phrase = phraseFragment(value);
  if (phrase) target.phrases.add(phrase);
  const local = normalize(value).split('@')[0] ?? '';
  for (const word of local.split(/[._+\-\d]+/u)) {
    if (letterCount(word) < MIN_OTHER_PART || URL_WORDS.has(word.toLowerCase())) continue;
    if (CONNECTORS.has(word.toLowerCase())) continue;
    const fragment = latinFragment(word);
    if (fragment) target.words.add(fragment);
    addLatinPart(target, word);
  }
}

function expandPhone(value: string, target: Fragments): void {
  const digits = normalize(value).replace(/\D/g, '');
  if (digits.length < 7) return;
  const tail = digits.slice(-9);
  target.phones.add(tail.split('').join('[\\s().\\-–/]*'));
}

function withScheme(link: string): string {
  return /^[a-z][a-z\d+.-]*:\/\//iu.test(link) ? link : `https://${link}`;
}

function expandUrl(value: string, target: Fragments): void {
  const link = value.trim();
  if (!link) return;
  const phrase = phraseFragment(link.replace(/^[a-z]+:\/\//iu, '').replace(/\/+$/u, ''));
  if (phrase) target.phrases.add(phrase);
  let path = link;
  if (URL.canParse(withScheme(link))) path = new URL(withScheme(link)).pathname;
  for (const segment of path.split('/')) {
    if (letterCount(segment) < MIN_OTHER_PART) continue;
    const segmentPhrase = phraseFragment(segment);
    if (segmentPhrase && segment.length >= LONG_PHRASE) target.phrases.add(segmentPhrase);
    for (const word of splitWords(segment)) {
      const lower = word.toLowerCase();
      if (letterCount(word) < MIN_OTHER_PART || URL_WORDS.has(lower) || isGeneric(word)) continue;
      const fragment = wordFragment(word, false);
      if (fragment) target.words.add(fragment);
      addLatinPart(target, word);
    }
  }
}

function inferKind(value: string): IdentityKind {
  if (/@/.test(value)) return 'email';
  if (/^[\s+\d().\-–/٠-٩۰-۹]+$/u.test(value) && /\d|[٠-٩]/u.test(value)) return 'phone';
  if (/^(?:https?:\/\/|www\.)|^[\w-]+(?:\.[\w-]+)+\//iu.test(value)) return 'url';
  return 'person_name';
}

export function toEntry(input: IdentityInput): IdentityEntry {
  return typeof input === 'string' ? { kind: inferKind(input), value: input } : input;
}

function expand(entry: IdentityEntry, target: Fragments): void {
  const value = entry.value.trim();
  if (!value) return;
  switch (entry.kind) {
    case 'person_name':
      expandPersonName(value, target);
      return;
    case 'team_name':
    case 'place':
    case 'organisation':
    case 'custom':
      expandDistinctiveWords(value, target);
      return;
    case 'email':
      expandEmail(value, target);
      return;
    case 'phone':
      expandPhone(value, target);
      return;
    case 'url':
      expandUrl(value, target);
      return;
    case 'code': {
      const phrase = phraseFragment(value);
      if (phrase) target.phrases.add(phrase);
      return;
    }
  }
}

function alternation(fragments: Set<string>): string | null {
  if (!fragments.size) return null;
  return [...fragments].sort((a, b) => b.length - a.length || a.localeCompare(b)).join('|');
}

export function compileIdentities(inputs: readonly IdentityInput[]): IdentityMatcher {
  const target: Fragments = {
    words: new Set(),
    phrases: new Set(),
    phones: new Set(),
    latinParts: new Set(),
  };
  for (const input of inputs) expand(toEntry(input), target);
  const words = alternation(target.words);
  const phrases = alternation(target.phrases);
  const phones = alternation(target.phones);
  return {
    words: words ? new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, 'giu') : null,
    phrases: phrases ? new RegExp(`(?:${phrases})`, 'giu') : null,
    phones: phones ? new RegExp(`(?<!\\d)(?:${phones})(?!\\d)`, 'gu') : null,
    latinParts: target.latinParts,
  };
}

/**
 * Several matchers applied one after another: the run-wide matcher (compiled once, shared by
 * every team) and a small matcher for one team's own team name. Keeping them separate avoids
 * compiling a copy of the large run-wide pattern for every team.
 */
export interface MatcherSet {
  matchers: readonly IdentityMatcher[];
}

/** Anything the masker and the gate accept as "the identities to look for". */
export type Identities = readonly IdentityInput[] | IdentityMatcher | MatcherSet;

export function combineMatchers(...matchers: IdentityMatcher[]): MatcherSet {
  return { matchers };
}

const cache = new WeakMap<readonly IdentityInput[], IdentityMatcher>();

/** Compiled matchers for the given identities; a plain array is compiled once and cached. */
export function matchersFor(identities: Identities): readonly IdentityMatcher[] {
  if (Array.isArray(identities)) {
    const list = identities as readonly IdentityInput[];
    let compiled = cache.get(list);
    if (!compiled) {
      compiled = compileIdentities(list);
      cache.set(list, compiled);
    }
    return [compiled];
  }
  const single = identities as IdentityMatcher | MatcherSet;
  return 'matchers' in single ? single.matchers : [single];
}

const JOINED_TOKEN = /[\p{L}\p{N}]+/gu;
const JOIN_POINTS = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

function partMatches(part: string, parts: ReadonlySet<string>): boolean {
  const lower = part.toLowerCase();
  const bare = lower.replace(/^(?:al|el)(?=.{4,})/u, '');
  const noH = (word: string): string => (word.endsWith('ah') ? word.slice(0, -1) : word);
  return [lower, bare, noH(lower), noH(bare), `${lower}h`].some((form) => parts.has(form));
}

/** True when a joined token such as "NouraAlotaibi" or "omar2024dev" contains a known part. */
export function isJoinedIdentity(token: string, parts: ReadonlySet<string>): boolean {
  const pieces = token.split(JOIN_POINTS);
  return pieces.length > 1 && pieces.some((piece) => partMatches(piece, parts));
}

export function replaceJoined(text: string, parts: ReadonlySet<string>, mark: string): string {
  if (!parts.size) return text;
  return text.replace(JOINED_TOKEN, (token) => (isJoinedIdentity(token, parts) ? mark : token));
}

export function countJoined(text: string, parts: ReadonlySet<string>): number {
  if (!parts.size) return 0;
  return (text.match(JOINED_TOKEN) ?? []).filter((t) => isJoinedIdentity(t, parts)).length;
}
