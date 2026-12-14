import { loadGatewayConfig } from "./configuration.js";
import { openStorage } from "./persistence/storage.js";

try {
  const config = loadGatewayConfig(process.env);
  openStorage(config.dataDirectory).close();
  console.log("GATEWAY_PREFLIGHT_READY");
} catch {
  console.error("GATEWAY_PREFLIGHT_FAILED");
  process.exitCode = 1;
}
