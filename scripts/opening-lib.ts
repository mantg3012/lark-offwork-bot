import { parseDate } from "../src/domain/date";
import type { Employee } from "../src/repo/employees";
import type { LedgerRecord } from "../src/repo/ledger";

export const DEFAULT_CSV_PATH = "opening-balance.csv";
export const OPENING_REQUEST_ID = "opening-2026";
export const OPENING_DATE = "2026-01-01";
const OPEN_ID_RE = /^ou_[A-Za-z0-9_-]+$/;

export interface CliOptions {
  file: string;
  write: boolean;
}

export interface OpeningRow {
  lineNumber: number;
  hrName: string;
  openId: string;
  openingUsed: number;
  probationPassDate: string | null;
  leaveExempt: boolean;
}

export interface ParsedOpeningCsv {
  rows: OpeningRow[];
  skippedNoOpenId: string[];
  errors: string[];
}

export type SyncAction = "create" | "update" | "skip";

export interface ImportPlanItem {
  row: OpeningRow;
  employeeAction: SyncAction;
  employeeRecordId?: string;
  ledgerAction: SyncAction;
  ledgerRecordId?: string;
  previousOpeningUsed?: number;
}

export interface ImportPlanSummary {
  total: number;
  employee: Record<SyncAction, number>;
  ledger: Record<SyncAction, number>;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  let file = DEFAULT_CSV_PATH;
  let write = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--write") {
      write = true;
    } else if (arg === "--file") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Missing value for --file");
      }
      file = next;
      i++;
    } else if (arg.startsWith("--file=")) {
      const val = arg.slice("--file=".length);
      if (!val) {
        throw new Error("Missing value for --file");
      }
      file = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { file, write };
}

/** RFC 4180 CSV parser supporting UTF-8 BOM, quoted fields, commas/newlines in quotes, and "" escapes. */
export function parseCsv(content: string): string[][] {
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("Malformed CSV: unclosed quote");
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

const REQUIRED_COLUMNS = [
  "hr_name",
  "open_id",
  "opening_used",
  "probation_pass_date",
  "leave_exempt",
] as const;

export function parseOpeningCsv(content: string): ParsedOpeningCsv {
  const table = parseCsv(content);
  if (table.length === 0) {
    return { rows: [], skippedNoOpenId: [], errors: ["CSV file is empty"] };
  }

  const headers = table[0].map((h) => h.trim());
  const colIndex = new Map<string, number>();
  headers.forEach((h, idx) => {
    if (h) colIndex.set(h, idx);
  });

  const missingCols = REQUIRED_COLUMNS.filter((col) => !colIndex.has(col));
  if (missingCols.length > 0) {
    return {
      rows: [],
      skippedNoOpenId: [],
      errors: [`Missing required CSV column(s): ${missingCols.join(", ")}`],
    };
  }

  const getCell = (cells: readonly string[], name: string): string => {
    const idx = colIndex.get(name);
    if (idx === undefined || idx >= cells.length) return "";
    return cells[idx].trim();
  };

  const rows: OpeningRow[] = [];
  const skippedNoOpenId: string[] = [];
  const errors: string[] = [];
  const seenOpenIds = new Map<string, number>();

  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    const lineNumber = i + 1;
    if (cells.every((c) => c.trim() === "")) {
      continue;
    }

    const hrName = getCell(cells, "hr_name");
    const openId = getCell(cells, "open_id");

    if (!openId) {
      skippedNoOpenId.push(hrName || `(line ${lineNumber})`);
      continue;
    }

    if (!OPEN_ID_RE.test(openId)) {
      errors.push(`Line ${lineNumber}: invalid open_id "${openId}" (expected ou_...)`);
    }

    const prevLine = seenOpenIds.get(openId);
    if (prevLine !== undefined) {
      errors.push(`Line ${lineNumber}: duplicate open_id "${openId}" (first seen at line ${prevLine})`);
    } else {
      seenOpenIds.set(openId, lineNumber);
    }

    if (!hrName) {
      errors.push(`Line ${lineNumber}: missing hr_name for ${openId}`);
    }

    const rawPassDate = getCell(cells, "probation_pass_date");
    let probationPassDate: string | null = null;
    if (rawPassDate !== "") {
      try {
        parseDate(rawPassDate);
        probationPassDate = rawPassDate;
      } catch {
        errors.push(`Line ${lineNumber}: invalid probation_pass_date "${rawPassDate}" (expected YYYY-MM-DD)`);
      }
    }

    const rawExempt = getCell(cells, "leave_exempt").toLowerCase();
    let leaveExempt = false;
    if (rawExempt === "true") {
      leaveExempt = true;
    } else if (rawExempt === "false" || rawExempt === "") {
      leaveExempt = false;
    } else {
      errors.push(`Line ${lineNumber}: invalid leave_exempt "${rawExempt}" (expected TRUE/FALSE)`);
    }

    const rawOpeningUsed = getCell(cells, "opening_used");
    let openingUsed = 0;
    if (rawOpeningUsed !== "") {
      const parsed = Number(rawOpeningUsed);
      if (!Number.isFinite(parsed) || parsed < 0) {
        errors.push(`Line ${lineNumber}: invalid opening_used "${rawOpeningUsed}" (expected number >= 0)`);
      } else {
        openingUsed = parsed;
      }
    }

    rows.push({
      lineNumber,
      hrName,
      openId,
      openingUsed,
      probationPassDate,
      leaveExempt,
    });
  }

  return { rows, skippedNoOpenId, errors };
}

export function planOpeningImport(
  rows: readonly OpeningRow[],
  existingEmployees: readonly Employee[],
  existingOpeningLedgers: readonly LedgerRecord[],
): ImportPlanItem[] {
  const empByOpenId = new Map<string, Employee>();
  for (const emp of existingEmployees) {
    if (emp.openId) empByOpenId.set(emp.openId, emp);
  }

  const ledgerByOpenId = new Map<string, LedgerRecord>();
  for (const rec of existingOpeningLedgers) {
    if (rec.requestId === OPENING_REQUEST_ID && rec.openId) {
      ledgerByOpenId.set(rec.openId, rec);
    }
  }

  return rows.map((row) => {
    const existingEmp = empByOpenId.get(row.openId);
    let employeeAction: SyncAction;
    let employeeRecordId: string | undefined;

    if (!existingEmp) {
      employeeAction = "create";
    } else {
      employeeRecordId = existingEmp.recordId;
      const unchanged =
        existingEmp.name === row.hrName &&
        existingEmp.probationPassDate === row.probationPassDate &&
        existingEmp.leaveExempt === row.leaveExempt;
      employeeAction = unchanged ? "skip" : "update";
    }

    let ledgerAction: SyncAction = "skip";
    let ledgerRecordId: string | undefined;
    let previousOpeningUsed: number | undefined;

    if (!row.leaveExempt && row.openingUsed > 0) {
      const existingLedger = ledgerByOpenId.get(row.openId);
      if (!existingLedger) {
        ledgerAction = "create";
      } else {
        ledgerRecordId = existingLedger.recordId;
        previousOpeningUsed = existingLedger.amount;
        ledgerAction = existingLedger.amount === row.openingUsed ? "skip" : "update";
      }
    }

    return {
      row,
      employeeAction,
      employeeRecordId,
      ledgerAction,
      ledgerRecordId,
      previousOpeningUsed,
    };
  });
}

export function summarizePlan(plan: readonly ImportPlanItem[]): ImportPlanSummary {
  const summary: ImportPlanSummary = {
    total: plan.length,
    employee: { create: 0, update: 0, skip: 0 },
    ledger: { create: 0, update: 0, skip: 0 },
  };
  for (const item of plan) {
    summary.employee[item.employeeAction]++;
    summary.ledger[item.ledgerAction]++;
  }
  return summary;
}

export function formatReport(
  plan: readonly ImportPlanItem[],
  skippedNoOpenId: readonly string[],
): string {
  const lines: string[] = [];

  if (skippedNoOpenId.length > 0) {
    lines.push(`Skipped rows without open_id (${skippedNoOpenId.length}): ${skippedNoOpenId.join(", ")}`);
    lines.push("");
  }

  const header = [
    "hr_name",
    "open_id",
    "pass_date",
    "exempt",
    "opening_used",
    "emp_action",
    "ledger_action",
  ];
  const tableRows = plan.map((item) => [
    item.row.hrName,
    item.row.openId.slice(0, 10),
    item.row.probationPassDate ?? "-",
    item.row.leaveExempt ? "TRUE" : "FALSE",
    String(item.row.openingUsed),
    item.employeeAction,
    item.ledgerAction,
  ]);

  const widths = header.map((h, col) =>
    Math.max(h.length, ...tableRows.map((r) => r[col].length)),
  );
  const formatRow = (cols: readonly string[]) =>
    cols.map((c, idx) => c.padEnd(widths[idx])).join(" | ");

  lines.push(formatRow(header));
  lines.push(widths.map((w) => "-".repeat(w)).join("-+-"));
  for (const r of tableRows) {
    lines.push(formatRow(r));
  }

  const s = summarizePlan(plan);
  lines.push("");
  lines.push(
    `Total: ${s.total} row(s) | Employees: create=${s.employee.create}, update=${s.employee.update}, skip=${s.employee.skip} | Ledger(${OPENING_REQUEST_ID}): create=${s.ledger.create}, update=${s.ledger.update}, skip=${s.ledger.skip}`,
  );

  return lines.join("\n");
}
