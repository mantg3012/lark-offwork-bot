import {
  createTimeRequestFromMinutes,
  createTimeRequestFromTime,
  type TimeKind,
  type TimeRequest,
} from "../domain/timeRequest";
import { type NormalizedText, normalizeWithMap } from "./dates";
import {
  extractReason,
  findRawDateAtoms,
  getOriginalSlice,
  mergeWeekdayAndAbsoluteAtoms,
  type RawAtom,
  type Span,
} from "./rules";

export type TimeParseResult =
  | { ok: true; data: TimeRequest }
  | {
      ok: false;
      reason: "not_time" | "time_unspecified" | "ambiguous";
      partial?: { kind: TimeKind; date: string; reason?: string };
    };

interface KindMatch {
  kind: TimeKind;
  span: Span;
}

interface KindScanResult {
  status: "none" | "single" | "ambiguous";
  kind?: TimeKind;
  spans: Span[];
}

type TimeCandidate =
  | { kind: "duration"; minutes: number; span: Span }
  | { kind: "clock"; hour: number; minute: number; span: Span };

const LATE_PATTERNS = [
  /\b(?:xin\s+)?(?:di|den|vao)\s+(?:tre|muon)\b/g,
  /\b(?:xin\s+)?(?:tre|muon)\b/g,
];

const EARLY_PATTERNS = [
  /\b(?:xin\s+)?(?:ve\s+(?:som|truoc)|tan\s+som)\b/g,
];

const VALID_TRE_ORIG = new Set(["trễ", "tre"]);
const VALID_MUON_ORIG = new Set(["muộn", "muon"]);
const VALID_VE_ORIG = new Set(["về", "ve"]);
const VALID_SOM_ORIG = new Set(["sớm", "som"]);
const VALID_TRUOC_ORIG = new Set(["trước", "truoc"]);
const VALID_TAN_ORIG = new Set(["tan"]);

// Standalone unaccented "muon" before these verbs usually means "muốn" (want), not "muộn" (late).
const MUON_WANT_FOLLOWERS_RE =
  /^\s+(?:nghi|off|remote|wfh|xin|lam|ve|di|hoi|xem|huy|doi|chuyen|dang|bao|nhan|them|sua|bo)\b/;

// Standalone unaccented "tre" after these words means "trẻ" (young/children) or "tre" (bamboo).
const TRE_NON_LATE_PREDECESSORS_RE = /\b(?:con|nha|em|ban|tuoi|nguoi|cay|lang)\s+$/;

const AMBIGUOUS_DATE_PHRASES_RE =
  /\b(?:dau\s+tuan|cuoi\s+tuan|giua\s+tuan|het\s+tuan|het\s+thang|may\s+hom|may\s+ngay|vai\s+hom|vai\s+ngay|it\s+hom|it\s+ngay|mai\s+mot|hom\s+sau|bua\s+sau)\b/;

const STANDALONE_MONTH_OR_ORDINAL_RE =
  /\b(?:tuan\s+(?:nay|sau|toi)|thang\s+(?:\d{1,2}|nay|sau|toi)|dau\s+tien|cuoi\s+cung|dau\s+thang|cuoi\s+thang|giua\s+thang)\b/g;

const DATE_PREFIX_RE =
  /(?:(?:(?:vao\s+)?(?:buoi\s+)?(?:sang|chieu|trua)\s+(?:(?:ngay|hom)\s+)?)|(?:(?:vao|ngay|hom)\s+)+)$/;

const DATE_SUFFIX_RE = /^\s+(?:buoi\s+)?(?:sang|chieu|trua)\b/;

function overlapsAny(start: number, end: number, spans: readonly Span[]): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function getOrigWord(norm: NormalizedText, start: number, length: number): string {
  return getOriginalSlice(norm, start, start + length).normalize("NFC").toLowerCase();
}

function isValidLateMatch(norm: NormalizedText, matchStart: number, matchText: string): boolean {
  const hasPrefixVerb = /\b(?:di|den|vao)\s+(?:tre|muon)$/.test(matchText);

  if (matchText.endsWith("tre")) {
    const wordStart = matchStart + matchText.length - 3;
    const orig = getOrigWord(norm, wordStart, 3);
    if (!VALID_TRE_ORIG.has(orig)) return false;
    if (!hasPrefixVerb && orig === "tre") {
      const before = norm.normalized.slice(0, wordStart);
      if (TRE_NON_LATE_PREDECESSORS_RE.test(before)) return false;
    }
    return true;
  }

  if (matchText.endsWith("muon")) {
    const wordStart = matchStart + matchText.length - 4;
    const orig = getOrigWord(norm, wordStart, 4);
    if (!VALID_MUON_ORIG.has(orig)) return false;
    if (!hasPrefixVerb && orig === "muon") {
      const after = norm.normalized.slice(wordStart + 4);
      if (MUON_WANT_FOLLOWERS_RE.test(after)) return false;
    }
    return true;
  }

  return false;
}

function isValidEarlyMatch(norm: NormalizedText, matchStart: number, matchText: string): boolean {
  const veSom = /ve\s+som$/.exec(matchText);
  if (veSom) {
    const veStart = matchStart + veSom.index;
    const somStart = matchStart + matchText.length - 3;
    return VALID_VE_ORIG.has(getOrigWord(norm, veStart, 2)) &&
      VALID_SOM_ORIG.has(getOrigWord(norm, somStart, 3));
  }

  const veTruoc = /ve\s+truoc$/.exec(matchText);
  if (veTruoc) {
    const veStart = matchStart + veTruoc.index;
    const truocStart = matchStart + matchText.length - 5;
    return VALID_VE_ORIG.has(getOrigWord(norm, veStart, 2)) &&
      VALID_TRUOC_ORIG.has(getOrigWord(norm, truocStart, 5));
  }

  const tanSom = /tan\s+som$/.exec(matchText);
  if (tanSom) {
    const tanStart = matchStart + tanSom.index;
    const somStart = matchStart + matchText.length - 3;
    return VALID_TAN_ORIG.has(getOrigWord(norm, tanStart, 3)) &&
      VALID_SOM_ORIG.has(getOrigWord(norm, somStart, 3));
  }

  return false;
}

function scanTimeKind(norm: NormalizedText): KindScanResult {
  const lateMatches: KindMatch[] = [];
  const earlyMatches: KindMatch[] = [];

  for (const re of LATE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm.normalized)) !== null) {
      if (!isValidLateMatch(norm, m.index, m[0])) continue;
      lateMatches.push({
        kind: "late",
        span: { start: m.index, end: m.index + m[0].length },
      });
    }
  }

  for (const re of EARLY_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm.normalized)) !== null) {
      if (!isValidEarlyMatch(norm, m.index, m[0])) continue;
      earlyMatches.push({
        kind: "early",
        span: { start: m.index, end: m.index + m[0].length },
      });
    }
  }

  if (lateMatches.length > 0 && earlyMatches.length > 0) {
    return { status: "ambiguous", spans: [] };
  }

  const matches = lateMatches.length > 0 ? lateMatches : earlyMatches;
  if (matches.length === 0) {
    return { status: "none", spans: [] };
  }

  matches.sort(
    (a, b) =>
      b.span.end - b.span.start - (a.span.end - a.span.start) || a.span.start - b.span.start,
  );
  return {
    status: "single",
    kind: matches[0].kind,
    spans: [matches[0].span],
  };
}

function hasAmbiguousDatePhrases(norm: NormalizedText, atoms: readonly RawAtom[]): boolean {
  const text = norm.normalized;
  if (AMBIGUOUS_DATE_PHRASES_RE.test(text)) {
    return true;
  }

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

function resolveClockHour(hour: number, period: string | undefined, kind: TimeKind): number {
  if ((period === "chieu" || period === "pm") && hour >= 1 && hour < 12) {
    return hour + 12;
  }
  if (!period && kind === "early" && hour >= 1 && hour < 8) {
    return hour + 12;
  }
  return hour;
}

function scanTimeExpressions(
  norm: NormalizedText,
  kind: TimeKind,
  blockedSpans: readonly Span[],
): { candidates: TimeCandidate[]; invalid: boolean } {
  const text = norm.normalized;
  const occupied: Span[] = [...blockedSpans];
  const candidates: TimeCandidate[] = [];
  let invalid = false;

  const claim = (cand: TimeCandidate): boolean => {
    if (overlapsAny(cand.span.start, cand.span.end, occupied)) return false;
    occupied.push(cand.span);
    candidates.push(cand);
    return true;
  };

  let m: RegExpExecArray | null;

  // 1. Compound duration: "1h30p", "1 gio 30 phut", "1 tieng 30 phut", "1 tieng 30"
  const compoundDurRe =
    /\b(?:(?:khoang|tam)\s+)?(\d{1,2})\s*(?:(tieng)|(gio|h))\s*(\d{1,2})(?:\s*(phut|ph|p|mins|min|m)|')?(?![a-z0-9])/g;
  while ((m = compoundDurRe.exec(text)) !== null) {
    const hasTieng = Boolean(m[2]);
    const hasMinuteUnit = Boolean(m[5]) || m[0].endsWith("'");
    if (!hasTieng && !hasMinuteUnit) continue;
    const hours = Number(m[1]);
    const mins = Number(m[4]);
    claim({
      kind: "duration",
      minutes: hours * 60 + mins,
      span: { start: m.index, end: m.index + m[0].length },
    });
  }

  // 2. Clock time with "gio ruoi" (e.g. "luc 9 gio ruoi", "9 gio ruoi", "4 gio ruoi chieu")
  //    vs duration ("1 tieng ruoi", "1 gio ruoi").
  const ruoiRe =
    /\b(?:(luc|vao|khoang|tam)\s+)?(\d{1,2})\s*(tieng|gio)\s+ruoi(?:\s+(sang|chieu|trua|am|pm))?\b/g;
  while ((m = ruoiRe.exec(text)) !== null) {
    const prep = m[1];
    const hour = Number(m[2]);
    const unit = m[3];
    const period = m[4];
    const span = { start: m.index, end: m.index + m[0].length };
    if (overlapsAny(span.start, span.end, occupied)) continue;

    const isClock =
      unit === "gio" &&
      (prep === "luc" ||
        prep === "vao" ||
        Boolean(period) ||
        hour >= 8 ||
        (kind === "early" && hour >= 3 && hour <= 7));

    if (isClock) {
      claim({
        kind: "clock",
        hour: resolveClockHour(hour, period, kind),
        minute: 30,
        span,
      });
    } else {
      claim({
        kind: "duration",
        minutes: hour * 60 + 30,
        span,
      });
    }
  }

  // 3. "nua tieng" / "nua gio" (= 30 min)
  const halfHourRe = /\b(?:(?:khoang|tam)\s+)?nua\s+(?:tieng|gio)\b/g;
  while ((m = halfHourRe.exec(text)) !== null) {
    claim({
      kind: "duration",
      minutes: 30,
      span: { start: m.index, end: m.index + m[0].length },
    });
  }

  // 4. Decimal hour duration: "1.5h", "1,5 tieng", "0.5 gio"
  const decHourRe = /\b(?:(?:khoang|tam)\s+)?(\d+[.,]\d+)\s*(?:tieng|gio|h)\b/g;
  while ((m = decHourRe.exec(text)) !== null) {
    const val = Number(m[1].replace(",", "."));
    if (!Number.isFinite(val)) continue;
    claim({
      kind: "duration",
      minutes: Math.round(val * 60),
      span: { start: m.index, end: m.index + m[0].length },
    });
  }

  // 5. Integer "tieng" duration: "1 tieng", "2 tieng"
  const tiengRe = /\b(?:(?:khoang|tam)\s+)?(\d{1,2})\s*tieng\b/g;
  while ((m = tiengRe.exec(text)) !== null) {
    claim({
      kind: "duration",
      minutes: Number(m[1]) * 60,
      span: { start: m.index, end: m.index + m[0].length },
    });
  }

  // 6. Explicit minute duration: "20ph", "20 phut", "20p", "20'", "20m", "20 min"
  const minDurRe =
    /\b(?:(?:khoang|tam)\s+)?(\d{1,3})(?:\s*(?:phut|ph|p|mins|min|m)|')(?![a-z0-9])/g;
  while ((m = minDurRe.exec(text)) !== null) {
    claim({
      kind: "duration",
      minutes: Number(m[1]),
      span: { start: m.index, end: m.index + m[0].length },
    });
  }

  // 7. Colon clock time: "luc 9:15", "9:15", "16:30", "4:15 chieu"
  const colonClockRe =
    /\b(?:(luc|vao|khoang|tam)\s+)?(\d{1,2}):(\d{2})(?:\s*(sang|chieu|trua|am|pm))?\b/g;
  while ((m = colonClockRe.exec(text)) !== null) {
    const rawHour = Number(m[2]);
    const minute = Number(m[3]);
    const period = m[4];
    const span = { start: m.index, end: m.index + m[0].length };
    if (overlapsAny(span.start, span.end, occupied)) continue;
    if (rawHour > 23 || minute > 59) {
      invalid = true;
      continue;
    }
    claim({
      kind: "clock",
      hour: resolveClockHour(rawHour, period, kind),
      minute,
      span,
    });
  }

  // 8. "h" / "gio" clock or bare integer hour duration:
  //    "luc 9h15", "9h15", "9h", "16h30", "16 gio", "4h chieu", "4h", "1h", "1 gio"
  const hClockOrDurRe =
    /\b(?:(luc|vao|khoang|tam)\s+)?(\d{1,2})\s*(?:h|gio)(?:(\d{2}))?(?:\s+(sang|chieu|trua|am|pm))?\b/g;
  while ((m = hClockOrDurRe.exec(text)) !== null) {
    const prep = m[1];
    const rawHour = Number(m[2]);
    const hasMinutes = m[3] !== undefined;
    const minute = hasMinutes ? Number(m[3]) : 0;
    const period = m[4];
    const span = { start: m.index, end: m.index + m[0].length };
    if (overlapsAny(span.start, span.end, occupied)) continue;

    if (rawHour > 23 || minute > 59) {
      invalid = true;
      continue;
    }

    const hasClockPrep = prep === "luc" || prep === "vao";
    const isClock =
      hasClockPrep ||
      Boolean(period) ||
      rawHour >= 8 ||
      (kind === "early" && rawHour >= 3 && rawHour <= 7);

    if (isClock) {
      claim({
        kind: "clock",
        hour: resolveClockHour(rawHour, period, kind),
        minute,
        span,
      });
    } else {
      // Bare 1h / 2h / 1h30 (without luc/vao/chieu) -> duration
      claim({
        kind: "duration",
        minutes: rawHour * 60 + minute,
        span,
      });
    }
  }

  candidates.sort((a, b) => a.span.start - b.span.start);
  return { candidates, invalid };
}

function expandDateSpan(norm: NormalizedText, atom: RawAtom, blocked: readonly Span[]): Span {
  const text = norm.normalized;
  let start = atom.start;
  let end = atom.end;

  // Find nearest blocked boundary before `start`
  let leftBound = 0;
  for (const s of blocked) {
    if (s.end <= start && s.end > leftBound) {
      leftBound = s.end;
    }
  }
  const beforeSlice = text.slice(leftBound, start);
  const prefixMatch = DATE_PREFIX_RE.exec(beforeSlice);
  if (prefixMatch) {
    start -= prefixMatch[0].length;
  }

  // Find nearest blocked boundary after `end`
  let rightBound = text.length;
  for (const s of blocked) {
    if (s.start >= end && s.start < rightBound) {
      rightBound = s.start;
    }
  }
  const afterSlice = text.slice(end, rightBound);
  const suffixMatch = DATE_SUFFIX_RE.exec(afterSlice);
  if (suffixMatch) {
    end += suffixMatch[0].length;
  }

  return { start, end };
}

/**
 * Parse a Vietnamese late-arrival / early-departure message deterministically given `today` (YYYY-MM-DD).
 * Does not affect or alter `parseMessage` for leave/remote requests.
 */
export function parseTimeMessage(text: string, today: string): TimeParseResult {
  const norm = normalizeWithMap(text);
  const kindScan = scanTimeKind(norm);

  if (kindScan.status === "none") {
    return { ok: false, reason: "not_time" };
  }
  if (kindScan.status === "ambiguous" || !kindScan.kind) {
    return { ok: false, reason: "ambiguous" };
  }

  const kind = kindScan.kind;

  const rawAtoms = findRawDateAtoms(norm, today);
  const merged = mergeWeekdayAndAbsoluteAtoms(norm, rawAtoms);
  if (merged.error) {
    return { ok: false, reason: "ambiguous" };
  }
  const atoms = merged.atoms;

  if (hasAmbiguousDatePhrases(norm, atoms)) {
    return { ok: false, reason: "ambiguous" };
  }

  let date: string;
  let rawDateSpans: Span[] = [];
  if (atoms.length === 0) {
    date = today;
  } else if (atoms.length === 1) {
    date = atoms[0].date;
    rawDateSpans = [{ start: atoms[0].start, end: atoms[0].end }];
  } else if (
    atoms.length === 2 &&
    atoms[0].date === atoms[1].date &&
    /^[\s,()]*$/.test(norm.normalized.slice(atoms[0].end, atoms[1].start))
  ) {
    date = atoms[0].date;
    rawDateSpans = [{ start: atoms[0].start, end: atoms[1].end }];
  } else {
    return { ok: false, reason: "ambiguous" };
  }

  const timeScan = scanTimeExpressions(norm, kind, [...kindScan.spans, ...rawDateSpans]);
  if (timeScan.invalid) {
    return { ok: false, reason: "ambiguous" };
  }

  const blockedForDateExpand = [
    ...kindScan.spans,
    ...timeScan.candidates.map((c) => c.span),
  ];
  const expandedDateSpans =
    atoms.length === 1
      ? [expandDateSpan(norm, atoms[0], blockedForDateExpand)]
      : rawDateSpans;

  if (timeScan.candidates.length === 0) {
    const reason = extractReason(norm, [...kindScan.spans, ...expandedDateSpans]);
    return {
      ok: false,
      reason: "time_unspecified",
      partial: {
        kind,
        date,
        ...(reason !== undefined ? { reason } : {}),
      },
    };
  }

  if (timeScan.candidates.length > 1) {
    return { ok: false, reason: "ambiguous" };
  }

  const candidate = timeScan.candidates[0];
  const removedSpans: Span[] = [
    ...kindScan.spans,
    ...expandedDateSpans,
    candidate.span,
  ];
  const reason = extractReason(norm, removedSpans);

  const built =
    candidate.kind === "duration"
      ? createTimeRequestFromMinutes(kind, date, candidate.minutes, reason)
      : createTimeRequestFromTime(
          kind,
          date,
          `${String(candidate.hour).padStart(2, "0")}:${String(candidate.minute).padStart(2, "0")}`,
          reason,
        );

  if (!built) {
    return { ok: false, reason: "ambiguous" };
  }

  return { ok: true, data: built };
}
