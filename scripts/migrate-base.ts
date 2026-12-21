import { getTenantAccessToken } from "../src/lark/auth";
import { createLarkClient, LarkApiError, type LarkClient } from "../src/lark/client";
import { loadScriptEnv, loadWranglerVars, requireConfigVar } from "./env";
import {
  type BitableFieldItem,
  EMPLOYEES_DESIRED_FIELDS,
  type MigrationAction,
  planTableMigration,
  REQUESTS_DESIRED_FIELDS,
} from "./migrate-base-lib";

interface ListFieldsResponse {
  has_more?: boolean;
  page_token?: string;
  items?: BitableFieldItem[];
}

async function listTableFields(
  client: LarkClient,
  appToken: string,
  tableId: string,
): Promise<BitableFieldItem[]> {
  const items: BitableFieldItem[] = [];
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
    if (Array.isArray(data?.items)) {
      items.push(...data.items);
    }
    pageToken = data?.has_more && data.page_token ? data.page_token : undefined;
  } while (pageToken);

  return items;
}

async function applyMigrationAction(
  client: LarkClient,
  appToken: string,
  action: MigrationAction,
): Promise<void> {
  if (action.kind === "create_field") {
    await client.request(
      "POST",
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(action.tableId)}/fields`,
      { body: action.field },
    );
    return;
  }

  await client.request(
    "PUT",
    `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(action.tableId)}/fields/${encodeURIComponent(action.fieldId)}`,
    {
      body: {
        field_name: action.fieldName,
        type: action.type,
        property: {
          options: action.mergedOptions,
        },
      },
    },
  );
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

async function main(): Promise<void> {
  const write = parseWriteFlag(process.argv.slice(2));
  const env = loadScriptEnv();
  const wranglerVars = loadWranglerVars();

  const appToken = requireConfigVar("BASE_APP_TOKEN", wranglerVars);
  const tableRequests = requireConfigVar("TABLE_REQUESTS", wranglerVars);
  const tableEmployees = requireConfigVar("TABLE_EMPLOYEES", wranglerVars);

  const token = await getTenantAccessToken(env.domain, env.appId, env.appSecret);
  const client = createLarkClient(env.domain, token);

  const [requestFields, employeeFields] = await Promise.all([
    listTableFields(client, appToken, tableRequests),
    listTableFields(client, appToken, tableEmployees),
  ]);

  const actions: MigrationAction[] = [
    ...planTableMigration("Requests", tableRequests, requestFields, REQUESTS_DESIRED_FIELDS),
    ...planTableMigration("Employees", tableEmployees, employeeFields, EMPLOYEES_DESIRED_FIELDS),
  ];

  if (actions.length === 0) {
    console.log("Base schema is already up to date. Nothing to migrate.");
    return;
  }

  console.log(`Planned ${actions.length} schema change(s):`);
  for (const action of actions) {
    if (action.kind === "create_field") {
      console.log(
        `- [create] ${action.tableName}.${action.field.field_name} (type=${action.field.type})`,
      );
    } else {
      console.log(
        `- [update] ${action.tableName}.${action.fieldName}: add options [${action.addedOptions.join(", ")}]`,
      );
    }
  }

  if (!write) {
    console.log("\nDry-run complete. Re-run with --write to apply changes.");
    return;
  }

  for (const action of actions) {
    await applyMigrationAction(client, appToken, action);
    if (action.kind === "create_field") {
      console.log(`Created ${action.tableName}.${action.field.field_name}`);
    } else {
      console.log(
        `Updated ${action.tableName}.${action.fieldName} (+${action.addedOptions.join(", ")})`,
      );
    }
  }
  console.log("\nMigration complete.");
}

main().catch((err) => {
  if (err instanceof LarkApiError) {
    console.error(`Lark API error (${err.code}): ${err.msg}`);
    process.exit(1);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
