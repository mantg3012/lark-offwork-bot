import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, LarkApiError, type LarkClient } from "../src/lark/client";
import { loadScriptEnv } from "./env";

const BITABLE_TYPE = {
  Text: 1,
  Number: 2,
  SingleSelect: 3,
  DateTime: 5,
  Checkbox: 7,
} as const;

interface BitableFieldDef {
  field_name: string;
  type: number;
  property?: {
    options: Array<{ name: string }>;
  };
}

interface TableSpec {
  name: string;
  envVar: string;
  fields: BitableFieldDef[];
}

function textField(field_name: string): BitableFieldDef {
  return { field_name, type: BITABLE_TYPE.Text };
}

function numberField(field_name: string): BitableFieldDef {
  return { field_name, type: BITABLE_TYPE.Number };
}

function dateField(field_name: string): BitableFieldDef {
  return { field_name, type: BITABLE_TYPE.DateTime };
}

function checkboxField(field_name: string): BitableFieldDef {
  return { field_name, type: BITABLE_TYPE.Checkbox };
}

function singleSelectField(field_name: string, options: string[]): BitableFieldDef {
  return {
    field_name,
    type: BITABLE_TYPE.SingleSelect,
    property: {
      options: options.map((name) => ({ name })),
    },
  };
}

const TABLE_SPECS: TableSpec[] = [
  {
    name: "Employees",
    envVar: "TABLE_EMPLOYEES",
    fields: [
      textField("open_id"),
      textField("name"),
      dateField("probation_pass_date"),
      checkboxField("active"),
      checkboxField("leave_exempt"),
    ],
  },
  {
    name: "Requests",
    envVar: "TABLE_REQUESTS",
    fields: [
      textField("request_id"),
      textField("open_id"),
      singleSelectField("type", ["leave", "remote", "late", "early"]),
      dateField("start_date"),
      dateField("end_date"),
      singleSelectField("start_part", ["full", "morning", "afternoon"]),
      singleSelectField("end_part", ["full", "morning", "afternoon"]),
      numberField("total_days"),
      textField("time"),
      numberField("minutes"),
      textField("reason"),
      singleSelectField("status", ["pending", "approved", "rejected", "canceled"]),
      textField("approval_instance_code"),
      singleSelectField("source", ["rule", "ai", "form"]),
      dateField("created_at"),
      dateField("updated_at"),
    ],
  },
  {
    name: "Ledger",
    envVar: "TABLE_LEDGER",
    fields: [
      textField("request_id"),
      textField("open_id"),
      singleSelectField("type", ["leave", "remote"]),
      dateField("date"),
      numberField("amount"),
      numberField("year"),
      numberField("month"),
      singleSelectField("status", ["pending", "approved", "rejected", "canceled"]),
    ],
  },
  {
    name: "Holidays",
    envVar: "TABLE_HOLIDAYS",
    fields: [dateField("date"), textField("name")],
  },
  {
    name: "Config",
    envVar: "TABLE_CONFIG",
    fields: [textField("key"), textField("value")],
  },
  {
    name: "ParseLog",
    envVar: "TABLE_PARSELOG",
    fields: [
      textField("text"),
      textField("ai_result"),
      textField("final_result"),
      dateField("created_at"),
    ],
  },
];

const CONFIG_SEEDS: Array<{ key: string; value: string }> = [
  { key: "ANNUAL_QUOTA", value: "12" },
  { key: "MONTHLY_ACCRUAL", value: "1" },
  { key: "REMOTE_MONTHLY_CAP", value: "5" },
  { key: "ACCRUAL_TIMING", value: "start" },
  { key: "PROBATION_CUTOFF_DAY", value: "15" },
  { key: "RESERVE_PENDING_LEAVE", value: "true" },
  { key: "TIMEZONE", value: "Asia/Ho_Chi_Minh" },
];

interface ListTablesResponse {
  has_more?: boolean;
  page_token?: string;
  items?: Array<{
    table_id: string;
    name: string;
  }>;
}

interface CreateTableResponse {
  table_id: string;
}

function requireBaseAppToken(): string {
  const value = process.env.BASE_APP_TOKEN;
  if (typeof value !== "string" || value.trim() === "") {
    console.error("Missing or empty required env variable: BASE_APP_TOKEN");
    process.exit(1);
  }
  return value.trim();
}

async function listExistingTables(client: LarkClient, appToken: string): Promise<Map<string, string>> {
  const existing = new Map<string, string>();
  let pageToken: string | undefined;

  do {
    const data = await client.request<ListTablesResponse>(
      "GET",
      `/bitable/v1/apps/${appToken}/tables`,
      {
        query: {
          page_size: 100,
          page_token: pageToken,
        },
      },
    );

    for (const item of data.items ?? []) {
      if (item.name && item.table_id) {
        existing.set(item.name, item.table_id);
      }
    }

    pageToken = data.has_more && data.page_token ? data.page_token : undefined;
  } while (pageToken);

  return existing;
}

async function seedConfigTable(client: LarkClient, appToken: string, tableId: string): Promise<void> {
  await client.request("POST", `/bitable/v1/apps/${appToken}/tables/${tableId}/records/batch_create`, {
    body: {
      records: CONFIG_SEEDS.map((entry) => ({ fields: entry })),
    },
  });
}

async function main(): Promise<void> {
  const env = loadScriptEnv();
  const appToken = requireBaseAppToken();

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  const existing = await listExistingTables(client, appToken);
  const resolved = new Map<string, string>();

  for (const spec of TABLE_SPECS) {
    const existingId = existing.get(spec.name);
    if (existingId) {
      console.log(`Skipped existing table "${spec.name}" (${existingId})`);
      resolved.set(spec.envVar, existingId);
      continue;
    }

    const created = await client.request<CreateTableResponse>(
      "POST",
      `/bitable/v1/apps/${appToken}/tables`,
      {
        body: {
          table: {
            name: spec.name,
            fields: spec.fields,
          },
        },
      },
    );

    if (!created?.table_id) {
      throw new Error(`Failed to create table "${spec.name}": missing table_id in response`);
    }

    console.log(`Created table "${spec.name}" (${created.table_id})`);
    resolved.set(spec.envVar, created.table_id);

    if (spec.name === "Config") {
      await seedConfigTable(client, appToken, created.table_id);
      console.log(`Seeded ${CONFIG_SEEDS.length} config entries into "Config"`);
    }
  }

  console.log("\n# Paste into wrangler.toml [vars]:");
  for (const spec of TABLE_SPECS) {
    console.log(`${spec.envVar} = "${resolved.get(spec.envVar) ?? ""}"`);
  }
}

main().catch((err) => {
  if (err instanceof LarkApiError) {
    console.error(`Lark API error (${err.code}): ${err.msg}`);
    process.exit(1);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
