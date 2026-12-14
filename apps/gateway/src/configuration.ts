import { isAbsolute, parse, resolve } from "node:path";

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
  return { token, dataDirectory: validateDataDirectory(env.CDEFENSOR_DATA_DIR ?? "/data") };
}
