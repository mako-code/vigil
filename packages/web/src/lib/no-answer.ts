/**
 * When Core gave no answer at all: the browser could not reach it (fetch itself fails, with words of its own such as
 * "Failed to fetch"), or a proxy in front of it answered for it while it is down (502 to 504 with no code of Core's).
 * Both are said the same way, in one place (lib/api `reach` and `request`). Pure.
 */

/** `status` 0: there was no answer. A refusal with a code is Core's own */
export const noAnswer = (status: number, code?: string): boolean => status === 0 || (status >= 502 && status <= 504 && !code);

/** The answer to a request, or `unreachable()` thrown in place of what the browser says when there is none. */
export async function answerOf(request: () => Promise<Response>, unreachable: () => Error): Promise<Response> {
  try {
    return await request();
  } catch {
    throw unreachable();
  }
}
