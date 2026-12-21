import type { LeaveBalance, RemoteUsage } from "../domain/balance";
import { roundAmount } from "../domain/date";
import { createCard, divider, type LarkCard, markdown } from "./shared";

export type BalanceCardProps =
  | {
      year: number;
      month: number;
      leaveExempt: true;
      balance?: undefined;
      remote: RemoteUsage;
      remoteCap: number;
    }
  | {
      year: number;
      month: number;
      leaveExempt?: false;
      balance: LeaveBalance;
      remote: RemoteUsage;
      remoteCap: number;
    };

function formatDateDdMmYyyy(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function buildBalanceCard(props: BalanceCardProps): LarkCard {
  const remoteRemaining = Math.max(0, roundAmount(props.remoteCap - props.remote.approved));

  const leaveSection = props.leaveExempt
    ? [`**Phép năm ${props.year}**`, "Bạn thuộc diện không tính phép năm."].join("\n")
    : [
        `**Phép năm ${props.year}: ${props.balance.quota} ngày**`,
        ...(props.balance.carryRemaining > 0
          ? [
              `- Phép chuyển từ ${props.year - 1}: còn ${props.balance.carryRemaining} ngày (hết hạn ${formatDateDdMmYyyy(props.balance.carryExpires)})`,
            ]
          : []),
        `- Còn lại: **${props.balance.remaining} ngày**`,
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
