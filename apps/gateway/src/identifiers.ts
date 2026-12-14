export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) &&
    !/[^0-9]/.test(value) && BigInt(value) <= 18446744073709551615n;
}
