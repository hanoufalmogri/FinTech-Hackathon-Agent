import { EvaluatorError, type ReasonCode } from './errors.ts';

/** Reads a response body, cancelling once it exceeds `limit` bytes. */
export async function readBounded(
  response: Response,
  limit: number,
  code: ReasonCode,
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new EvaluatorError(code, 'Empty response body');
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new EvaluatorError(code, 'Response exceeds the size limit');
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
