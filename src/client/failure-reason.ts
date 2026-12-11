/**
 * Extract the most specific reason from a failed Remote or host call.
 *
 * A Host failure carries a generic message plus, when it has one, the reason
 * that actually says what happened (`spawn uvx ENOENT`, a refused connection).
 * Callers that frame their own error sentence pick `.reason` over `.message`.
 * @param cause - whatever the call rejected with.
 * @returns the non-empty `.reason` when present, else the Error message or stringified cause.
 */
export function failureReason(cause: unknown): string {
  const reason = (cause as { reason?: unknown } | null | undefined)?.reason
  if (typeof reason === 'string' && reason !== '') return reason
  return cause instanceof Error ? cause.message : String(cause)
}
