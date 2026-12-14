export interface Guard {
  validateMemberJoined(payload: string): string;
}

// Only normalized event objects enter this bridge; Rust validates the canonical schema.
export function validateMemberJoined(guard: Guard, event: unknown): string {
  let payload: string | undefined;
  try {
    payload = JSON.stringify(event);
  } catch {
    throw new Error("INVALID_EVENT");
  }
  if (payload === undefined) {
    throw new Error("INVALID_EVENT");
  }
  if (Buffer.byteLength(payload) > 1024) {
    throw new Error("PAYLOAD_TOO_LARGE");
  }
  return guard.validateMemberJoined(payload);
}
