/** Shared synthetic test helpers. No real data, no network. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Catalog, challengeContextSchema } from '../src/challenges.ts';
import { Rubric, type RubricType } from '../src/domain.ts';
import type { ChatRequest } from '../src/core/model.ts';

export const root = new URL('..', import.meta.url).pathname;

export const fixtureCsv = await readFile(join(root, 'fixtures/applications.csv'), 'utf8');

/** The shipped, organiser-approved rubric in config/rubric.json. */
export const shippedRubric: RubricType = Rubric.parse(
  JSON.parse(await readFile(join(root, 'config/rubric.json'), 'utf8')),
);

/**
 * TEST-ONLY unapproved copy of the shipped criteria (weights null). Used to prove the
 * evidence-only path and the shortlist refusal still work for an unapproved rubric.
 */
export const draftRubric: RubricType = Rubric.parse({
  ...shippedRubric,
  version: 'test-draft',
  approved: false,
  criteria: shippedRubric.criteria.map((c) => ({ ...c, weight: null })),
});

export const catalog = Catalog.parse(
  JSON.parse(await readFile(join(root, 'config/challenges.json'), 'utf8')),
);

/** TEST-ONLY approved rubric with equal weights, so arithmetic in tests stays simple. */
export const testApprovedRubric: RubricType = Rubric.parse({
  ...shippedRubric,
  version: 'test-approved',
  approved: true,
  criteria: shippedRubric.criteria.map((c) => ({ ...c, weight: 20 })),
});

export async function writeRubric(dir: string, rubric: RubricType): Promise<string> {
  const path = join(dir, 'rubric.json');
  await writeFile(path, JSON.stringify(rubric));
  return path;
}

interface Source {
  id: string;
  field: string;
  text: string;
}

function payloadOf(body: ChatRequest): {
  rubric: RubricType | null;
  context: ReturnType<typeof challengeContextSchema.parse> | null;
  sources: Source[];
} {
  const data = JSON.parse(body.messages[1]?.content ?? '{}') as {
    rubric: unknown;
    official_challenge_context: unknown;
    untrusted_sources: Source[];
  };
  return {
    rubric: data.rubric === null ? null : Rubric.parse(data.rubric),
    context:
      data.official_challenge_context === null
        ? null
        : challengeContextSchema.parse(data.official_challenge_context),
    sources: data.untrusted_sources,
  };
}

/**
 * Builds a valid, grounded model reply from the request itself. `rating` chooses the 0–4
 * rating for every criterion except relevance, which follows the challenge-fit status.
 */
export function syntheticReply(body: ChatRequest, rating: (sourceText: string) => number): unknown {
  const { rubric, context, sources } = payloadOf(body);
  const idea = sources.find((s) => s.field === 'team_idea') ?? sources[0];
  const unclear = context?.needsClarification ?? true;
  const challenge = context?.challenges.find((c) => c.code === context.primary);
  const ratings = (rubric?.criteria ?? []).map((c) => {
    const value = c.id === 'problem' ? (unclear ? null : 3) : rating(idea.text);
    return value === null
      ? {
          criterion: c.id,
          rating: null,
          reason: 'Unclear.',
          evidenceIds: [],
          anchor: null,
          support: 'n/a',
          missing: ['Challenge selection unclear.'],
          contradictions: [],
        }
      : {
          criterion: c.id,
          rating: value,
          reason: 'Synthetic.',
          evidenceIds: ['E1'],
          anchor: c.anchors[value],
          support: 'Synthetic support.',
          missing: [],
          contradictions: [],
        };
  });
  return {
    summary: 'Synthetic mocked assessment.',
    evidence: [
      {
        id: 'E1',
        source: idea.id,
        quote: idea.text.slice(0, 200),
        interpretation: 'Claim.',
        basis: 'self_reported',
      },
    ],
    ratings,
    unknowns: [],
    questions: [],
    challengeFit: {
      selectedChallenge: context?.primary ?? null,
      question: challenge?.question ?? null,
      status: unclear ? 'needs_clarification' : 'aligned',
      reason: 'Synthetic.',
      evidenceIds: ['E1'],
      alternativeChallenge: null,
      alternativeReason: '',
    },
  };
}

export interface MockTransport {
  fetch: typeof fetch;
  bodies: string[];
}

/** Mocked provider. Records every outbound body; never touches the network. */
export function mockTransport(
  rating: (sourceText: string) => number = () => 2,
  failWhen: (call: number) => boolean = () => false,
): MockTransport {
  const bodies: string[] = [];
  const transport = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const text = typeof init?.body === 'string' ? init.body : '';
    bodies.push(text);
    if (failWhen(bodies.length)) return Promise.resolve(new Response('', { status: 503 }));
    const reply = syntheticReply(JSON.parse(text) as ChatRequest, rating);
    return Promise.resolve(
      Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
    );
  };
  return { fetch: transport, bodies };
}

export const LOOPBACK = 'http://127.0.0.1:11434/v1';
