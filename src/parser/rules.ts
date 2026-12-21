import type { DayPart, ParsedRequest, RequestType } from "../domain/types";
import {
  type MonthModifier,
  type NormalizedText,
  type VietnameseWeekday,
  type WeekModifier,
  getVietnameseWeekday,
  normalizeWithMap,
  resolveAbsoluteDate,
  resolveNthWeekdayOfMonth,
  resolveRelativeDate,
  resolveWeekday,
} from "./dates";

export type ParseResult =
  | { ok: true; data: ParsedRequest }
  | { ok: false; reason: "no_type" | "no_date" | "ambiguous" | "invalid_range" }
  | { ok: false; reason: "half_unspecified"; partial: { type: RequestType; date: string } };

export interface Span {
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
  /\b(?:muon\s+)?(?:xin\s+)?nghi\s+phep\b/g,
  /\b(?:muon\s+)?(?:xin\s+)?nghi\b/g,
  /\b(?:muon\s+)?(?:xin\s+)?off\b/g,
];

const REMOTE_PATTERNS = [
  /\b(?:muon\s+)?(?:xin\s+)?(?:remote|wfh|work\s+from\s+home)\b/g,
  /\b(?:muon\s+)?(?:xin\s+)?lam\s+(?:viec\s+)?(?:o\s+nha|tai\s+nha|online)\b/g,
  /\b(?:muon\s+)?(?:xin\s+)?o\s+nha\s+lam(?:\s+viec)?\b/g,
];

// Standalone "ở/tại nhà" counts as remote only when there is no leave keyword (e.g. "nghỉ ốm ở nhà" is leave).
const REMOTE_LOCATION_ONLY_PATTERNS = [
  /\b(?:muon\s+)?(?:xin\s+)?(?:o|tai)\s+nha\b/g,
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
  /\b(?:dau\s+tuan|cuoi\s+tuan|giua\s+tuan|het\s+tuan|het\s+thang|may\s+hom|may\s+ngay|vai\s+hom|vai\s+ngay|it\s+hom|it\s+ngay|mai\s+mot|hom\s+sau|bua\s+sau)\b/;

const STANDALONE_MONTH_OR_ORDINAL_RE =
  /\b(?:tuan\s+(?:nay|sau|toi)|thang\s+(?:\d{1,2}|nay|sau|toi)|dau\s+tien|cuoi\s+cung|dau\s+thang|cuoi\s+thang|giua\s+thang)\b/g;

const RANGE_CONNECTOR_RE =
  /^\s*(?:(?:cho\s+)?(?:den|toi)(?:\s+het(?:\s+ngay)?)?|-|–|—|->|→)\s*$/;

const PART_PREFIX_RE =
  /(?:(?:(?:tu\s+)?(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu|(?:vao\s+)?(?:nua\s+(?:ngay|buoi)\s+)?(?:buoi\s+)?(sang|chieu)(?:\s+nua\s+(?:ngay|buoi))?|(ca\s+ngay|nguyen\s+ngay|full\s+ngay))\s+(?:(?:vao|ngay|hom)\s+)*|(?:(?:vao|ngay|hom)\s+)+)$/;

const PART_SUFFIX_RE =
  /^(?:\s+(?:tu\s+)?(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu|\s+(?:vao\s+)?(?:nua\s+(?:ngay|buoi)\s+)?(?:buoi\s+)?(sang|chieu)(?:\s+nua\s+(?:ngay|buoi))?|\s+(ca\s+ngay|nguyen\s+ngay|full\s+ngay)|\s+nua\s+(?:ngay|buoi))\b/;

const FULL_DAY_RANGE_PART_RE =
  /(?:buoi\s+)?sang\s+(?:den|toi|-|–|—|->|→)\s+(?:buoi\s+)?chieu/;

const HALF_DAY_WORD_RE = /\bnua\s+(?:ngay|buoi)\b/;

export function getOriginalSlice(norm: NormalizedText, start: number, end: number): string {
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

function trimInvalidMuonPrefix(norm: NormalizedText, matchStart: number, matchText: string): number {
  const muonPrefix = /^muon\s+/.exec(matchText);
  if (!muonPrefix) return matchStart;
  const origMuon = getOriginalSlice(norm, matchStart, matchStart + 4)
    .normalize("NFC")
    .toLowerCase();
  if (origMuon === "muốn" || origMuon === "muon") {
    return matchStart;
  }
  return matchStart + muonPrefix[0].length;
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
      const start = trimInvalidMuonPrefix(norm, m.index, m[0]);
      leaveMatches.push({
        type: "leave",
        span: { start, end: m.index + m[0].length },
      });
    }
  }

  for (const re of REMOTE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm.normalized)) !== null) {
      const start = trimInvalidMuonPrefix(norm, m.index, m[0]);
      remoteMatches.push({
        type: "remote",
        span: { start, end: m.index + m[0].length },
      });
    }
  }

  if (leaveMatches.length === 0) {
    for (const re of REMOTE_LOCATION_ONLY_PATTERNS) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(norm.normalized)) !== null) {
        const start = trimInvalidMuonPrefix(norm, m.index, m[0]);
        remoteMatches.push({
          type: "remote",
          span: { start, end: m.index + m[0].length },
        });
      }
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

const ORDINAL_MAP: Record<string, number | "last"> = {
  "dau tien": 1,
  "thu nhat": 1,
  "thu hai": 2,
  "thu ba": 3,
  "thu tu": 4,
  "thu nam": 5,
  "cuoi cung": "last",
  cuoi: "last",
};

function parseMonthSpec(raw: string): number | MonthModifier {
  if (raw === "nay") return "this";
  if (raw === "sau" || raw === "toi") return "next";
  return Number(raw);
}

const WORD_WEEKDAY_MAP: Record<string, VietnameseWeekday> = {
  hai: 2,
  ba: 3,
  tu: 4,
  nam: 5,
  sau: 6,
  bay: 7,
};

// Original accented forms required when preceded by accented "thứ" (rejects "thứ từ", "thứ tự", "thứ sau", etc.).
const VALID_ACCENTED_WEEKDAY_WORDS: Record<string, string> = {
  tu: "tư",
  nam: "năm",
  sau: "sáu",
  bay: "bảy",
};

function isValidWordWeekday(
  norm: NormalizedText,
  matchStart: number,
  matchText: string,
  word: string,
): boolean {
  const origThu = getOriginalSlice(norm, matchStart, matchStart + 3)
    .normalize("NFC")
    .toLowerCase();
  if (origThu !== "thứ" && origThu !== "thu") {
    return false;
  }
  const expectedAccented = VALID_ACCENTED_WEEKDAY_WORDS[word];
  if (!expectedAccented) {
    return true;
  }
  const prefixLen = /^thu\s+/.exec(matchText)![0].length;
  const wordStart = matchStart + prefixLen;
  const origWord = getOriginalSlice(norm, wordStart, wordStart + word.length)
    .normalize("NFC")
    .toLowerCase();
  if (origWord === expectedAccented) {
    return true;
  }
  return origThu === "thu" && origWord === word;
}

const DAY_PREFIX_ACCENTS: Record<string, ReadonlySet<string>> = {
  ngay: new Set(["ngày", "ngay"]),
  mung: new Set(["mùng", "mung"]),
  mong: new Set(["mồng", "mong"]),
};
const VALID_THANG_WORDS = new Set(["tháng", "thang"]);
const VALID_NAM_WORDS = new Set(["năm", "nam"]);

function isValidOriginalWord(
  norm: NormalizedText,
  wordStart: number,
  wordLen: number,
  allowed: ReadonlySet<string>,
): boolean {
  const orig = getOriginalSlice(norm, wordStart, wordStart + wordLen)
    .normalize("NFC")
    .toLowerCase();
  return allowed.has(orig);
}

const SHARED_MONTH_START_RE =
  /\b(?:(ngay|mung|mong)\s+)?(\d{1,2})\s*(?:(?:buoi\s+)?(?:sang|chieu)\s+)?(?:(?:cho\s+)?(?:den|toi)(?:\s+het(?:\s+ngay)?)?|-|–|—|->|→)\s*(?:(?:(?:nua\s+(?:ngay|buoi)\s+)?(?:buoi\s+)?(?:sang|chieu)(?:\s+nua\s+(?:ngay|buoi))?|(?:ca|nguyen|full)\s+ngay)\s+)?(?:(?:vao|ngay|hom)\s+)*$/;

export type RawAtomKind = "absolute" | "weekday" | "nth_weekday" | "relative";

export interface RawAtom {
  start: number;
  end: number;
  date: string;
  kind: RawAtomKind;
  weekday?: VietnameseWeekday;
  weekModifier?: WeekModifier;
}

export function findRawDateAtoms(norm: NormalizedText, today: string): RawAtom[] {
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
      claim({ start: m.index, end: m.index + m[0].length, date: resolved, kind: "absolute" });
    }
  }

  // 2. DD/MM[/YYYY] or DD-MM[-YYYY] (same separator for year, avoiding DD/MM-DD/MM collision)
  const absRe = /\b(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}|\d{2}(?![/-]\d)))?\b/g;
  while ((m = absRe.exec(text)) !== null) {
    if (overlapsAny(m.index, m.index + m[0].length, occupied)) continue;
    const year = m[4] ? Number(m[4]) : undefined;
    const resolved = resolveAbsoluteDate(Number(m[1]), Number(m[3]), year, today);
    if (resolved) {
      claim({ start: m.index, end: m.index + m[0].length, date: resolved, kind: "absolute" });
    }
  }

  // 3. Weekdays: thứ 2..7, thứ hai..bảy, t2..t7, chủ nhật, cn + optional tuần này/sau/tới or Nth-weekday-of-month suffix
  const weekdayRe =
    /\b(?:thu\s*([2-7])|thu\s+(hai|ba|tu|nam|sau|bay)|t([2-7])|(chu\s+nhat|cn))(?:\s+(?:(tuan\s+(?:nay|sau|toi))|(dau\s+tien|thu\s+nhat|thu\s+hai|thu\s+ba|thu\s+tu|thu\s+nam|cuoi\s+cung|cuoi)\s+(?:(?:cua|trong)\s+)?thang\s+(\d{1,2}|nay|sau|toi)))?\b/g;
  while ((m = weekdayRe.exec(text)) !== null) {
    if (overlapsAny(m.index, m.index + m[0].length, occupied)) continue;
    if (m[2] && !isValidWordWeekday(norm, m.index, m[0], m[2])) {
      continue;
    }
    const numStr = m[1] ?? m[3];
    const weekday: VietnameseWeekday = numStr
      ? (Number(numStr) as VietnameseWeekday)
      : m[2]
        ? WORD_WEEKDAY_MAP[m[2]]
        : 8;
    if (m[6] && m[7]) {
      const nth = ORDINAL_MAP[m[6]];
      const resolved = resolveNthWeekdayOfMonth(weekday, nth, parseMonthSpec(m[7]), today);
      if (resolved) {
        claim({
          start: m.index,
          end: m.index + m[0].length,
          date: resolved,
          kind: "nth_weekday",
        });
      }
      continue;
    }
    const modifier = parseWeekModifier(m[5]);
    const resolved = resolveWeekday(weekday, today, modifier);
    claim({
      start: m.index,
      end: m.index + m[0].length,
      date: resolved,
      kind: "weekday",
      weekday,
      weekModifier: modifier,
    });
  }

  // 4. Word absolute date: (ngay|mung|mong)? D thang M( nam YYYY)?
  //    Plus shared-month range start day: "(ngay|mung|mong)? D1 <connector> (ngay|mung|mong)? D2 thang M( nam YYYY)?"
  const wordDateRe =
    /\b(?:(ngay|mung|mong)\s+)?(\d{1,2})\s+(thang)\s+(\d{1,2})(?:\s+(nam)\s+(\d{4}))?\b/g;
  const wordDateEntries: Array<{ atom: RawAtom; month: number; year?: number }> = [];
  while ((m = wordDateRe.exec(text)) !== null) {
    const prefix = m[1];
    const dayStr = m[2];
    const monthStr = m[4];
    const hasNam = Boolean(m[5]);
    const yearStr = m[6];

    const prefixLen = prefix ? prefix.length : 0;
    const dayOffset = prefix ? m[0].indexOf(dayStr, prefixLen) : 0;
    const thangOffset = m[0].indexOf("thang", dayOffset + dayStr.length);
    if (!isValidOriginalWord(norm, m.index + thangOffset, 5, VALID_THANG_WORDS)) {
      continue;
    }

    let start = m.index;
    if (prefix && !isValidOriginalWord(norm, m.index, prefixLen, DAY_PREFIX_ACCENTS[prefix])) {
      start = m.index + dayOffset;
    }

    let end = m.index + m[0].length;
    let year = yearStr ? Number(yearStr) : undefined;
    if (hasNam) {
      const monthOffset = m[0].indexOf(monthStr, thangOffset + 5);
      const namOffset = m[0].indexOf("nam", monthOffset + monthStr.length);
      if (!isValidOriginalWord(norm, m.index + namOffset, 3, VALID_NAM_WORDS)) {
        year = undefined;
        end = m.index + monthOffset + monthStr.length;
      }
    }

    if (overlapsAny(start, end, occupied)) continue;
    const month = Number(monthStr);
    const resolved = resolveAbsoluteDate(Number(dayStr), month, year, today);
    if (resolved) {
      const atom: RawAtom = { start, end, date: resolved, kind: "absolute" };
      if (claim(atom)) {
        wordDateEntries.push({ atom, month, year });
      }
    }
  }

  for (const entry of wordDateEntries) {
    const endAtom = entry.atom;
    let leftBound = 0;
    for (const s of occupied) {
      if (s.end <= endAtom.start && s.end > leftBound) {
        leftBound = s.end;
      }
    }
    const before = text.slice(leftBound, endAtom.start);
    const startMatch = SHARED_MONTH_START_RE.exec(before);
    if (!startMatch) continue;

    const prefix = startMatch[1];
    const dayStr = startMatch[2];
    const prefixLen = prefix ? prefix.length : 0;
    const dayOffset = prefix ? startMatch[0].indexOf(dayStr, prefixLen) : 0;

    let start = leftBound + startMatch.index;
    if (prefix && !isValidOriginalWord(norm, start, prefixLen, DAY_PREFIX_ACCENTS[prefix])) {
      start = leftBound + startMatch.index + dayOffset;
    }
    const end = leftBound + startMatch.index + dayOffset + dayStr.length;

    const resolved = resolveAbsoluteDate(Number(dayStr), entry.month, entry.year, today);
    if (!resolved) {
      // Invalid start day paired with this month (e.g. "30 đến 2 tháng 2"): drop endAtom so "thang M" triggers ambiguous.
      const atomIdx = atoms.indexOf(endAtom);
      if (atomIdx !== -1) atoms.splice(atomIdx, 1);
      const occIdx = occupied.findIndex((s) => s.start === endAtom.start && s.end === endAtom.end);
      if (occIdx !== -1) occupied.splice(occIdx, 1);
      continue;
    }
    claim({ start, end, date: resolved, kind: "absolute" });
  }

  // 5. Relative dates: hôm nay, bữa nay, ngày mai, mai, ngày mốt, ngày kia, mốt, nay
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
      kind: "relative",
    });
  }

  atoms.sort((a, b) => a.start - b.start);
  return atoms;
}

const WEEKDAY_DATE_GAP_RE = /^(?:[\s,()]|\bngay\b)*$/;

function isBareWeekdayAtom(atom: RawAtom): boolean {
  return atom.kind === "weekday" && atom.weekday !== undefined && atom.weekModifier === undefined;
}

/**
 * Merge a bare weekday atom with an immediately adjacent absolute date atom
 * (e.g. "thứ tư 2/12", "2/12 (thứ 4)", "thứ tư, ngày 2/12").
 * Returns "ambiguous" if the weekday does not match the calendar date's actual weekday.
 */
export function mergeWeekdayAndAbsoluteAtoms(
  norm: NormalizedText,
  rawAtoms: RawAtom[],
): { atoms: RawAtom[]; error?: "ambiguous" } {
  const text = norm.normalized;
  const merged: RawAtom[] = [];
  let i = 0;

  while (i < rawAtoms.length) {
    const curr = rawAtoms[i];
    const next = i + 1 < rawAtoms.length ? rawAtoms[i + 1] : undefined;

    if (next) {
      const weekdayAtom = isBareWeekdayAtom(curr) && next.kind === "absolute"
        ? curr
        : curr.kind === "absolute" && isBareWeekdayAtom(next)
          ? next
          : undefined;
      const absAtom = weekdayAtom === curr ? next : curr;

      if (weekdayAtom) {
        const gap = text.slice(curr.end, next.start);
        if (WEEKDAY_DATE_GAP_RE.test(gap)) {
          if (getVietnameseWeekday(absAtom.date) !== weekdayAtom.weekday) {
            return { atoms: [], error: "ambiguous" };
          }
          let start = curr.start;
          let end = next.end;
          if (gap.includes("(")) {
            const closeMatch = /^\s*\)/.exec(text.slice(next.end));
            if (closeMatch) {
              end += closeMatch[0].length;
            }
          }
          if (gap.includes(")")) {
            const prevEnd = merged.length > 0 ? merged[merged.length - 1].end : 0;
            const openMatch = /\(\s*$/.exec(text.slice(prevEnd, curr.start));
            if (openMatch) {
              start -= openMatch[0].length;
            }
          }
          merged.push({
            start,
            end,
            date: absAtom.date,
            kind: "absolute",
          });
          i += 2;
          continue;
        }
      }
    }

    merged.push(curr);
    i += 1;
  }

  return { atoms: merged };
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
        // Standalone "nửa ngày" / "nửa buổi" after date without sáng/chiều
        end += suffixText.length;
      }
    }

    if (hasHalfDayWord && hasExplicitPart && part === "full") {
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

const UNATTACHED_HALF_PART_RE =
  /\b(?:nua\s+(?:ngay|buoi)\s+(?:buoi\s+)?(sang|chieu)|(?:buoi\s+)?(sang|chieu)\s+nua\s+(?:ngay|buoi)|(?:vao\s+)?buoi\s+(sang|chieu))\b/g;

function findHalfDaySpans(norm: NormalizedText): Span[] {
  const spans: Span[] = [];
  const halfRe = /\bnua\s+(?:ngay|buoi)\b/g;
  let m: RegExpExecArray | null;
  while ((m = halfRe.exec(norm.normalized)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

function resolveSingleDateHalfDay(
  norm: NormalizedText,
  type: RequestType,
  date: string,
  hasExplicitPart: boolean,
  currentPart: DayPart,
  atomSpans: Span[],
  halfDaySpans: Span[],
):
  | { ok: true; part: DayPart; extraRemovedSpans: Span[] }
  | { ok: false; reason: "ambiguous" }
  | { ok: false; reason: "half_unspecified"; partial: { type: RequestType; date: string } } {
  const outsideAtoms = (s: Span) => atomSpans.every((a) => s.end <= a.start || s.start >= a.end);

  if (hasExplicitPart) {
    if (currentPart === "full") {
      return { ok: false, reason: "ambiguous" };
    }
    return {
      ok: true,
      part: currentPart,
      extraRemovedSpans: halfDaySpans.filter(outsideAtoms),
    };
  }

  const foundParts = new Set<DayPart>();
  const matchedSpans: Span[] = [];
  UNATTACHED_HALF_PART_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = UNATTACHED_HALF_PART_RE.exec(norm.normalized)) !== null) {
    const span = { start: m.index, end: m.index + m[0].length };
    if (!outsideAtoms(span)) continue;
    const rawPart = m[1] ?? m[2] ?? m[3];
    foundParts.add(rawPart === "sang" ? "morning" : "afternoon");
    matchedSpans.push(span);
  }

  if (foundParts.size > 1) {
    return { ok: false, reason: "ambiguous" };
  }
  if (foundParts.size === 1) {
    const [resolvedPart] = foundParts;
    return {
      ok: true,
      part: resolvedPart,
      extraRemovedSpans: [...matchedSpans, ...halfDaySpans.filter(outsideAtoms)],
    };
  }

  return {
    ok: false,
    reason: "half_unspecified",
    partial: { type, date },
  };
}

function hasAmbiguousPhrases(norm: NormalizedText, atoms: DateAtom[]): boolean {
  const text = norm.normalized;
  if (AMBIGUOUS_PHRASES_RE.test(text)) {
    return true;
  }

  // Standalone week/month/ordinal phrases not attached to a claimed date atom.
  STANDALONE_MONTH_OR_ORDINAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = STANDALONE_MONTH_OR_ORDINAL_RE.exec(text)) !== null) {
    const matchEnd = m.index + m[0].length;
    const insideAtom = atoms.some((a) => m!.index >= a.start && matchEnd <= a.end);
    if (!insideAtom) {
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

export function extractReason(norm: NormalizedText, removedNormSpans: Span[]): string | undefined {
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
  const merged = mergeWeekdayAndAbsoluteAtoms(norm, rawAtoms);
  if (merged.error) {
    return { ok: false, reason: merged.error };
  }

  const attached = attachPartsAndPrefixes(norm, merged.atoms);
  if (attached.error) {
    return { ok: false, reason: attached.error };
  }

  const atoms = attached.atoms;

  if (hasAmbiguousPhrases(norm, atoms)) {
    return { ok: false, reason: "ambiguous" };
  }

  const halfDaySpans = findHalfDaySpans(norm);
  const hasHalfDay = halfDaySpans.length > 0;

  if (atoms.length === 0) {
    return { ok: false, reason: hasHalfDay ? "ambiguous" : "no_date" };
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
    let part = atom.part;
    if (hasHalfDay) {
      const halfResolved = resolveSingleDateHalfDay(
        norm,
        typeScan.type,
        atom.date,
        atom.hasExplicitPart,
        atom.part,
        [{ start: atom.start, end: atom.end }],
        halfDaySpans,
      );
      if (!halfResolved.ok) {
        return halfResolved;
      }
      part = halfResolved.part;
      removedSpans.push(...halfResolved.extraRemovedSpans);
    }
    startDate = atom.date;
    endDate = atom.date;
    rawStartPart = part;
    rawEndPart = part;
    removedSpans.push({ start: atom.start, end: atom.end });
  } else if (atoms.length === 2) {
    const first = atoms[0];
    const second = atoms[1];
    const gap = norm.normalized.slice(first.end, second.start);

    if (RANGE_CONNECTOR_RE.test(gap)) {
      if (hasHalfDay) {
        const unattached = halfDaySpans.some(
          (s) => (s.start < first.start || s.end > first.end) && (s.start < second.start || s.end > second.end),
        );
        if (
          unattached ||
          (first.hasHalfDayWord && !first.hasExplicitPart) ||
          (second.hasHalfDayWord && !second.hasExplicitPart)
        ) {
          return { ok: false, reason: "ambiguous" };
        }
      }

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
      let part = first.part;
      if (hasHalfDay) {
        const halfResolved = resolveSingleDateHalfDay(
          norm,
          typeScan.type,
          first.date,
          first.hasExplicitPart,
          first.part,
          [
            { start: first.start, end: first.end },
            { start: second.start, end: second.end },
          ],
          halfDaySpans,
        );
        if (!halfResolved.ok) {
          return halfResolved;
        }
        part = halfResolved.part;
        removedSpans.push(...halfResolved.extraRemovedSpans);
      }
      startDate = first.date;
      endDate = first.date;
      rawStartPart = part;
      rawEndPart = part;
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
