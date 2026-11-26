import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, LarkApiError } from "../src/lark/client";
import { loadScriptEnv } from "./env";

type ApprovalKind = "remote" | "off";

const APPROVAL_CODES: Record<ApprovalKind, string> = {
  remote: "72FA0E8B-4446-4E4B-8D05-66F151CE604C",
  off: "72A5FBFF-7F4C-4233-A0E5-E421E1E6276D",
};

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Command =
  | { mode: "inspect" }
  | { mode: "create"; kind: ApprovalKind; openId: string; date: string }
  | { mode: "cancel"; instanceCode: string; kind: ApprovalKind; openId: string };

interface RawWidget {
  id?: unknown;
  type?: unknown;
  name?: unknown;
  required?: unknown;
  option?: unknown;
  options?: unknown;
  children?: unknown;
  ext?: unknown;
}

interface WidgetSummary {
  id: unknown;
  type: unknown;
  name: unknown;
  required: unknown;
  leaveTypes?: string[];
}

function printUsage(): void {
  console.error(
    [
      "Usage:",
      "  npm run spike",
      "  npm run spike -- --create <remote|off> --open-id <id> --date <YYYY-MM-DD>",
      "  npm run spike -- --cancel <instance_code> --approval <remote|off> --open-id <id>",
    ].join("\n"),
  );
}

function isApprovalKind(value: string | undefined): value is ApprovalKind {
  return value === "remote" || value === "off";
}

function parseIsoDate(dateStr: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

function parseCliArgs(argv: string[]): Command | null {
  if (argv.length === 0) {
    return { mode: "inspect" };
  }

  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      return null;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--") || flags.has(token)) {
      return null;
    }
    flags.set(token, next);
    i++;
  }

  if (flags.has("--create")) {
    const allowed = new Set(["--create", "--open-id", "--date"]);
    for (const key of flags.keys()) {
      if (!allowed.has(key)) return null;
    }

    const kind = flags.get("--create");
    const openId = flags.get("--open-id")?.trim();
    const date = flags.get("--date")?.trim();
    if (!isApprovalKind(kind) || !openId || !date || !parseIsoDate(date)) {
      return null;
    }

    return { mode: "create", kind, openId, date };
  }

  if (flags.has("--cancel")) {
    const allowed = new Set(["--cancel", "--approval", "--open-id"]);
    for (const key of flags.keys()) {
      if (!allowed.has(key)) return null;
    }

    const instanceCode = flags.get("--cancel")?.trim();
    const kind = flags.get("--approval");
    const openId = flags.get("--open-id")?.trim();
    if (!instanceCode || !isApprovalKind(kind) || !openId) {
      return null;
    }

    return { mode: "cancel", instanceCode, kind, openId };
  }

  return null;
}

function collectOptionNames(source: unknown, out: Set<string>): void {
  if (!Array.isArray(source)) return;
  for (const item of source) {
    if (typeof item === "string") {
      if (item.trim()) out.add(item.trim());
      continue;
    }
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      for (const field of ["text", "name", "label", "title", "value"]) {
        const val = record[field];
        if (typeof val === "string" && val.trim()) {
          out.add(val.trim());
          break;
        }
      }
    }
  }
}

function extractLeaveTypeNames(widget: RawWidget): string[] {
  const names = new Set<string>();

  collectOptionNames(widget.option, names);
  collectOptionNames(widget.options, names);

  if (Array.isArray(widget.children)) {
    for (const child of widget.children) {
      if (child && typeof child === "object") {
        const childRecord = child as RawWidget;
        collectOptionNames(childRecord.option, names);
        collectOptionNames(childRecord.options, names);
      }
    }
  }

  let extObj: unknown = widget.ext;
  if (typeof extObj === "string") {
    try {
      extObj = JSON.parse(extObj) as unknown;
    } catch {
      extObj = null;
    }
  }
  if (extObj && typeof extObj === "object") {
    const extRecord = extObj as Record<string, unknown>;
    for (const key of ["option", "options", "leave_types", "leaveTypes", "types", "list"]) {
      collectOptionNames(extRecord[key], names);
    }
  }

  return [...names];
}

function toVnDayRangeUtcIso(dateStr: string): { start: string; end: string } {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) {
    throw new Error(`Invalid date: ${dateStr}`);
  }
  const startMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 0, 0, 0) - VN_OFFSET_MS;
  const endMs = startMs + DAY_MS;
  return {
    start: new Date(startMs).toISOString().replace(".000Z", "Z"),
    end: new Date(endMs).toISOString().replace(".000Z", "Z"),
  };
}

function buildCreateForm(kind: ApprovalKind, dateStr: string): string {
  const { start, end } = toVnDayRangeUtcIso(dateStr);

  if (kind === "remote") {
    return JSON.stringify([
      {
        id: "widget17804706081600001",
        type: "dateInterval",
        value: {
          start,
          end,
          interval: 1,
          timezoneOffset: -420,
        },
      },
      {
        id: "widget17939523781130001",
        type: "textarea",
        value: "[TEST bot] xin hủy",
      },
    ]);
  }

  return JSON.stringify([
    {
      id: "widgetLeaveGroupV2",
      type: "leaveGroupV2",
      value: {
        start,
        end,
        interval: 1,
        unit: "DAY",
        name: "Annual leave",
        reason: "[TEST bot] xin hủy",
        timezoneOffset: -420,
      },
    },
  ]);
}

async function inspectApprovals(client: ReturnType<typeof createLarkClient>): Promise<void> {
  for (const [kind, approvalCode] of Object.entries(APPROVAL_CODES) as Array<[ApprovalKind, string]>) {
    const data = await client.request<{ form?: unknown }>("GET", `/approval/v4/approvals/${approvalCode}`);
    if (typeof data?.form !== "string") {
      throw new Error(`Unexpected response for ${kind} (${approvalCode}): missing form string`);
    }

    const widgets = JSON.parse(data.form) as unknown;
    if (!Array.isArray(widgets)) {
      throw new Error(`Unexpected form JSON for ${kind} (${approvalCode}): expected array`);
    }

    const summaries: WidgetSummary[] = widgets.map((raw) => {
      const widget = (raw && typeof raw === "object" ? raw : {}) as RawWidget;
      const summary: WidgetSummary = {
        id: widget.id ?? null,
        type: widget.type ?? null,
        name: widget.name ?? null,
        required: widget.required ?? null,
      };
      if (widget.type === "leaveGroupV2") {
        const leaveTypes = extractLeaveTypeNames(widget);
        if (leaveTypes.length > 0) {
          summary.leaveTypes = leaveTypes;
        }
      }
      return summary;
    });

    console.log(JSON.stringify({ approval: kind, approval_code: approvalCode, widgets: summaries }, null, 2));
  }
}

async function createInstance(
  client: ReturnType<typeof createLarkClient>,
  kind: ApprovalKind,
  openId: string,
  date: string,
): Promise<void> {
  const res = await client.request<{ instance_code?: string }>("POST", "/approval/v4/instances", {
    body: {
      approval_code: APPROVAL_CODES[kind],
      open_id: openId,
      form: buildCreateForm(kind, date),
    },
  });
  console.log(JSON.stringify({ instance_code: res?.instance_code ?? null }));
}

async function cancelInstance(
  client: ReturnType<typeof createLarkClient>,
  instanceCode: string,
  kind: ApprovalKind,
  openId: string,
): Promise<void> {
  const res = await client.request<Record<string, unknown>>("POST", "/approval/v4/instances/cancel", {
    query: { user_id_type: "open_id" },
    body: {
      approval_code: APPROVAL_CODES[kind],
      instance_code: instanceCode,
      user_id: openId,
    },
  });
  console.log(JSON.stringify({ canceled: true, instance_code: instanceCode, result: res ?? {} }));
}

async function main(): Promise<void> {
  const command = parseCliArgs(process.argv.slice(2));
  if (!command) {
    printUsage();
    process.exit(1);
  }

  const env = loadScriptEnv();
  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  try {
    if (command.mode === "inspect") {
      await inspectApprovals(client);
    } else if (command.mode === "create") {
      await createInstance(client, command.kind, command.openId, command.date);
    } else {
      await cancelInstance(client, command.instanceCode, command.kind, command.openId);
    }
  } catch (err) {
    if (err instanceof LarkApiError) {
      console.error(JSON.stringify({ code: err.code, msg: err.msg }));
      process.exit(1);
    }
    throw err;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
