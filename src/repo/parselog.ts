import { batchCreate } from "../lark/bitable";
import type { LarkClient } from "../lark/client";

export interface ParseLogEntry {
  text: string;
  aiResult?: string;
  finalResult?: string;
  createdAt?: number;
}

export interface ParseLogRepo {
  log(entry: ParseLogEntry): Promise<void>;
}

/**
 * Records unparsed messages to ParseLog without any user identifier (privacy rule 4.6 / 11).
 */
export function createParseLogRepo(
  client: LarkClient,
  appToken: string,
  tableId: string,
): ParseLogRepo {
  return {
    async log(entry: ParseLogEntry): Promise<void> {
      await batchCreate(client, appToken, tableId, [
        {
          fields: {
            text: entry.text,
            ai_result: entry.aiResult ?? "",
            final_result: entry.finalResult ?? "",
            created_at: entry.createdAt ?? Date.now(),
          },
        },
      ]);
    },
  };
}
