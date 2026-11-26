import { writeFileSync } from "node:fs";
import { parseDate, roundAmount } from "../src/domain/date";
import { expandDays } from "../src/domain/days";
import type { DayEntry, ParsedRequest, RequestStatus, RequestType } from "../src/domain/types";
import { getInstance, listInstanceCodes } from "../src/lark/approval";
import {
  ANNUAL_LEAVE_NAME,
  parseApprovalForm,
  WIDGET_LEAVE_GROUP,
  WIDGET_REMOTE_DATE_INTERVAL,
} from "../src/lark/approvalForm";
import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, type LarkClient } from "../src/lark/client";
import { createEmployeesRepo } from "../src/repo/employees";
import { dateStrToMs, DEFAULT_TIMEZONE, todayInTimezone } from "../src/repo/fields";
import { createHolidaysRepo } from "../src/repo/holidays";
import { createLedgerRepo } from "../src/repo/ledger";
import { createRequestsRepo } from "../src/repo/requests";
import { loadScriptEnv, loadWranglerVars, requireConfigVar } from "./env";

const DEFAULT_FROM_DATE = "2026-01-01";
const INSTANCE_DELAY_MS = 100;
const REPORT_CSV_PATH = "backfill-report.csv";

interface CliOptions {
  fromDate: string;
  write: boolean;
}

interface ParsedInstance {
  instanceCode: string;
  openId: string;
  type: RequestType;
  status: Extract<RequestStatus, "approved" | "pending">;
  parsed: ParsedRequest;
}

interface ValidatedInstance extends ParsedInstance {
  days: DayEntry[];
  totalDays: number;
}

interface UserSummary {
  openId: string;
  name: string;
  leaveApprovedYear: number;
  leavePendingYear: number;
  remoteApprovedMonth: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let fromDate = DEFAULT_FROM_DATE;
  let write = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--write") {
      write = true;
    } else if (arg === "--from") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Missing value for --from (expected YYYY-MM-DD)");
      }
      fromDate = next;
      i++;
    } else if (arg.startsWith("--from=")) {
      fromDate = arg.slice("--from=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  // Validates YYYY-MM-DD format and calendar date
  parseDate(fromDate);

  return { fromDate, write };
}

function detectOtherLeaveType(formJson: string): string | null {
  let raw: unknown;
  try {
    raw = JSON.parse(formJson);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;

  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const widget = item as { id?: unknown; type?: unknown; value?: unknown };
    if (widget.type !== "leaveGroupV2" && widget.id !== WIDGET_LEAVE_GROUP) continue;
    if (typeof widget.value !== "object" || widget.value === null || Array.isArray(widget.value)) {
      continue;
    }
    const name = (widget.value as { name?: unknown }).name;
    if (typeof name === "string" && name.trim() !== "" && name !== ANNUAL_LEAVE_NAME) {
      return name.trim();
    }
  }
  return null;
}

function diagnoseFormError(type: RequestType, formJson: string): string {
  let raw: unknown;
  try {
    raw = JSON.parse(formJson);
  } catch {
    return "invalid_json";
  }
  if (!Array.isArray(raw)) return "form_not_array";

  const widgets = raw.filter(
    (item): item is { id?: unknown; type?: unknown; value?: unknown } =>
      typeof item === "object" && item !== null && !Array.isArray(item),
  );

  const target =
    type === "remote"
      ? widgets.find((w) => w.type === "dateInterval" || w.id === WIDGET_REMOTE_DATE_INTERVAL)
      : widgets.find((w) => w.type === "leaveGroupV2" || w.id === WIDGET_LEAVE_GROUP);

  if (!target || typeof target.value !== "object" || target.value === null) {
    return type === "remote" ? "missing_date_interval_widget" : "missing_leave_widget";
  }

  const val = target.value as { start?: unknown; end?: unknown };
  if (typeof val.start !== "string" || typeof val.end !== "string") {
    return "missing_start_or_end";
  }
  const startMs = Date.parse(val.start);
  const endMs = Date.parse(val.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return "invalid_date_range";
  }

  return "unsupported_form";
}

function yearsInRange(startDate: string, endDate: string): number[] {
  const startYear = parseDate(startDate).year;
  const endYear = parseDate(endDate).year;
  const years: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    years.push(y);
  }
  return years;
}

async function fetchUserName(client: LarkClient, openId: string): Promise<string> {
  try {
    const data = await client.request<{ user?: { name?: unknown }; name?: unknown }>(
      "GET",
      `/contact/v3/users/${encodeURIComponent(openId)}`,
      { query: { user_id_type: "open_id" } },
    );
    const name = data?.user?.name ?? data?.name;
    return typeof name === "string" ? name : "";
  } catch {
    return "";
  }
}

function csvEscape(value: string | number): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function writeReportCsv(path: string, rows: readonly UserSummary[]): void {
  const header = "open_id,name,leave_approved_year,leave_pending_year,remote_approved_month";
  const lines = rows.map((row) =>
    [
      csvEscape(row.openId),
      csvEscape(row.name),
      csvEscape(row.leaveApprovedYear),
      csvEscape(row.leavePendingYear),
      csvEscape(row.remoteApprovedMonth),
    ].join(","),
  );
  writeFileSync(path, `${[header, ...lines].join("\n")}\n`, "utf8");
}

function incrementCounter(map: Map<string, number>, key: string, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const env = loadScriptEnv();
  const wranglerVars = loadWranglerVars();

  const approvalCodeRemote = requireConfigVar("APPROVAL_CODE_REMOTE", wranglerVars);
  const approvalCodeLeave = requireConfigVar("APPROVAL_CODE_LEAVE", wranglerVars);
  const baseAppToken = requireConfigVar("BASE_APP_TOKEN", wranglerVars);
  const tableEmployees = requireConfigVar("TABLE_EMPLOYEES", wranglerVars);
  const tableRequests = requireConfigVar("TABLE_REQUESTS", wranglerVars);
  const tableLedger = requireConfigVar("TABLE_LEDGER", wranglerVars);
  const tableHolidays = requireConfigVar("TABLE_HOLIDAYS", wranglerVars);
  const timeZone =
    process.env.TIMEZONE?.trim() || wranglerVars.TIMEZONE?.trim() || DEFAULT_TIMEZONE;

  const startMs = dateStrToMs(opts.fromDate, timeZone);
  const endMs = Date.now();

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  const approvalSources: Array<{ type: RequestType; code: string }> = [
    { type: "remote", code: approvalCodeRemote },
    { type: "leave", code: approvalCodeLeave },
  ];

  let totalScanned = 0;
  const skippedReasons = new Map<string, number>();
  const parsedItems: ParsedInstance[] = [];

  for (const source of approvalSources) {
    const instanceCodes = await listInstanceCodes(client, source.code, startMs, endMs);
    console.log(`Found ${instanceCodes.length} ${source.type} instance(s) from ${opts.fromDate}.`);

    for (let i = 0; i < instanceCodes.length; i++) {
      const instanceCode = instanceCodes[i];
      totalScanned++;

      const instance = await getInstance(client, instanceCode);
      if (i < instanceCodes.length - 1) {
        await sleep(INSTANCE_DELAY_MS);
      }

      const rawStatus = instance.status.trim().toUpperCase();
      if (instance.reverted) {
        incrementCounter(skippedReasons, "status:REVERTED");
        continue;
      }
      if (rawStatus !== "APPROVED" && rawStatus !== "PENDING") {
        incrementCounter(skippedReasons, `status:${rawStatus || "UNKNOWN"}`);
        continue;
      }

      const mappedStatus: Extract<RequestStatus, "approved" | "pending"> =
        rawStatus === "APPROVED" ? "approved" : "pending";

      if (!instance.open_id) {
        incrementCounter(skippedReasons, "parse_error");
        console.warn(`[parse-error] ${instanceCode}: missing_open_id`);
        continue;
      }
      if (!instance.form) {
        incrementCounter(skippedReasons, "parse_error");
        console.warn(`[parse-error] ${instanceCode}: missing_form`);
        continue;
      }

      const parsed = parseApprovalForm(source.type, instance.form, timeZone);
      if (!parsed) {
        if (source.type === "leave") {
          const otherLeave = detectOtherLeaveType(instance.form);
          if (otherLeave) {
            incrementCounter(skippedReasons, `other_leave_type:${otherLeave}`);
            continue;
          }
        }
        const techReason = diagnoseFormError(source.type, instance.form);
        incrementCounter(skippedReasons, "parse_error");
        console.warn(`[parse-error] ${instanceCode}: ${techReason}`);
        continue;
      }

      parsedItems.push({
        instanceCode,
        openId: instance.open_id,
        type: source.type,
        status: mappedStatus,
        parsed,
      });
    }
  }

  const allYears = new Set<number>();
  for (const item of parsedItems) {
    for (const y of yearsInRange(item.parsed.start, item.parsed.end)) {
      allYears.add(y);
    }
  }

  const holidaysRepo = createHolidaysRepo(client, baseAppToken, tableHolidays, timeZone);
  const holidays = await holidaysRepo.listYears([...allYears]);

  const validItems: ValidatedInstance[] = [];
  for (const item of parsedItems) {
    try {
      const days = expandDays(item.parsed, holidays);
      const totalDays = roundAmount(days.reduce((sum, d) => sum + d.amount, 0));
      validItems.push({ ...item, days, totalDays });
    } catch (err) {
      incrementCounter(skippedReasons, "parse_error");
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[expand-error] ${item.instanceCode}: ${msg}`);
    }
  }

  const uniqueOpenIds = [...new Set(validItems.map((item) => item.openId))];
  const nameCache = new Map<string, string>();
  for (const openId of uniqueOpenIds) {
    nameCache.set(openId, await fetchUserName(client, openId));
  }

  const today = todayInTimezone(new Date(), timeZone);
  const currentYear = today.slice(0, 4);
  const currentMonth = today.slice(0, 7);

  const summaryByUser = new Map<string, UserSummary>();
  for (const openId of uniqueOpenIds) {
    summaryByUser.set(openId, {
      openId,
      name: nameCache.get(openId) ?? "",
      leaveApprovedYear: 0,
      leavePendingYear: 0,
      remoteApprovedMonth: 0,
    });
  }

  for (const item of validItems) {
    const summary = summaryByUser.get(item.openId)!;
    for (const entry of item.days) {
      if (item.type === "leave" && entry.date.startsWith(currentYear)) {
        if (item.status === "approved") {
          summary.leaveApprovedYear = roundAmount(summary.leaveApprovedYear + entry.amount);
        } else if (item.status === "pending") {
          summary.leavePendingYear = roundAmount(summary.leavePendingYear + entry.amount);
        }
      } else if (
        item.type === "remote" &&
        item.status === "approved" &&
        entry.date.startsWith(currentMonth)
      ) {
        summary.remoteApprovedMonth = roundAmount(summary.remoteApprovedMonth + entry.amount);
      }
    }
  }

  const summaryRows = [...summaryByUser.values()].sort((a, b) => a.openId.localeCompare(b.openId));

  console.log("\nSummary by open_id:");
  if (summaryRows.length === 0) {
    console.log("(no matching instances)");
  } else {
    console.table(
      summaryRows.map((r) => ({
        open_id: r.openId,
        name: r.name,
        leave_approved_year: r.leaveApprovedYear,
        leave_pending_year: r.leavePendingYear,
        remote_approved_month: r.remoteApprovedMonth,
      })),
    );
  }

  const totalSkipped = [...skippedReasons.values()].reduce((sum, n) => sum + n, 0);
  console.log("\nTotals:");
  console.log(`- Scanned: ${totalScanned}`);
  console.log(`- Kept (APPROVED/PENDING): ${validItems.length}`);
  console.log(`- Skipped: ${totalSkipped}`);
  for (const [reason, count] of [...skippedReasons.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    console.log(`  - ${reason}: ${count}`);
  }

  writeReportCsv(REPORT_CSV_PATH, summaryRows);
  console.log(`\nWrote CSV report to ${REPORT_CSV_PATH}`);

  if (!opts.write) {
    console.log("Dry-run complete. Re-run with --write to write to Base.");
    return;
  }

  const requestsRepo = createRequestsRepo(client, baseAppToken, tableRequests, timeZone);
  const ledgerRepo = createLedgerRepo(client, baseAppToken, tableLedger, timeZone);
  const employeesRepo = createEmployeesRepo(client, baseAppToken, tableEmployees, timeZone);

  let createdRequests = 0;
  let createdLedger = 0;
  let skippedExisting = 0;

  for (const item of validItems) {
    const existing = await requestsRepo.getByInstanceCode(item.instanceCode);
    if (existing) {
      skippedExisting++;
      continue;
    }

    const requestId = crypto.randomUUID();
    await requestsRepo.create({
      requestId,
      openId: item.openId,
      type: item.parsed.type,
      startDate: item.parsed.start,
      endDate: item.parsed.end,
      startPart: item.parsed.startPart,
      endPart: item.parsed.endPart,
      totalDays: item.totalDays,
      reason: item.parsed.reason ?? "",
      status: item.status,
      approvalInstanceCode: item.instanceCode,
      source: "form",
    });

    const ledgerRows = await ledgerRepo.createForRequest({
      requestId,
      openId: item.openId,
      type: item.parsed.type,
      status: item.status,
      entries: item.days,
    });

    createdRequests++;
    createdLedger += ledgerRows.length;
  }

  let createdEmployees = 0;
  for (const openId of uniqueOpenIds) {
    const existingEmployee = await employeesRepo.getByOpenId(openId);
    if (existingEmployee) {
      continue;
    }
    await employeesRepo.create({
      openId,
      name: nameCache.get(openId) ?? "",
      active: false,
    });
    createdEmployees++;
  }

  console.log("\nWrite summary:");
  console.log(`- Requests created: ${createdRequests} (skipped existing: ${skippedExisting})`);
  console.log(`- Ledger created: ${createdLedger}`);
  console.log(`- Employees created: ${createdEmployees}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
