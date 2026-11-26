import { readFileSync } from "node:fs";
import { parseDate } from "../src/domain/date";
import { getTenantAccessToken } from "../src/lark/auth";
import { batchCreate } from "../src/lark/bitable";
import { createLarkClient, LarkApiError } from "../src/lark/client";
import { dateStrToMs, DEFAULT_TIMEZONE } from "../src/repo/fields";
import { createHolidaysRepo } from "../src/repo/holidays";
import { loadScriptEnv, loadWranglerVars, requireConfigVar } from "./env";

const HOLIDAYS_FILE_PATH = "data/holidays-vn.json";

interface HolidaySeedEntry {
  date: string;
  name: string;
}

function parseWriteFlag(argv: readonly string[]): boolean {
  let write = false;
  for (const arg of argv) {
    if (arg === "--write") {
      write = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return write;
}

function loadHolidaySeeds(path = HOLIDAYS_FILE_PATH): HolidaySeedEntry[] {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(raw)) {
    throw new Error(`${path} must contain a JSON array`);
  }

  const seenDates = new Set<string>();
  const entries: HolidaySeedEntry[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Invalid entry at index ${i} in ${path}: expected object`);
    }

    const { date, name } = item as { date?: unknown; name?: unknown };
    if (typeof date !== "string") {
      throw new Error(`Invalid date at index ${i} in ${path}: expected string`);
    }
    if (typeof name !== "string" || name.trim() === "") {
      throw new Error(`Invalid name at index ${i} in ${path}: expected non-empty string`);
    }

    parseDate(date);
    if (seenDates.has(date)) {
      throw new Error(`Duplicate holiday date "${date}" in ${path}`);
    }
    seenDates.add(date);

    entries.push({ date, name: name.trim() });
  }

  return entries;
}

async function main(): Promise<void> {
  const write = parseWriteFlag(process.argv.slice(2));
  const entries = loadHolidaySeeds();
  const years = [...new Set(entries.map((entry) => parseDate(entry.date).year))].sort((a, b) => a - b);

  const env = loadScriptEnv();
  const wranglerVars = loadWranglerVars();

  const baseAppToken = requireConfigVar("BASE_APP_TOKEN", wranglerVars);
  const tableHolidays = requireConfigVar("TABLE_HOLIDAYS", wranglerVars);
  const timeZone =
    process.env.TIMEZONE?.trim() || wranglerVars.TIMEZONE?.trim() || DEFAULT_TIMEZONE;

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  const holidaysRepo = createHolidaysRepo(client, baseAppToken, tableHolidays, timeZone);
  const existingDates = await holidaysRepo.listYears(years);

  const toCreate = entries.filter((entry) => !existingDates.has(entry.date));
  const existingFromSeedCount = entries.length - toCreate.length;

  console.log(
    `Existing holidays in Base (${years.join(", ")}): ${existingDates.size} (already in seed file: ${existingFromSeedCount})`,
  );
  console.log(`Holidays to add (${toCreate.length}):`);
  for (const entry of toCreate) {
    console.log(`  - ${entry.date}: ${entry.name}`);
  }

  if (!write) {
    console.log("Dry-run complete. Re-run with --write to write to Base.");
    return;
  }

  if (toCreate.length === 0) {
    console.log("Created 0 holiday record(s).");
    return;
  }

  const created = await batchCreate(
    client,
    baseAppToken,
    tableHolidays,
    toCreate.map((entry) => ({
      fields: {
        date: dateStrToMs(entry.date, timeZone),
        name: entry.name,
      },
    })),
  );

  console.log(`Created ${created.length} holiday record(s).`);
}

main().catch((err) => {
  if (err instanceof LarkApiError) {
    console.error(`Lark API error (${err.code}): ${err.msg}`);
    process.exit(1);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
