import { buildResultCard } from "../cards";
import type { Env } from "../config";
import { roundAmount } from "../domain/date";
import { expandDays } from "../domain/days";
import type { RequestStatus } from "../domain/types";
import { getInstance } from "../lark/approval";
import { parseApprovalForm, parseTimeApprovalForm } from "../lark/approvalForm";
import { createLarkClient } from "../lark/client";
import { sendCard } from "../lark/im";
import { getCachedTenantAccessToken } from "../lark/token";
import { DEFAULT_TIMEZONE } from "../repo/fields";
import { createHolidaysRepo } from "../repo/holidays";
import { createLedgerRepo } from "../repo/ledger";
import {
  createRequestsRepo,
  isTimeRequestType,
  type StoredRequestType,
} from "../repo/requests";
import { yearsInRange } from "./requestFlow";

export interface ApprovalInstanceEvent {
  approvalCode: string;
  instanceCode: string;
  status: string;
}

export interface HandleApprovalDeps {
  fetchFn?: typeof fetch;
}

export type FinalRequestStatus = Exclude<RequestStatus, "pending">;

export function mapApprovalStatus(rawStatus: string): FinalRequestStatus | null {
  switch (rawStatus.trim().toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "REJECTED":
      return "rejected";
    case "CANCELED":
    case "CANCELLED":
    case "REVERTED":
    case "DELETED":
      return "canceled";
    case "PENDING":
    default:
      return null;
  }
}

function resolveRequestType(approvalCode: string, env: Env): StoredRequestType | null {
  if (!approvalCode) return null;
  if (env.APPROVAL_CODE_REMOTE && approvalCode === env.APPROVAL_CODE_REMOTE) return "remote";
  if (env.APPROVAL_CODE_LEAVE && approvalCode === env.APPROVAL_CODE_LEAVE) return "leave";
  if (env.APPROVAL_CODE_LATE && approvalCode === env.APPROVAL_CODE_LATE) return "late";
  if (env.APPROVAL_CODE_EARLY && approvalCode === env.APPROVAL_CODE_EARLY) return "early";
  return null;
}

export async function handleApprovalEvent(
  ev: ApprovalInstanceEvent,
  env: Env,
  deps: HandleApprovalDeps = {},
): Promise<void> {
  const requestType = resolveRequestType(ev.approvalCode, env);
  if (!requestType) {
    return;
  }

  const mappedStatus = mapApprovalStatus(ev.status);
  if (!mappedStatus) {
    return;
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const timeZone = env.TIMEZONE || DEFAULT_TIMEZONE;
  const token = await getCachedTenantAccessToken(env, fetchFn);
  const client = createLarkClient(env.LARK_DOMAIN, token, fetchFn);

  const requestsRepo = createRequestsRepo(client, env.BASE_APP_TOKEN, env.TABLE_REQUESTS, timeZone);

  const existing = await requestsRepo.getByInstanceCode(ev.instanceCode);
  if (existing) {
    if (existing.status === mappedStatus) {
      return;
    }
    await requestsRepo.updateStatus(existing.requestId, mappedStatus);
    if (!isTimeRequestType(existing.type)) {
      const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);
      await ledgerRepo.updateStatusByRequestId(existing.requestId, mappedStatus);
    }

    await sendCard(
      client,
      existing.openId,
      buildResultCard({
        status: mappedStatus,
        type: existing.type,
        startDate: existing.startDate,
        endDate: existing.endDate,
        startPart: existing.startPart,
        endPart: existing.endPart,
        totalDays: existing.totalDays,
        time: existing.time,
        minutes: existing.minutes,
        instanceCode: existing.approvalInstanceCode || ev.instanceCode,
      }),
    );
    return;
  }

  // External request created directly in Lark Approval (plan 8.2): record in Base without DM.
  const instance = await getInstance(client, ev.instanceCode);
  if (!instance.open_id || !instance.form) {
    return;
  }

  const finalStatus: RequestStatus = instance.reverted ? "canceled" : mappedStatus;

  if (isTimeRequestType(requestType)) {
    const parsedTime = parseTimeApprovalForm(requestType, instance.form, timeZone);
    if (!parsedTime) {
      return;
    }

    const requestId = crypto.randomUUID();
    await requestsRepo.create({
      requestId,
      openId: instance.open_id,
      type: parsedTime.kind,
      startDate: parsedTime.date,
      endDate: parsedTime.date,
      totalDays: 0,
      time: parsedTime.time,
      minutes: parsedTime.minutes,
      reason: parsedTime.reason ?? "",
      status: finalStatus,
      approvalInstanceCode: ev.instanceCode,
      source: "form",
    });
    return;
  }

  const parsed = parseApprovalForm(requestType, instance.form, timeZone);
  if (!parsed) {
    return;
  }

  const years = yearsInRange(parsed.start, parsed.end);
  const holidays =
    env.BASE_APP_TOKEN && env.TABLE_HOLIDAYS
      ? await createHolidaysRepo(client, env.BASE_APP_TOKEN, env.TABLE_HOLIDAYS, timeZone).listYears(
          years,
        )
      : new Set<string>();

  const days = expandDays(parsed, holidays);
  const totalDays = roundAmount(days.reduce((sum, d) => sum + d.amount, 0));
  const requestId = crypto.randomUUID();

  await requestsRepo.create({
    requestId,
    openId: instance.open_id,
    type: parsed.type,
    startDate: parsed.start,
    endDate: parsed.end,
    startPart: parsed.startPart,
    endPart: parsed.endPart,
    totalDays,
    reason: parsed.reason ?? "",
    status: finalStatus,
    approvalInstanceCode: ev.instanceCode,
    source: "form",
  });

  const ledgerRepo = createLedgerRepo(client, env.BASE_APP_TOKEN, env.TABLE_LEDGER, timeZone);
  await ledgerRepo.createForRequest({
    requestId,
    openId: instance.open_id,
    type: parsed.type,
    status: finalStatus,
    entries: days,
  });
}
