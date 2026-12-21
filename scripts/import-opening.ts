import { readFileSync } from "node:fs";
import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, LarkApiError, type LarkClient } from "../src/lark/client";
import { createEmployeesRepo } from "../src/repo/employees";
import { DEFAULT_TIMEZONE } from "../src/repo/fields";
import { createLedgerRepo } from "../src/repo/ledger";
import { loadScriptEnv, loadWranglerVars, requireConfigVar } from "./env";
import {
  formatReport,
  OPENING_DATE,
  OPENING_REQUEST_ID,
  parseCliArgs,
  parseOpeningCsv,
  planOpeningImport,
} from "./opening-lib";

const BITABLE_CHECKBOX_TYPE = 7;

interface ListFieldsResponse {
  has_more?: boolean;
  page_token?: string;
  items?: Array<{
    field_id?: string;
    field_name?: string;
    type?: number;
  }>;
}

async function hasLeaveExemptField(
  client: LarkClient,
  appToken: string,
  tableId: string,
): Promise<boolean> {
  let pageToken: string | undefined;
  do {
    const data = await client.request<ListFieldsResponse>(
      "GET",
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`,
      {
        query: {
          page_size: 100,
          page_token: pageToken,
        },
      },
    );
    for (const item of data?.items ?? []) {
      if (item.field_name === "leave_exempt") {
        return true;
      }
    }
    pageToken = data?.has_more && data.page_token ? data.page_token : undefined;
  } while (pageToken);

  return false;
}

async function createLeaveExemptField(
  client: LarkClient,
  appToken: string,
  tableId: string,
): Promise<void> {
  await client.request(
    "POST",
    `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`,
    {
      body: {
        field_name: "leave_exempt",
        type: BITABLE_CHECKBOX_TYPE,
      },
    },
  );
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const rawCsv = readFileSync(opts.file, "utf8");
  const parsed = parseOpeningCsv(rawCsv);

  if (parsed.errors.length > 0) {
    console.error(`Validation failed (${parsed.errors.length} error(s)) — aborting before any writes:`);
    for (const err of parsed.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  const env = loadScriptEnv();
  const wranglerVars = loadWranglerVars();
  const baseAppToken = requireConfigVar("BASE_APP_TOKEN", wranglerVars);
  const tableEmployees = requireConfigVar("TABLE_EMPLOYEES", wranglerVars);
  const tableLedger = requireConfigVar("TABLE_LEDGER", wranglerVars);
  const timeZone =
    process.env.TIMEZONE?.trim() || wranglerVars.TIMEZONE?.trim() || DEFAULT_TIMEZONE;

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  const employeesRepo = createEmployeesRepo(client, baseAppToken, tableEmployees, timeZone);
  const ledgerRepo = createLedgerRepo(client, baseAppToken, tableLedger, timeZone);

  const [hasField, existingEmployees, existingOpeningLedgers] = await Promise.all([
    hasLeaveExemptField(client, baseAppToken, tableEmployees),
    employeesRepo.listAll(),
    ledgerRepo.listByRequestId(OPENING_REQUEST_ID),
  ]);

  if (!hasField) {
    if (opts.write) {
      await createLeaveExemptField(client, baseAppToken, tableEmployees);
      console.log('Created checkbox field "leave_exempt" on Employees table.');
    } else {
      console.log('[dry-run] Employees table is missing field "leave_exempt" (checkbox, type 7) — would create.');
    }
  } else {
    console.log('Field "leave_exempt" already exists on Employees table.');
  }

  const plan = planOpeningImport(parsed.rows, existingEmployees, existingOpeningLedgers);
  console.log("");
  console.log(formatReport(plan, parsed.skippedNoOpenId));

  if (!opts.write) {
    console.log("\nDry-run complete. Re-run with --write to apply changes to Base.");
    return;
  }

  let empCreated = 0;
  let empUpdated = 0;
  let ledCreated = 0;
  let ledUpdated = 0;

  for (const item of plan) {
    if (item.employeeAction === "create") {
      await employeesRepo.create({
        openId: item.row.openId,
        name: item.row.hrName,
        probationPassDate: item.row.probationPassDate,
        leaveExempt: item.row.leaveExempt,
        active: false,
      });
      empCreated++;
    } else if (item.employeeAction === "update" && item.employeeRecordId) {
      await employeesRepo.update(item.employeeRecordId, {
        name: item.row.hrName,
        probationPassDate: item.row.probationPassDate,
        leaveExempt: item.row.leaveExempt,
      });
      empUpdated++;
    }

    if (item.ledgerAction === "create") {
      await ledgerRepo.createForRequest({
        requestId: OPENING_REQUEST_ID,
        openId: item.row.openId,
        type: "leave",
        status: "approved",
        entries: [{ date: OPENING_DATE, amount: item.row.openingUsed }],
      });
      ledCreated++;
    } else if (item.ledgerAction === "update" && item.ledgerRecordId) {
      await ledgerRepo.updateAmount(item.ledgerRecordId, item.row.openingUsed);
      ledUpdated++;
    }
  }

  console.log(
    `\nApplied: Employees created=${empCreated}, updated=${empUpdated} | Ledger created=${ledCreated}, updated=${ledUpdated}`,
  );
}

main().catch((err) => {
  if (err instanceof LarkApiError) {
    console.error(`Lark API error (${err.code}): ${err.msg}`);
    process.exit(1);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
