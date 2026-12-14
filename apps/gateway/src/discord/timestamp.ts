export function discordTimestamp(value: unknown): string {
  // Check the local calendar day before applying the offset. Date.parse rolls invalid days forward.
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error("INVALID_DISCORD_TIMESTAMP");
  }
  return new Date(value).toISOString();
}
