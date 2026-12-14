import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export interface Guard {
  validateMemberJoined(payload: string): string;
  proposeRaidReview(before: number, after: number, threshold: number): boolean;
  matchesRoleGrant(grant: string, before: string, after: string, deltaMs: number): boolean;
  classifyRolePermissionChange(before: string, after: string): string;
  classifyRaidReview(observed: number, threshold: number, windowSeconds: number): string;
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

export function loadGuard(): Guard {
  const require = createRequire(import.meta.url);
  const path = fileURLToPath(new URL("../../../../engines/guard/target/release/cdefensor_guard.node", import.meta.url));
  const addon: unknown = require(path);
  if (!isGuard(addon)) throw new Error("GUARD_UNAVAILABLE");
  return addon;
}

function isGuard(value: unknown): value is Guard {
  return typeof value === "object" && value !== null &&
    "validateMemberJoined" in value && typeof value.validateMemberJoined === "function" &&
    "proposeRaidReview" in value && typeof value.proposeRaidReview === "function" &&
    "classifyRaidReview" in value && typeof value.classifyRaidReview === "function" &&
    "matchesRoleGrant" in value && typeof value.matchesRoleGrant === "function" &&
    "classifyRolePermissionChange" in value && typeof value.classifyRolePermissionChange === "function";
}
