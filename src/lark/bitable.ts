import type { LarkClient } from "./client";

export const BITABLE_MAX_BATCH_SIZE = 500;

export interface BitableRecord {
  record_id: string;
  fields: Record<string, unknown>;
}

export interface BitableFilterCondition {
  field_name: string;
  operator:
    | "is"
    | "isNot"
    | "contains"
    | "doesNotContain"
    | "isEmpty"
    | "isNotEmpty"
    | "isGreater"
    | "isGreaterEqual"
    | "isLess"
    | "isLessEqual";
  value?: Array<string | number>;
}

export interface BitableFilter {
  conjunction: "and" | "or";
  conditions: BitableFilterCondition[];
}

interface SearchRecordsResponse {
  items?: BitableRecord[];
  has_more?: boolean;
  page_token?: string;
  total?: number;
}

interface BatchRecordsResponse {
  records?: BitableRecord[];
}

export async function searchRecords(
  client: LarkClient,
  appToken: string,
  tableId: string,
  filter?: BitableFilter,
  initialPageToken?: string,
): Promise<BitableRecord[]> {
  const results: BitableRecord[] = [];
  let pageToken = initialPageToken;

  do {
    const data = await client.request<SearchRecordsResponse>(
      "POST",
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/search`,
      {
        query: {
          page_size: BITABLE_MAX_BATCH_SIZE,
          page_token: pageToken,
        },
        body: filter ? { filter } : {},
      },
    );

    if (Array.isArray(data?.items)) {
      results.push(...data.items);
    }

    pageToken = data?.has_more && data.page_token ? data.page_token : undefined;
  } while (pageToken);

  return results;
}

export async function batchCreate(
  client: LarkClient,
  appToken: string,
  tableId: string,
  records: ReadonlyArray<{ fields: Record<string, unknown> }>,
): Promise<BitableRecord[]> {
  if (records.length === 0) return [];
  const created: BitableRecord[] = [];

  for (let i = 0; i < records.length; i += BITABLE_MAX_BATCH_SIZE) {
    const chunk = records.slice(i, i + BITABLE_MAX_BATCH_SIZE);
    const data = await client.request<BatchRecordsResponse>(
      "POST",
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_create`,
      {
        body: { records: chunk },
      },
    );
    if (Array.isArray(data?.records)) {
      created.push(...data.records);
    }
  }

  return created;
}

export async function batchUpdate(
  client: LarkClient,
  appToken: string,
  tableId: string,
  records: ReadonlyArray<{ record_id: string; fields: Record<string, unknown> }>,
): Promise<BitableRecord[]> {
  if (records.length === 0) return [];
  const updated: BitableRecord[] = [];

  for (let i = 0; i < records.length; i += BITABLE_MAX_BATCH_SIZE) {
    const chunk = records.slice(i, i + BITABLE_MAX_BATCH_SIZE);
    const data = await client.request<BatchRecordsResponse>(
      "POST",
      `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records/batch_update`,
      {
        body: { records: chunk },
      },
    );
    if (Array.isArray(data?.records)) {
      updated.push(...data.records);
    }
  }

  return updated;
}
