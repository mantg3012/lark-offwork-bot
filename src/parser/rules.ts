import type { DayPart, ParsedRequest, RequestType } from "../domain/types";
import {
  type NormalizedText,
  type VietnameseWeekday,
  type WeekModifier,
  normalizeWithMap,
  resolveAbsoluteDate,
  resolveRelativeDate,
  resolveWeekday,
} from "./dates";

export type ParseResult =
  | { ok: true; data: ParsedRequest }
  | { ok: false; reason: "no_type" | "no_date" | "ambiguous" | "invalid_range" };

interface Span {
  start: number;
  end: number;
}

interface TypeMatch {
  type: RequestType;
  span: Span;
}

interface TypeScanResult {
  kind: "none" | "single" | "ambiguous";
  type?: RequestType;
  spans: Span[];
}

interface DateAtom {
  start: number;
  end: number;
  date: string;
  part: DayPart;
  hasExplicitPart: boolean;
  hasHalfDayWord: boolean;
  weekday?: VietnameseWeekday;
  weekModifier?: WeekModifier;
  precededByTu: boolean;
}

const LEAVE_PATTERNS = [
  /\b(?:xin\s+)?nghi\s+phep\b/g,
  /\b(?:xin\s+)?nghi\b/g,
  /\b(?:xin\s+)?off\b/g,
];

const REMOTE_PATTERNS = [
  /\b(?:xin\s+)?(?:remote|wfh|work\s+from\s+home)\b/g,
  /\b(?:xin\s+)?lam\s+(?:viec\s+)?(?:o\s+nha|tai\s+nha|online)\b/g,
];

// Standalone "này" (accented) means "this", not "today"; "nghĩ"/"nghị" are not "nghỉ".
const INVALID_NGHI_ACCENTS = new Set(["nghĩ", "nghị", "nghì"]);
const NAY_DEMONSTRATIVE_PREDECESSORS = new Set([
  "tuan",
  "thang",
  "nam",
  "ngay",
  "luc",
  "viec",
  "chuyen",
  "dot",
  "ky",
  "cai",
  "cho",
  "phia",
  "lan",
  "ben",
  "ngoai",
  "trong",
  "nhu",
  "the",
]);

const AMBIGUOUS_PHRASES_RE =
  /\b(?:dau\s+tuan|cuoi\s+tuan|giua\s+tuan|het\s+tuan|dau\s+thang|cuoi\s+thang|giua\s+thang|het\s+thang|may\s+hom|may\s+ngay|vai\s+hom|vai\s+ngay|it\s+hom|it\s+ngay|mai\s+mot|hom\s+sau|bua\s+sau)\b/;

const STANDALONE_WEEK_OR_MONTH_RE =
  /\b(?:tuan\s+(?:nay|sau|toi)|thang\s+(?:nay|sau|toi))\b/g;

const RANGE_CONNECTOR_RE =
  /^\s*(?:(?:cho\s+)?(?:den|toi)(?:\s+het(?:\s+ngay)?)?|-|–|—|->|→)\s*$/;

const PART_PREFIX_RE =
  /(?:(?:(?:tu\s+)?(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu|(?:vao\s+)?(?:nua\s+ngay\s+)?(?:buoi\s+)?(sang|chieu)(?:\s+nua\s+ngay)?|(ca\s+ngay|nguyen\s+ngay|full\s+ngay))\s+(?:(?:vao|ngay|hom)\s+)*|(?:(?:vao|ngay|hom)\s+)+)$/;

const PART_SUFFIX_RE =
  /^(?:\s+(?:tu\s+)?(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu|\s+(?:vao\s+)?(?:nua\s+ngay\s+)?(?:buoi\s+)?(sang|chieu)(?:\s+nua\s+ngay)?|\s+(ca\s+ngay|nguyen\s+ngay|full\s+ngay)|\s+nua\s+ngay)\b/;

const FULL_DAY_RANGE_PART_RE =
  /(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu/;

const HALF_DAY_WORD_RE = /\bnua\s+ngay\b/;

function getOriginalSlice(norm: NormalizedText, start: number, end: number): string {
  return norm.original.slice(norm.origStart[start], norm.origEnd[end - 1]);
}

function isValidNghiMatch(norm: NormalizedText, matchStart: number, matchText: string): boolean {
  const idx = matchText.lastIndexOf("nghi");
  if (idx === -1) return true;
  const wordStart = matchStart + idx;
  const origWord = getOriginalSlice(norm, wordStart, wordStart + 4)
    .normalize("NFC")
    .toLowerCase();
  if (INVALID_NGHI_ACCENTS.has(origWord)) {
    return false;
  }
  // Avoid unaccented "nghi ngờ" / "nghi vấn" (doubt/suspect).
  const after = norm.normalized.slice(wordStart + 4);
  if (origWord === "nghi" && /^\s+(?:ngo|van)\b/.test(after)) {
    return false;
  }
  return true;
}

function scanType(norm: NormalizedText): TypeScanResult {
  const leaveMatches: TypeMatch[] = [];
  const remoteMatches: TypeMatch[] = [];

  for (const re of LEAVE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm.normalized)) !== null) {
      if (!isValidNghiMatch(norm, m.index, m[0])) {
        continue;
      }
      leaveMatches.push({
        type: "leave",
        span: { start: m.index, end: m.index + m[0].length },
      });
    }
  }

  for (const re of REMOTE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm.normalized)) !== null) {
      remoteMatches.push({
        type: "remote",
        span: { start: m.index, end: m.index + m[0].length },
      });
    }
  }

  if (leaveMatches.length > 0 && remoteMatches.length > 0) {
    return { kind: "ambiguous", spans: [] };
  }

  const matches = leaveMatches.length > 0 ? leaveMatches : remoteMatches;
  if (matches.length === 0) {
    return { kind: "none", spans: [] };
  }

  // Pick longest match first (e.g. "xin nghi phep" over "nghi").
  matches.sort((a, b) => b.span.end - b.span.start - (a.span.end - a.span.start) || a.span.start - b.span.start);
  return {
    kind: "single",
    type: matches[0].type,
    spans: [matches[0].span],
  };
}

/** Return true if the message contains a leave/remote request type keyword. */
export function looksLikeRequest(text: string): boolean {
  const norm = normalizeWithMap(text);
  return scanType(norm).kind !== "none";
}

function overlapsAny(start: number, end: number, spans: Span[]): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function isStandaloneNayValid(norm: NormalizedText, start: number, end: number): boolean {
  const orig = getOriginalSlice(norm, start, end).normalize("NFC").toLowerCase();
  if (orig === "này") {
    return false;
  }
  const before = norm.normalized.slice(0, start).trimEnd();
  if (before.length === 0) return true;
  const lastWordMatch = /([a-z0-9]+)$/.exec(before);
  if (lastWordMatch && NAY_DEMONSTRATIVE_PREDECESSORS.has(lastWordMatch[1])) {
    return false;
  }
  return true;
}

function parseWeekModifier(raw: string | undefined): WeekModifier | undefined {
  if (!raw) return undefined;
  if (raw === "tuan nay") return "this";
  if (raw === "tuan sau" || raw === "tuan toi") return "next";
  return undefined;
}

interface RawAtom {
  start: number;
  end: number;
  date: string;
  weekday?: VietnameseWeekday;
  weekModifier?: WeekModifier;
}

function findRawDateAtoms(norm: NormalizedText, today: string): RawAtom[] {
  const text = norm.normalized;
  const occupied: Span[] = [];
  const atoms: RawAtom[] = [];

  const claim = (atom: RawAtom): boolean => {
    if (overlapsAny(atom.start, atom.end, occupied)) return false;
    occupied.push({ start: atom.start, end: atom.end });
    atoms.push(atom);
    return true;
  };

  // 1. ISO date: YYYY-MM-DD or YYYY/MM/DD
  const isoRe = /\b(\d{4})([/-])(\d{1,2})\2(\d{1,2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = isoRe.exec(text)) !== null) {
    const resolved = resolveAbsoluteDate(Number(m[4]), Number(m[3]), Number(m[1]), today);
    if (resolved) {
      claim({ start: m.index, end: m.index + m[0].length, date: resolved });
    }
  }

  // 2. DD/MM[/YYYY] or DD-MM[-YYYY] (same separator for year, avoiding DD/MM-DD/MM collision)
  const absRe = /\b(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}|\d{2}(?![/-]\d)))?\b/g;
  while ((m = absRe.exec(text)) !== null) {
    if (overlapsAny(m.index, m.index + m[0].length, occupied)) continue;
    const year = m[4] ? Number(m[4]) : undefined;
    const resolved = resolveAbsoluteDate(Number(m[1]), Number(m[3]), year, today);
    if (resolved) {
      claim({ start: m.index, end: m.index + m[0].length, date: resolved });
    }
  }

  // 3. Weekdays: thứ 2..7, t2..t7, chủ nhật, cn + optional tuần này/sau/tới
  const weekdayRe =
    /\b(?:thu\s*([2-7])|t([2-7])|(chu\s+nhat|cn))(?:\s+(tuan\s+(?:nay|sau|toi)))?\b/g;
  while ((m = weekdayRe.exec(text)) !== null) {
    const numStr = m[1] ?? m[2];
    const weekday: VietnameseWeekday = numStr ? (Number(numStr) as VietnameseWeekday) : 8;
    const modifier = parseWeekModifier(m[4]);
    const resolved = resolveWeekday(weekday, today, modifier);
    claim({
      start: m.index,
      end: m.index + m[0].length,
      date: resolved,
      weekday,
      weekModifier: modifier,
    });
  }

  // 4. Relative dates: hôm nay, bữa nay, ngày mai, mai, ngày mốt, ngày kia, mốt, nay
  const relRe = /\b(hom\s+nay|bua\s+nay|ngay\s+mai|ngay\s+kia|ngay\s+mot|mai|mot|nay)\b/g;
  while ((m = relRe.exec(text)) !== null) {
    if (overlapsAny(m.index, m.index + m[0].length, occupied)) continue;
    const token = m[1];
    if (token === "nay" && !isStandaloneNayValid(norm, m.index, m.index + m[0].length)) {
      continue;
    }
    const kind =
      token === "hom nay" || token === "bua nay" || token === "nay"
        ? "today"
        : token === "ngay mai" || token === "mai"
          ? "tomorrow"
          : "day_after_tomorrow";
    claim({
      start: m.index,
      end: m.index + m[0].length,
      date: resolveRelativeDate(kind, today),
    });
  }

  atoms.sort((a, b) => a.start - b.start);
  return atoms;
}

function attachPartsAndPrefixes(
  norm: NormalizedText,
  rawAtoms: RawAtom[],
): { atoms: DateAtom[]; error?: "ambiguous" } {
  const text = norm.normalized;
  const atoms: DateAtom[] = [];

  for (let i = 0; i < rawAtoms.length; i++) {
    const raw = rawAtoms[i];
    const prevEnd = i > 0 ? atoms[i - 1].end : 0;
    const nextStart = i + 1 < rawAtoms.length ? rawAtoms[i + 1].start : text.length;

    let start = raw.start;
    let end = raw.end;
    let part: DayPart = "full";
    let hasExplicitPart = false;
    let hasHalfDayWord = false;

    // Prefix: e.g. "sáng ", "buổi chiều ngày ", "nửa ngày sáng ", "vào ngày "
    const beforeSlice = text.slice(prevEnd, start);
    const prefixMatch = PART_PREFIX_RE.exec(beforeSlice);
    if (prefixMatch) {
      const matchedText = prefixMatch[0];
      // Do not consume a range connector (e.g. "đến sáng" belongs to this atom, but "đến " itself is connector).
      const connTrim = matchedText.replace(/^(?:den|toi|-|–|—|->|→)\s+/, "");
      const prefixLen = connTrim.length;
      if (prefixLen > 0) {
        start -= prefixLen;
        if (FULL_DAY_RANGE_PART_RE.test(connTrim)) {
          part = "full";
          hasExplicitPart = true;
        } else if (prefixMatch[1]) {
          part = prefixMatch[1] === "sang" ? "morning" : "afternoon";
          hasExplicitPart = true;
        } else if (prefixMatch[2]) {
          part = "full";
          hasExplicitPart = true;
        }
        if (HALF_DAY_WORD_RE.test(connTrim)) {
          hasHalfDayWord = true;
        }
      }
    }

    // Check for "tu " right before `start` (outside prefix)
    let precededByTu = false;
    const beforeWithTu = text.slice(prevEnd, start);
    const tuMatch = /(?:^|\s)(tu\s+)$/.exec(beforeWithTu);
    if (tuMatch) {
      precededByTu = true;
      start -= tuMatch[1].length;
    }

    // Suffix: e.g. " buổi sáng", " chiều", " nửa ngày sáng", " nửa ngày"
    const afterSlice = text.slice(end, nextStart);
    const suffixMatch = PART_SUFFIX_RE.exec(afterSlice);
    if (suffixMatch) {
      const suffixText = suffixMatch[0];
      if (HALF_DAY_WORD_RE.test(suffixText)) {
        hasHalfDayWord = true;
      }
      if (FULL_DAY_RANGE_PART_RE.test(suffixText)) {
        if (hasExplicitPart && part !== "full") {
          return { atoms: [], error: "ambiguous" };
        }
        part = "full";
        hasExplicitPart = true;
        end += suffixText.length;
      } else if (suffixMatch[1]) {
        const suffixPart: DayPart = suffixMatch[1] === "sang" ? "morning" : "afternoon";
        if (hasExplicitPart && part !== suffixPart) {
          return { atoms: [], error: "ambiguous" };
        }
        part = suffixPart;
        hasExplicitPart = true;
        end += suffixText.length;
      } else if (suffixMatch[2]) {
        if (hasExplicitPart && part !== "full") {
          return { atoms: [], error: "ambiguous" };
        }
        part = "full";
        hasExplicitPart = true;
        end += suffixText.length;
      } else {
        // Standalone "nửa ngày" after date without sáng/chiều
        end += suffixText.length;
        if (!hasExplicitPart) {
          return { atoms: [], error: "ambiguous" };
        }
      }
    }

    if (hasHalfDayWord && !hasExplicitPart) {
      return { atoms: [], error: "ambiguous" };
    }

    atoms.push({
      start,
      end,
      date: raw.date,
      part,
      hasExplicitPart,
      hasHalfDayWord,
      weekday: raw.weekday,
      weekModifier: raw.weekModifier,
      precededByTu,
    });
  }

  return { atoms };
}

function hasAmbiguousPhrases(norm: NormalizedText, atoms: DateAtom[]): boolean {
  const text = norm.normalized;
  if (AMBIGUOUS_PHRASES_RE.test(text)) {
    return true;
  }

  // Standalone "nửa ngày" when not already consumed by a date atom with explicit sáng/chiều.
  const halfRe = /\bnua\s+ngay\b/g;
  let m: RegExpExecArray | null;
  while ((m = halfRe.exec(text)) !== null) {
    const insideAtom = atoms.some((a) => m!.index >= a.start && m!.index < a.end);
    if (!insideAtom) {
      return true;
    }
  }

  // Standalone "tuần này"/"tuần sau"/"tuần tới" or "tháng này"/"tháng sau"/"tháng tới" not attached to a weekday.
  STANDALONE_WEEK_OR_MONTH_RE.lastIndex = 0;
  while ((m = STANDALONE_WEEK_OR_MONTH_RE.exec(text)) !== null) {
    const insideAtom = atoms.some((a) => m!.index >= a.start && m!.index < a.end);
    if (!insideAtom) {
      // Allow "tháng này" only if it looks like nothing? Actually standalone "tuần sau"/"tháng sau" is ambiguous.
      return true;
    }
  }

  return false;
}

function normalizeMultiDayParts(
  startDate: string,
  endDate: string,
  rawStartPart: DayPart,
  rawEndPart: DayPart,
): { ok: true; startPart: DayPart; endPart: DayPart } | { ok: false; reason: "invalid_range" } {
  if (startDate > endDate) {
    return { ok: false, reason: "invalid_range" };
  }

  if (startDate === endDate) {
    if (rawStartPart === "afternoon" && rawEndPart === "morning") {
      return { ok: false, reason: "invalid_range" };
    }
    if (rawStartPart === rawEndPart) {
      return { ok: true, startPart: rawStartPart, endPart: rawEndPart };
    }
    if (rawStartPart === "full" && rawEndPart === "morning") {
      return { ok: true, startPart: "morning", endPart: "morning" };
    }
    if (rawStartPart === "afternoon" && rawEndPart === "full") {
      return { ok: true, startPart: "afternoon", endPart: "afternoon" };
    }
    // morning -> afternoon, morning -> full, full -> afternoon all cover the full workday.
    return { ok: true, startPart: "full", endPart: "full" };
  }

  // Multi-day requests in domain/days.ts allow startPart in {full, afternoon} and endPart in {full, morning}.
  const startPart: DayPart = rawStartPart === "morning" ? "full" : rawStartPart;
  const endPart: DayPart = rawEndPart === "afternoon" ? "full" : rawEndPart;
  return { ok: true, startPart, endPart };
}

const LEADING_REASON_FILLER_RE =
  /^(?:mình|minh|em|anh|chị|tôi|tớ|xin|cho|được|duoc|nhé|nhe|nha|ạ)(?![\p{L}\p{N}_])[\s,:;\-–—→.!]*/iu;

const TRAILING_REASON_PARTICLE_RE =
  /(?:[\s,:;\-–—→.!?]*(?<![\p{L}\p{N}_])(?:(?:(?:có|co)\s+)?(?:được|duoc|đc|dc)\s+(?:không|khong|ko)(?:\s+(?:nhé|nhe|nha|ạ))?|(?:không|khong)\s+ạ|nhé|nhe|nha|ạ)(?![\p{L}\p{N}_])[\s,:;\-–—→.!?]*|[\s,:;\-–—→.!?]+)$/iu;

function extractReason(norm: NormalizedText, removedNormSpans: Span[]): string | undefined {
  const origSpans = removedNormSpans
    .filter((s) => s.end > s.start)
    .map((s) => ({
      start: norm.origStart[s.start],
      end: norm.origEnd[s.end - 1],
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: Span[] = [];
  for (const s of origSpans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
    } else {
      merged.push({ ...s });
    }
  }

  const pieces: string[] = [];
  let cursor = 0;
  for (const s of merged) {
    if (s.start > cursor) {
      pieces.push(norm.original.slice(cursor, s.start));
    }
    cursor = s.end;
  }
  if (cursor < norm.original.length) {
    pieces.push(norm.original.slice(cursor));
  }

  let reason = pieces
    .join(" ")
    .normalize("NFC")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,:;\-–—→.]+|[\s,:;\-–—→]+$/g, "")
    .trim();

  // Strip leading pronouns/fillers and trailing polite particles repeatedly.
  let prev: string;
  do {
    prev = reason;
    reason = reason.replace(LEADING_REASON_FILLER_RE, "").replace(TRAILING_REASON_PARTICLE_RE, "").trim();
  } while (reason !== prev);

  reason = reason.replace(/^[\s,:;\-–—→.]+|[\s,:;\-–—→]+$/g, "").trim();

  // If only punctuation/dots remain, treat as empty.
  if (!/[\p{L}\p{N}]/u.test(reason)) {
    return undefined;
  }

  return reason;
}

/**
 * Parse a Vietnamese leave/remote message deterministically given `today` (YYYY-MM-DD, VN time).
 */
export function parseMessage(text: string, today: string): ParseResult {
  const norm = normalizeWithMap(text);
  const typeScan = scanType(norm);

  if (typeScan.kind === "none") {
    return { ok: false, reason: "no_type" };
  }
  if (typeScan.kind === "ambiguous" || !typeScan.type) {
    return { ok: false, reason: "ambiguous" };
  }

  const rawAtoms = findRawDateAtoms(norm, today);
  const attached = attachPartsAndPrefixes(norm, rawAtoms);
  if (attached.error) {
    return { ok: false, reason: attached.error };
  }

  const atoms = attached.atoms;

  if (hasAmbiguousPhrases(norm, atoms)) {
    return { ok: false, reason: "ambiguous" };
  }

  if (atoms.length === 0) {
    return { ok: false, reason: "no_date" };
  }

  let startDate: string;
  let endDate: string;
  let rawStartPart: DayPart;
  let rawEndPart: DayPart;
  const removedSpans: Span[] = [...typeScan.spans];

  if (atoms.length === 1) {
    const atom = atoms[0];
    // Open-ended "từ <date>" without an end date (e.g. "xin nghỉ từ 15/12") is ambiguous.
    if (atom.precededByTu) {
      return { ok: false, reason: "ambiguous" };
    }
    startDate = atom.date;
    endDate = atom.date;
    rawStartPart = atom.part;
    rawEndPart = atom.part;
    removedSpans.push({ start: atom.start, end: atom.end });
  } else if (atoms.length === 2) {
    const first = atoms[0];
    const second = atoms[1];
    const gap = norm.normalized.slice(first.end, second.start);

    if (RANGE_CONNECTOR_RE.test(gap)) {
      let firstDate = first.date;
      let secondDate = second.date;

      // Inherit trailing week modifier within the same week (e.g. "t2 - t4 tuần sau", not "t6 - t2 tuần sau").
      if (
        first.weekday &&
        !first.weekModifier &&
        second.weekday &&
        second.weekModifier &&
        first.weekday < second.weekday
      ) {
        firstDate = resolveWeekday(first.weekday, today, second.weekModifier);
      } else if (
        first.weekday &&
        first.weekModifier === "next" &&
        second.weekday &&
        !second.weekModifier &&
        first.weekday < second.weekday &&
        secondDate < firstDate
      ) {
        secondDate = resolveWeekday(second.weekday, today, first.weekModifier);
      }

      startDate = firstDate;
      endDate = secondDate;
      rawStartPart = first.part;
      rawEndPart = second.part;
      removedSpans.push({ start: first.start, end: second.end });
    } else if (
      first.date === second.date &&
      first.part === second.part &&
      /^[\s,()]*$/.test(gap)
    ) {
      // Same date written twice (e.g. "thứ 5 (3/12)")
      startDate = first.date;
      endDate = first.date;
      rawStartPart = first.part;
      rawEndPart = first.part;
      removedSpans.push({ start: first.start, end: second.end });
    } else {
      return { ok: false, reason: "ambiguous" };
    }
  } else {
    return { ok: false, reason: "ambiguous" };
  }

  const normalizedParts = normalizeMultiDayParts(startDate, endDate, rawStartPart, rawEndPart);
  if (!normalizedParts.ok) {
    return normalizedParts;
  }

  const reason = extractReason(norm, removedSpans);
  const data: ParsedRequest = {
    type: typeScan.type,
    start: startDate,
    startPart: normalizedParts.startPart,
    end: endDate,
    endPart: normalizedParts.endPart,
    ...(reason !== undefined ? { reason } : {}),
  };

  return { ok: true, data };
}
