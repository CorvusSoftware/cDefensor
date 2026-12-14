import { openStorage } from "./persistence/storage.js";

try {
  const storage = openStorage(process.env.CDEFENSOR_DATA_DIR ?? "/data");
  storage.close();
  console.log("STORAGE_READY");
} catch {
  console.error("STORAGE_UNAVAILABLE");
  process.exitCode = 1;
}
