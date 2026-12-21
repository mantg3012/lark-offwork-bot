export type RequestType = "leave" | "remote";
export type DayPart = "full" | "morning" | "afternoon";
export type RequestStatus = "pending" | "approved" | "rejected" | "canceled";

export interface DayEntry {
  date: string;
  amount: number; // 1 | 0.5
}

export interface LedgerEntry extends DayEntry {
  type: RequestType;
  status: RequestStatus;
}

export interface ParsedRequest {
  type: RequestType;
  start: string;
  startPart: DayPart;
  end: string;
  endPart: DayPart;
  reason?: string;
}

export interface PolicyConfig {
  annualQuota: number;          // 12
  monthlyAccrual: number;       // 1
  remoteMonthlyCap: number;     // 5
  accrualTiming: "start" | "end";
  probationCutoffDay: number;   // 15
  reservePendingLeave: boolean; // true
  advanceLeave: boolean;        // true
  carryoverExpiry: string;      // "03-31" (MM-DD)
  carryoverBaseYear: number;    // 2026
}

export const DEFAULT_CONFIG: PolicyConfig = {
  annualQuota: 12,
  monthlyAccrual: 1,
  remoteMonthlyCap: 5,
  accrualTiming: "start",
  probationCutoffDay: 15,
  reservePendingLeave: true,
  advanceLeave: true,
  carryoverExpiry: "03-31",
  carryoverBaseYear: 2026,
};
