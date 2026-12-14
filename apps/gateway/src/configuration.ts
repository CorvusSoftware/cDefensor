import { isAbsolute, parse, resolve } from "node:path";
import { isSnowflake } from "./identifiers.js";

export function validateDataDirectory(directory: string): string {
  if (!isAbsolute(directory) || directory.includes("\0") || resolve(directory) === parse(directory).root) {
    throw new Error("INVALID_DATA_DIRECTORY");
  }
  return resolve(directory);
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv) {
  const token = env.DISCORD_TOKEN;
  // Treat the token as opaque; never include its value in an error.
  if (!token || token.length > 512 || /[^!-~]/.test(token)) {
    throw new Error("INVALID_DISCORD_TOKEN");
  }
  const manualTimeoutGuild = env.CDEFENSOR_MANUAL_TIMEOUT_GUILD;
  if (manualTimeoutGuild !== undefined && !isSnowflake(manualTimeoutGuild)) throw new Error("INVALID_TIMEOUT_GUILD");
  const manualQuarantineGuild = env.CDEFENSOR_MANUAL_QUARANTINE_GUILD;
  if (manualQuarantineGuild !== undefined && !isSnowflake(manualQuarantineGuild)) throw new Error("INVALID_QUARANTINE_GUILD");
  return { token, dataDirectory: validateDataDirectory(env.CDEFENSOR_DATA_DIR ?? "/data"), manualTimeoutGuild, manualQuarantineGuild };
}
