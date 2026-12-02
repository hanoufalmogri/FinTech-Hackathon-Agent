/**
 * The only path to a model. Every request passes the endpoint policy and the final privacy
 * gate on the exact bytes that would be sent. Responses are checked again before use.
 */
import { z } from 'zod';
import { EvaluatorError, fail } from './errors.ts';
import { readBounded } from './http.ts';
import type { Identities } from './identity.ts';
import { assertPrivate } from './privacy.ts';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';
const MAX_RESPONSE_BYTES = 1_000_000;

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

/**
 * OpenAI-compatible chat request. `temperature` and `response_format` are optional because
 * some providers reject them (Anthropic's compatibility endpoint rejects `json_object` and,
 * on newer Claude models, a temperature below 1). With default settings the body is
 * byte-for-byte what earlier versions sent, so existing preview hashes stay valid.
 */
export interface ChatRequest {
  model: string;
  temperature?: number;
  max_tokens: number;
  response_format?: { type: 'json_object' };
  messages: ChatMessage[];
}

// ---------------------------------------------------------------------------------------
// Request settings: provider differences, configured through .env
// ---------------------------------------------------------------------------------------

export interface RequestEnv {
  /** Unset: 0. Empty: omit the field. Otherwise a number from 0 to 2. */
  LLM_TEMPERATURE?: string;
  /** Unset or empty: true. "false" omits response_format. */
  LLM_JSON_MODE?: string;
  /** Unset or empty: 5000. Otherwise an integer from 1000 to 64000. */
  LLM_MAX_TOKENS?: string;
}

export interface RequestSettings {
  /** null means the field is left out of the request. */
  temperature: number | null;
  jsonMode: boolean;
  maxTokens: number;
}

/** The defaults used with Ollama; unchanged from earlier versions. */
export const DEFAULT_REQUEST_SETTINGS: RequestSettings = {
  temperature: 0,
  jsonMode: true,
  maxTokens: 5000,
};

function parseTemperature(value: string | undefined): number | null {
  if (value === undefined) return DEFAULT_REQUEST_SETTINGS.temperature;
  if (value.trim() === '') return null;
  const temperature = Number(value);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    fail('provider_config_invalid', 'LLM_TEMPERATURE must be empty (omit) or a number 0–2');
  }
  return temperature;
}

function parseJsonMode(value: string | undefined): boolean {
  const text = value?.trim().toLowerCase() ?? '';
  if (text === '' || text === 'true') return true;
  if (text === 'false') return false;
  fail('provider_config_invalid', 'LLM_JSON_MODE must be true or false');
}

function parseMaxTokens(value: string | undefined): number {
  const text = value?.trim() ?? '';
  if (text === '') return DEFAULT_REQUEST_SETTINGS.maxTokens;
  const maxTokens = Number(text);
  if (!Number.isInteger(maxTokens) || maxTokens < 1000 || maxTokens > 64_000) {
    fail('provider_config_invalid', 'LLM_MAX_TOKENS must be an integer 1000–64000');
  }
  return maxTokens;
}

export function resolveRequestSettings(env: RequestEnv): RequestSettings {
  return {
    temperature: parseTemperature(env.LLM_TEMPERATURE),
    jsonMode: parseJsonMode(env.LLM_JSON_MODE),
    maxTokens: parseMaxTokens(env.LLM_MAX_TOKENS),
  };
}

/**
 * How many times one team is retried within a run when its report fails validation
 * (LLM_VALIDATION_RETRIES, 0–3, default 1). Provider errors are not retried here.
 */
export function resolveValidationRetries(env: { LLM_VALIDATION_RETRIES?: string }): number {
  const text = env.LLM_VALIDATION_RETRIES?.trim() ?? '';
  if (text === '') return 1;
  const retries = Number(text);
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) {
    fail('provider_config_invalid', 'LLM_VALIDATION_RETRIES must be an integer 0–3');
  }
  return retries;
}

/** Builds the request in a fixed key order; optional fields are left out, never set to null. */
export function chatRequest(
  model: string,
  messages: ChatMessage[],
  settings: RequestSettings = DEFAULT_REQUEST_SETTINGS,
): ChatRequest {
  return {
    model,
    ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
    max_tokens: settings.maxTokens,
    ...(settings.jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
    messages,
  };
}

/** Accepts a reply wrapped in a ```json (or bare ```) code fence; returns other text as is. */
export function stripCodeFence(content: string): string {
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```\s*$/iu.exec(content);
  return fenced ? fenced[1] : content;
}

// ---------------------------------------------------------------------------------------
// Endpoint policy: local by default
// ---------------------------------------------------------------------------------------

export interface ProviderEnv {
  LLM_BASE_URL?: string;
  ALLOW_REMOTE_PROVIDER?: string;
}

export interface Endpoint {
  baseUrl: string;
  remote: boolean;
  /** Printed to the operator when a remote endpoint has been explicitly allowed. */
  warning: string | null;
}

export const REMOTE_WARNING =
  'WARNING: a non-local AI endpoint is configured. Application answers will leave this ' +
  'machine. This requires the organisers’ written approval and an updated privacy notice ' +
  'for applicants. CVs are refused for remote endpoints.';

export function isLoopback(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/u.test(host);
}

function parseEndpoint(baseUrl: string): URL {
  if (!URL.canParse(baseUrl)) fail('provider_endpoint_invalid', 'LLM_BASE_URL is not a URL');
  const url = new URL(baseUrl);
  if (url.username || url.password || url.search || url.hash) {
    fail('provider_endpoint_invalid', 'LLM_BASE_URL must not contain credentials or a query');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    fail('provider_endpoint_invalid', 'LLM_BASE_URL must use http (loopback) or https');
  }
  return url;
}

export function checkEndpoint(baseUrl: string, allowRemote: boolean): Endpoint {
  const url = parseEndpoint(baseUrl);
  if (isLoopback(url)) return { baseUrl, remote: false, warning: null };
  if (!allowRemote) {
    fail(
      'provider_remote_not_allowed',
      'Only a local (loopback) model endpoint is allowed. Application answers must not go to ' +
        'an outside AI provider. Set ALLOW_REMOTE_PROVIDER=yes only with the organisers’ ' +
        'written approval and an updated privacy notice.',
    );
  }
  if (url.protocol !== 'https:') {
    fail('provider_endpoint_invalid', 'A remote endpoint must use HTTPS');
  }
  return { baseUrl, remote: true, warning: REMOTE_WARNING };
}

export function resolveEndpoint(env: ProviderEnv): Endpoint {
  const baseUrl = env.LLM_BASE_URL?.trim() ?? '';
  return checkEndpoint(baseUrl || DEFAULT_BASE_URL, env.ALLOW_REMOTE_PROVIDER === 'yes');
}

// ---------------------------------------------------------------------------------------
// Invocation
// ---------------------------------------------------------------------------------------

export interface InvokeOptions {
  baseUrl: string;
  allowRemote: boolean;
  apiKey: string;
  timeoutMs: number;
  /** The same request built with no applicant sources; organiser text allowed by the gate. */
  baseline: ChatRequest;
  transport?: typeof fetch;
}

export interface InvokeResult {
  raw: unknown;
  usage: number | null;
}

const ProviderResponse = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
  usage: z.object({ total_tokens: z.number().optional() }).optional(),
});

function checkRequest(body: ChatRequest, options: InvokeOptions): void {
  if (!body.model) fail('provider_config_invalid', 'LLM_MODEL is required');
  const { timeoutMs } = options;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) {
    fail('provider_config_invalid', 'LLM_TIMEOUT_MS must be 1000–600000');
  }
  if (body.messages[0]?.content !== options.baseline.messages[0]?.content) {
    fail('provider_config_invalid', 'Baseline does not match the request system prompt');
  }
}

async function send(serialized: string, options: InvokeOptions): Promise<Response> {
  const transport = options.transport ?? fetch;
  const url = `${options.baseUrl.replace(/\/$/u, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
  try {
    return await transport(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: serialized,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error) {
    const kind = error instanceof Error ? error.name : 'unknown';
    throw new EvaluatorError(
      'provider_request_failed',
      `Model request failed or timed out (${kind}); no report saved`,
    );
  }
}

function parseContent(text: string): { content: string; usage: number | null } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    fail('provider_response_invalid', 'Provider response is not JSON; no report saved');
  }
  const parsed = ProviderResponse.safeParse(json);
  if (!parsed.success) {
    fail('provider_response_invalid', 'Provider response has an unexpected shape');
  }
  const [choice] = parsed.data.choices;
  return { content: choice.message.content, usage: parsed.data.usage?.total_tokens ?? null };
}

/**
 * Sends one masked chat request. Blocks before any network call when the endpoint is not
 * allowed or the serialized body contains a known identity or contact pattern.
 */
export async function invoke(
  body: ChatRequest,
  identities: Identities,
  options: InvokeOptions,
): Promise<InvokeResult> {
  checkEndpoint(options.baseUrl, options.allowRemote);
  checkRequest(body, options);
  const serialized = JSON.stringify(body);
  assertPrivate(serialized, identities, JSON.stringify(options.baseline));

  const response = await send(serialized, options);
  if (!response.ok) {
    fail('provider_http_error', `Model HTTP ${String(response.status)}; no report saved`);
  }
  const text = await readBounded(response, MAX_RESPONSE_BYTES, 'provider_response_too_large');
  const { content, usage } = parseContent(text);
  assertPrivate(content, identities, options.baseline.messages[1]?.content ?? '');
  try {
    return { raw: JSON.parse(stripCodeFence(content)) as unknown, usage };
  } catch {
    fail('provider_response_invalid', 'Model content is not JSON; no report saved');
  }
}
