import type { LeaveBalance, RemoteUsage } from "../domain/balance";
import { roundAmount } from "../domain/date";
import { createCard, divider, type LarkCard, markdown } from "./shared";

export interface BalanceCardProps {
  year: number;
  month: number;
  balance: LeaveBalance;
  remote: RemoteUsage;
  remoteCap: number;
}

export function buildBalanceCard(props: BalanceCardProps): LarkCard {
  const remoteRemaining = Math.max(0, roundAmount(props.remoteCap - props.remote.approved));

  const leaveSection = [
    `**Phép năm ${props.year}**`,
    `- Còn lại: **${props.balance.remaining} ngày**`,
    `- Đã tích: ${props.balance.accrued} / ${props.balance.annualQuota} ngày`,
    `- Đã dùng (đã duyệt): ${props.balance.used} ngày`,
    `- Đang chờ duyệt: ${props.balance.pending} ngày`,
  ].join("\n");

  const remoteSection = [
    `**Remote tháng ${props.month}/${props.year}**`,
    `- Đã duyệt: **${props.remote.approved} / ${props.remoteCap} ngày**`,
    `- Đang chờ duyệt: ${props.remote.pending} ngày`,
    `- Còn lại: ${remoteRemaining} ngày`,
  ].join("\n");

  return createCard("Quỹ phép & Remote", "turquoise", [
    markdown(leaveSection),
    divider(),
    markdown(remoteSection),
  ]);
}
