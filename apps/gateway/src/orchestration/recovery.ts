import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

const MAX_BYTES = 512 * 1024;

export interface SnapshotReceipt {
  schema_version: 1;
  guild_id: string;
  role_count: number;
  sha256: string;
}

// The executable path and expected guild come from trusted Gateway configuration.
export async function validateRoleSnapshot(executable: string, expectedGuildId: string, snapshot: unknown): Promise<SnapshotReceipt> {
  if (!isAbsolute(executable)) throw new Error("INVALID_RECOVERY_PATH");
  let payload: string | undefined;
  try { payload = JSON.stringify(snapshot); } catch { throw new Error("INVALID_SNAPSHOT"); }
  if (payload === undefined) throw new Error("INVALID_SNAPSHOT");
  if (Buffer.byteLength(payload) > MAX_BYTES) throw new Error("PAYLOAD_TOO_LARGE");
  const digest = createHash("sha256").update(payload).digest("hex");
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, [], {
      env: {}, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4096, encoding: "utf8",
    }, (error, output) => {
      if (error) reject(new Error("RECOVERY_FAILED"));
      else resolve(output);
    });
    if (!child.stdin) {
      child.kill("SIGKILL");
      reject(new Error("RECOVERY_FAILED"));
      return;
    }
    child.stdin.on("error", () => {
      child.kill("SIGKILL");
      reject(new Error("RECOVERY_FAILED"));
    });
    child.stdin.end(payload);
  });
  let result: unknown;
  try { result = JSON.parse(stdout); } catch { throw new Error("INVALID_RECOVERY_RESPONSE"); }
  const submitted: unknown = JSON.parse(payload);
  if (typeof submitted !== "object" || submitted === null ||
      !("guild_id" in submitted) || submitted.guild_id !== expectedGuildId ||
      !("roles" in submitted) || !Array.isArray(submitted.roles)) {
    throw new Error("INVALID_RECOVERY_RESPONSE");
  }
  if (typeof result !== "object" || result === null || Object.keys(result).length !== 4 ||
      !("schema_version" in result) || result.schema_version !== 1 ||
      !("guild_id" in result) || result.guild_id !== expectedGuildId ||
      !("sha256" in result) || result.sha256 !== digest ||
      !("role_count" in result) || typeof result.role_count !== "number" ||
      result.role_count !== submitted.roles.length || result.role_count < 1 || result.role_count > 250) {
    throw new Error("INVALID_RECOVERY_RESPONSE");
  }
  return { schema_version: 1, guild_id: expectedGuildId, sha256: digest, role_count: result.role_count };
}
