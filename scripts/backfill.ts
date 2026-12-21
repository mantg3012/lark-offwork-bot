import { writeFileSync } from "node:fs";
import { parseDate, roundAmount } from "../src/domain/date";
import { expandDays } from "../src/domain/days";
import type { TimeKind, TimeRequest } from "../src/domain/timeRequest";
import type { DayEntry, ParsedRequest, RequestStatus, RequestType } from "../src/domain/types";
import { getInstance, listInstanceCodes } from "../src/lark/approval";
import {
  COUNTED_LEAVE_NAMES,
  parseApprovalForm,
  parseTimeApprovalForm,
  WIDGET_EARLY_TIME,
  WIDGET_LATE_TIME,
  WIDGET_LEAVE_GROUP,
  WIDGET_REMOTE_DATE_INTERVAL,
} from "../src/lark/approvalForm";
import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, type LarkClient } from "../src/lark/client";
import { createEmployeesRepo } from "../src/repo/employees";
import { dateStrToMs, DEFAULT_TIMEZONE, todayInTimezone } from "../src/repo/fields";
import { createHolidaysRepo } from "../src/repo/holidays";
import { createLedgerRepo } from "../src/repo/ledger";
import {
  createRequestsRepo,
  isTimeRequestType,
  type StoredRequestType,
} from "../src/repo/requests";
import { loadScriptEnv, loadWranglerVars, requireConfigVar } from "./env";

const DEFAULT_FROM_DATE = "2026-01-01";
const INSTANCE_DELAY_MS = 100;
const REPORT_CSV_PATH = "backfill-report.csv";

interface CliOptions {
  fromDate: string;
  write: boolean;
}

interface ParsedDayInstance {
  kind: "day";
  instanceCode: string;
  openId: string;
  type: RequestType;
  status: Extract<RequestStatus, "approved" | "pending">;
  parsed: ParsedRequest;
}

interface ParsedTimeInstance {
  kind: "time";
  instanceCode: string;
  openId: string;
  type: TimeKind;
  status: Extract<RequestStatus, "approved" | "pending">;
  parsed: TimeRequest;
}

interface ValidatedDayInstance extends ParsedDayInstance {
  days: DayEntry[];
  totalDays: number;
}

type ValidatedInstance = ValidatedDayInstance | ParsedTimeInstance;

interface UserSummary {
  openId: string;
  name: string;
  leaveApprovedYear: number;
  leavePendingYear: number;
  remoteApprovedMonth: number;
  lateApprovedYear: number;
  latePendingYear: number;
  earlyApprovedYear: number;
  earlyPendingYear: number;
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
    if (typeof name === "string" && name.trim() !== "" && !COUNTED_LEAVE_NAMES.includes(name)) {
      return name.trim();
    }
  }
  return null;
}

function diagnoseFormError(type: StoredRequestType, formJson: string): string {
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

  if (isTimeRequestType(type)) {
    const expectedId = type === "late" ? WIDGET_LATE_TIME : WIDGET_EARLY_TIME;
    const dateWidget = widgets.find((w) => w.id === expectedId || w.type === "date");
    if (!dateWidget || typeof dateWidget.value !== "string") {
      return "missing_time_widget";
    }
    if (!Number.isFinite(Date.parse(dateWidget.value))) {
      return "invalid_time_value";
    }
    return "time_out_of_work_hours";
  }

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
  const header =
    "open_id,name,leave_approved_year,leave_pending_year,remote_approved_month,late_approved_year,late_pending_year,early_approved_year,early_pending_year";
  const lines = rows.map((row) =>
    [
      csvEscape(row.openId),
      csvEscape(row.name),
      csvEscape(row.leaveApprovedYear),
      csvEscape(row.leavePendingYear),
      csvEscape(row.remoteApprovedMonth),
      csvEscape(row.lateApprovedYear),
      csvEscape(row.latePendingYear),
      csvEscape(row.earlyApprovedYear),
      csvEscape(row.earlyPendingYear),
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
  const approvalCodeLate = requireConfigVar("APPROVAL_CODE_LATE", wranglerVars);
  const approvalCodeEarly = requireConfigVar("APPROVAL_CODE_EARLY", wranglerVars);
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

  const approvalSources: Array<{ type: StoredRequestType; code: string }> = [
    { type: "remote", code: approvalCodeRemote },
    { type: "leave", code: approvalCodeLeave },
    { type: "late", code: approvalCodeLate },
    { type: "early", code: approvalCodeEarly },
  ];

  let totalScanned = 0;
  const skippedReasons = new Map<string, number>();
  const parsedDayItems: ParsedDayInstance[] = [];
  const parsedTimeItems: ParsedTimeInstance[] = [];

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

      if (isTimeRequestType(source.type)) {
        const parsedTime = parseTimeApprovalForm(source.type, instance.form, timeZone);
        if (!parsedTime) {
          const techReason = diagnoseFormError(source.type, instance.form);
          incrementCounter(skippedReasons, "parse_error");
          console.warn(`[parse-error] ${instanceCode}: ${techReason}`);
          continue;
        }
        parsedTimeItems.push({
          kind: "time",
          instanceCode,
          openId: instance.open_id,
          type: source.type,
          status: mappedStatus,
          parsed: parsedTime,
        });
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

      parsedDayItems.push({
        kind: "day",
        instanceCode,
        openId: instance.open_id,
        type: source.type,
        status: mappedStatus,
        parsed,
      });
    }
  }

  const allYears = new Set<number>();
  for (const item of parsedDayItems) {
    for (const y of yearsInRange(item.parsed.start, item.parsed.end)) {
      allYears.add(y);
    }
  }

  const holidaysRepo = createHolidaysRepo(client, baseAppToken, tableHolidays, timeZone);
  const holidays = allYears.size > 0 ? await holidaysRepo.listYears([...allYears]) : new Set<string>();

  const validItems: ValidatedInstance[] = [];
  for (const item of parsedDayItems) {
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
  for (const item of parsedTimeItems) {
    validItems.push(item);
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
      lateApprovedYear: 0,
      latePendingYear: 0,
      earlyApprovedYear: 0,
      earlyPendingYear: 0,
    });
  }

  let keptLeave = 0;
  let keptRemote = 0;
  let keptLate = 0;
  let keptEarly = 0;

  for (const item of validItems) {
    const summary = summaryByUser.get(item.openId)!;
    if (item.kind === "time") {
      if (item.type === "late") {
        keptLate++;
        if (item.parsed.date.startsWith(currentYear)) {
          if (item.status === "approved") summary.lateApprovedYear++;
          else summary.latePendingYear++;
        }
      } else {
        keptEarly++;
        if (item.parsed.date.startsWith(currentYear)) {
          if (item.status === "approved") summary.earlyApprovedYear++;
          else summary.earlyPendingYear++;
        }
      }
      continue;
    }

    if (item.type === "leave") keptLeave++;
    else keptRemote++;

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
        late_approved_year: r.lateApprovedYear,
        late_pending_year: r.latePendingYear,
        early_approved_year: r.earlyApprovedYear,
        early_pending_year: r.earlyPendingYear,
      })),
    );
  }

  const totalSkipped = [...skippedReasons.values()].reduce((sum, n) => sum + n, 0);
  console.log("\nTotals:");
  console.log(`- Scanned: ${totalScanned}`);
  console.log(
    `- Kept (APPROVED/PENDING): ${validItems.length} (leave: ${keptLeave}, remote: ${keptRemote}, late: ${keptLate}, early: ${keptEarly})`,
  );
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
    if (item.kind === "time") {
      await requestsRepo.create({
        requestId,
        openId: item.openId,
        type: item.parsed.kind,
        startDate: item.parsed.date,
        endDate: item.parsed.date,
        totalDays: 0,
        time: item.parsed.time,
        minutes: item.parsed.minutes,
        reason: item.parsed.reason ?? "",
        status: item.status,
        approvalInstanceCode: item.instanceCode,
        source: "form",
      });
      createdRequests++;
      continue;
    }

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
