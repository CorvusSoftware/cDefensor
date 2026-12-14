import { loadGatewayConfig } from "./configuration.js";
import { createGatewayClient, runGateway } from "./discord/lifecycle.js";
import { loadGuard } from "./orchestration/guard.js";

const controller = new AbortController();
const abort = () => controller.abort();
process.once("SIGTERM", abort);
process.once("SIGINT", abort);

try {
  const config = loadGatewayConfig(process.env);
  await runGateway(config, createGatewayClient(), loadGuard(), controller.signal, (state) => {
    console.log("GATEWAY_" + state);
  });
} catch {
  // A failed destroy can leave a connection alive. Exit the owning process
  // before the OS releases its storage reservation.
  console.error("GATEWAY_FAILED");
  process.exit(1);
} finally {
  process.removeListener("SIGTERM", abort);
  process.removeListener("SIGINT", abort);
}
