import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPrivate, mask } from '../src/core/privacy.ts';
import { normalize, type IdentityEntry } from '../src/core/identity.ts';

// Synthetic identities only. None of these describe a real person.
const people: IdentityEntry[] = [
  { kind: 'person_name', value: 'نورة محمد العتيبي' },
  { kind: 'person_name', value: 'Noura Mohammed Alotaibi' },
  { kind: 'email', value: 'noura@example.com' },
  { kind: 'person_name', value: 'عمر خالد الحربي' },
  { kind: 'person_name', value: 'Omar Khalid Al-Harbi' },
  { kind: 'person_name', value: 'سارة عبدالرحمن بن سعيد' },
  { kind: 'person_name', value: 'Sara Abdulrahman Bin Saeed' },
  { kind: 'phone', value: '+966 55 010 0001' },
  { kind: 'url', value: 'linkedin.com/in/omar-harbi-x1' },
  { kind: 'team_name', value: 'فريق الصقور الرقمية' },
  { kind: 'team_name', value: 'Team 7 Quokka Coders' },
  { kind: 'place', value: 'الدرعية' },
  { kind: 'organisation', value: 'جامعة الأفق للتقنية' },
  { kind: 'organisation', value: 'Zephyrine Analytics' },
];

interface LeakCase {
  label: string;
  text: string;
  /** Surface forms that must not survive masking (compared after normalisation). */
  secrets: string[];
}

const cases: LeakCase[] = [
  {
    label: 'reproduced review case',
    text: 'قادت نورة تطوير النموذج، و Noura built the API.',
    secrets: ['نورة', 'Noura'],
  },
  { label: 'Arabic first name only', text: 'نورة صممت الواجهة.', secrets: ['نورة'] },
  { label: 'Latin first name only', text: 'The API was written by Noura.', secrets: ['Noura'] },
  { label: 'family name only, with ال', text: 'تولى العتيبي الاختبار.', secrets: ['العتيبي'] },
  { label: 'family name without ال', text: 'تولى عتيبي الاختبار.', secrets: ['عتيبي'] },
  { label: 'Latin family name glued Al', text: 'Alotaibi tested it.', secrets: ['Alotaibi'] },
  { label: 'Latin Al- hyphen', text: 'Al-Otaibi tested it.', secrets: ['Otaibi'] },
  { label: 'Latin Al space', text: 'Al Otaibi tested it.', secrets: ['Otaibi'] },
  { label: 'Latin El- variant', text: 'El-Otaibi tested it.', secrets: ['Otaibi'] },
  { label: 'Latin bare family name', text: 'Otaibi owns QA.', secrets: ['Otaibi'] },
  { label: 'ة written as ه', text: 'شاركت نوره في التصميم.', secrets: ['نوره'] },
  { label: 'prefix و joined', text: 'عمل عمر ونورة معا.', secrets: ['ونورة', 'عمر'] },
  { label: 'prefix ب joined', text: 'استعنا بنورة في التحليل.', secrets: ['بنورة'] },
  { label: 'prefix ل joined', text: 'الشكر لنورة على الفكرة.', secrets: ['لنورة'] },
  { label: 'prefix ك joined', text: 'كنورة، تعلمت بايثون.', secrets: ['كنورة'] },
  { label: 'prefix لل on family name', text: 'الفضل للحربي.', secrets: ['للحربي'] },
  { label: 'prefix وال on family name', text: 'عمر والحربي.', secrets: ['والحربي', 'عمر'] },
  { label: 'final ى spelling', text: 'كتب العتيبى التقرير.', secrets: ['العتيبى'] },
  { label: 'English possessive', text: "Noura's model reached 80%.", secrets: ['Noura'] },
  { label: 'curly possessive', text: 'Omar’s API handled refunds.', secrets: ['Omar'] },
  { label: 'trailing h spelling', text: 'Nourah built the model.', secrets: ['Nourah'] },
  { label: 'Sarah vs Sara', text: 'Sarah designed it.', secrets: ['Sarah'] },
  {
    label: 'عبد compound glued and spaced',
    text: 'عبدالرحمن وعبد الرحمن.',
    secrets: ['عبدالرحمن', 'عبد الرحمن'],
  },
  {
    label: 'Abdul compound variants',
    text: 'Abdulrahman, Abdul Rahman and Abd Al-Rahman.',
    secrets: ['Abdulrahman', 'Abdul Rahman', 'Abd Al-Rahman'],
  },
  { label: 'bin and family name', text: 'Sara bin Saeed led it.', secrets: ['Sara', 'Saeed'] },
  { label: 'بن and family name', text: 'سارة بن سعيد قادت.', secrets: ['سارة', 'سعيد'] },
  {
    label: 'CV-style header',
    text: 'NOURA M. ALOTAIBI\nData Analyst | Riyadh\nnoura@example.com | +966550100001',
    secrets: ['NOURA', 'ALOTAIBI', 'noura@example.com', '550100001'],
  },
  {
    label: 'GitHub README',
    text: '# expense-app\nMaintained by Omar Al-Harbi (@omarh). See github.com/omarharbi/app',
    secrets: ['Omar', 'Harbi', '@omarh', 'github.com/omarharbi'],
  },
  {
    label: 'mixed scripts in one sentence',
    text: 'عمر و Omar و الحربي و Harbi عملوا معا.',
    secrets: ['عمر', 'Omar', 'الحربي', 'Harbi'],
  },
  { label: 'camelCase handle', text: 'Account: NouraAlotaibi on Kaggle.', secrets: ['Noura'] },
  { label: 'name with digits', text: 'user noura2024 pushed', secrets: ['noura2024'] },
  { label: 'diacritics and tatweel', text: 'نُورَة ونـــورة', secrets: ['نورة'] },
  { label: 'zero-width split name', text: 'No​ura wrote it.', secrets: ['Noura'] },
  { label: 'team name phrase', text: 'نحن فريق الصقور الرقمية.', secrets: ['الصقور'] },
  { label: 'team distinctive word', text: 'الصقور فازوا سابقا.', secrets: ['الصقور'] },
  { label: 'Latin team word', text: 'The Quokka Coders demo.', secrets: ['Quokka', 'Coders'] },
  { label: 'city', text: 'نسكن في الدرعية.', secrets: ['الدرعية'] },
  { label: 'university part', text: 'درسنا في الأفق.', secrets: ['الافق'] },
  { label: 'employer', text: 'Works at Zephyrine.', secrets: ['Zephyrine'] },
  {
    label: 'Arabic-Indic digits phone',
    text: 'رقمي ٠٥٥٠١٠٠٠٠١',
    secrets: ['0550100001', '550100001'],
  },
  { label: 'spaced phone', text: 'call 055 010 0001', secrets: ['055 010 0001'] },
  { label: 'dashed phone', text: 'call 055-010-0001', secrets: ['055-010-0001'] },
  {
    label: 'LinkedIn without scheme',
    text: 'profile linkedin.com/in/omar-harbi-x1',
    secrets: ['linkedin.com/in/omar-harbi-x1', 'harbi'],
  },
  {
    label: 'spelled-out email',
    text: 'email me: noura at gmail dot com',
    secrets: ['noura at gmail dot com', 'noura'],
  },
  {
    label: 'bracketed email',
    text: 'omar [at] example [dot] com',
    secrets: ['omar [at] example [dot] com'],
  },
];

function leaked(output: string, secrets: string[]): string[] {
  const haystack = normalize(output).toLowerCase();
  return secrets.filter((secret) => haystack.includes(normalize(secret).toLowerCase()));
}

test('leak suite has at least 30 synthetic cases', () => {
  assert.ok(cases.length >= 30, `only ${String(cases.length)} cases`);
});

for (const item of cases) {
  test(`leak: ${item.label} is masked and passes the gate afterwards`, () => {
    const output = mask(item.text, people);
    assert.deepEqual(leaked(output, item.secrets), [], output);
    assertPrivate(output, people);
  });
}

test('the final gate blocks every leak case when masking is skipped', () => {
  for (const item of cases) {
    assert.throws(() => {
      assertPrivate(JSON.stringify({ quote: item.text }), people);
    }, item.label);
  }
});

test('gate sees names hidden behind JSON escapes such as \\n', () => {
  const serialized = JSON.stringify({ quote: 'Line one\nNoura line two' });
  assert.throws(() => {
    assertPrivate(serialized, people);
  }, /known identifier/);
});

test('reproduced case with plain string identities, exactly as reported', () => {
  const ids = ['نورة محمد العتيبي', 'Noura Mohammed Alotaibi', 'noura@example.com'];
  const output = mask('قادت نورة تطوير النموذج، و Noura built the API.', ids);
  assert.ok(!output.includes('نورة') && !output.includes('Noura'), output);
  assertPrivate(output, ids);
  assert.throws(() => {
    assertPrivate('قادت نورة تطوير النموذج', ids);
  });
});

test('gate allows identity words that also appear in organiser-written baseline text', () => {
  const ids: IdentityEntry[] = [{ kind: 'organisation', value: 'Barq' }];
  const baseline = JSON.stringify({ catalog: 'Barq challenge text' });
  const payload = JSON.stringify({ catalog: 'Barq challenge text', sources: [] });
  assertPrivate(payload, ids, baseline);
  assert.throws(() => {
    assertPrivate(JSON.stringify({ catalog: 'Barq challenge text', s: 'Barq' }), ids, baseline);
  });
});

// ---------------------------------------------------------------------------------------
// False positives: ordinary Arabic and fintech text must survive.
// ---------------------------------------------------------------------------------------

const ordinary = [
  'نبني محفظة رقمية تساعد العملاء على الادخار وفهم الائتمان.',
  'سنستخدم بيانات اصطناعية وبيانات عامة فقط، ولن نستخدم بيانات عملاء حقيقية.',
  'يعتمد النموذج على تصنيف المعاملات وكشف الاحتيال في المدفوعات.',
  'The algorithm detects anomalies in binary transaction flags and alerts analysts.',
  'We analysed albums of receipts; elapsed time dropped. Total: SAR 1,500.',
  'Our team built a smart payments dashboard for the national bank use case.',
  'تخرج بن من الجامعة؟ لا، كلمة بن هنا ليست اسما. عبد وحده ليس اسما.',
  'العمر المتوسط للمستخدمين غير معروف، ونعمل على حل المشكلة.',
  'Use KYC, AML, BNPL, API, SDK, LLM, RAG, OCR, and SQL.',
  'Version 2.1 of challenge 3.2 in Track 1 · Smart Customer Experience.',
  'ASP.NET and Node.js services; see e.g. the README.',
  'The University of Data and Al-based tools are not names here.',
  'استخدمنا الذكاء الاصطناعي لتحليل الشكاوى في الجامعة والشركة.',
];

test('false positives: ordinary Arabic and fintech text is not masked', () => {
  for (const text of ordinary) {
    assert.equal(mask(text, people), normalize(text), text);
    assertPrivate(JSON.stringify({ quote: mask(text, people) }), people);
  }
});

test('false positives: connectors and short parts are never masked alone', () => {
  const ids: IdentityEntry[] = [{ kind: 'person_name', value: 'Al Bin A' }];
  const text = 'al and bin and a, binary alpha';
  assert.equal(mask(text, ids), text);
});

test('false positives: the name علي does not wipe the preposition على', () => {
  const ids: IdentityEntry[] = [{ kind: 'person_name', value: 'فيصل علي العنزي' }];
  assert.equal(mask('بناء على البيانات', ids), 'بناء على البيانات');
});

test('false positives: family name الشهري does not wipe the adjective شهرية', () => {
  const ids: IdentityEntry[] = [{ kind: 'person_name', value: 'يوسف عبدالله الشهري' }];
  assert.equal(mask('خطة شهرية', ids), 'خطة شهرية');
});

test('false positives: given name without ال does not wipe the ordinary word العمر', () => {
  assert.equal(mask('متوسط العمر ٢٥', people), normalize('متوسط العمر ٢٥'));
});
