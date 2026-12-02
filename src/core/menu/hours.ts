export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Day = (typeof DAYS)[number];

/**
 * Minutes since local midnight. An end past 1440 means the range runs past
 * midnight into the next day ("5pm-1am" is [1020, 1500]).
 */
export type Range = [number, number];
export type WeeklyHours = Record<Day, Range[]>;

const DAY_ALIASES: Record<string, Day> = {
  sun: 'sun', sunday: 'sun',
  mon: 'mon', monday: 'mon',
  tue: 'tue', tues: 'tue', tuesday: 'tue',
  wed: 'wed', weds: 'wed', wednesday: 'wed',
  thu: 'thu', thur: 'thu', thurs: 'thu', thursday: 'thu',
  fri: 'fri', friday: 'fri',
  sat: 'sat', saturday: 'sat',
};
const DAY_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)';

function emptyWeek(): WeeklyHours {
  return { sun: [], mon: [], tue: [], wed: [], thu: [], fri: [], sat: [] };
}

function dayRange(from: Day, to: Day): Day[] {
  const out: Day[] = [];
  let i = DAYS.indexOf(from);
  for (let n = 0; n < 7; n += 1) {
    out.push(DAYS[i]!);
    if (DAYS[i] === to) break;
    i = (i + 1) % 7;
  }
  return out;
}

interface TimeToken {
  h: number;
  m: number;
  mer: 'am' | 'pm' | null;
}

const RANGE_RE =
  /(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|—|to)\s*(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/gi;

function parseTime(raw: string): TimeToken {
  const s = raw.trim().toLowerCase().replace(/\./g, '');
  if (s === 'noon') return { h: 12, m: 0, mer: 'pm' };
  if (s === 'midnight') return { h: 12, m: 0, mer: 'am' };
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m) throw new Error(`bad time ${raw}`);
  return { h: Number(m[1]), m: Number(m[2] ?? 0), mer: (m[3] as 'am' | 'pm' | undefined) ?? null };
}

function to24(t: TimeToken, fallbackMer: 'am' | 'pm' | null): number {
  const mer = t.mer ?? fallbackMer;
  let h = t.h;
  if (mer === 'am' && h === 12) h = 0;
  else if (mer === 'pm' && h < 12) h += 12;
  return h * 60 + t.m;
}

/**
 * Resolves one "start-end" pair. Times without am/pm are read the way menus
 * write them: "11-10" is 11:00-22:00, "10-11" is 10:00-23:00, while anything
 * above 12 ("12:00-15:00") is already 24-hour.
 */
function resolveRange(a: TimeToken, b: TimeToken, isMidnightEnd: boolean): Range {
  let start: number;
  let end: number;
  const twentyFour = !a.mer && !b.mer && (a.h > 12 || b.h > 12 || a.h === 0);
  if (twentyFour) {
    start = a.h * 60 + a.m;
    end = b.h * 60 + b.m;
  } else if (!a.mer && !b.mer) {
    start = to24(a, a.h < 6 || a.h === 12 ? 'pm' : 'am');
    end = to24(b, b.h === 12 ? 'am' : 'pm');
    if (b.h === 12) end = 24 * 60;
  } else if (!a.mer) {
    // "5-11pm" starts in the evening, "11-3pm" starts in the morning.
    start = to24(a, b.mer === 'pm' && a.h <= b.h ? 'pm' : 'am');
    end = to24(b, b.mer);
  } else if (!b.mer) {
    start = to24(a, a.mer);
    end = to24(b, a.mer === 'am' && b.h <= a.h ? 'pm' : a.mer);
  } else {
    start = to24(a, a.mer);
    end = to24(b, b.mer);
  }
  if (isMidnightEnd) end = 24 * 60;
  if (end <= start) end += 24 * 60;
  return [start, end];
}

/**
 * Parses free-form opening hours into a weekly schedule. Returns null when
 * nothing recognisable is present, which callers must treat as unknown, not
 * closed.
 */
export function parseHours(raw: string | null | undefined): WeeklyHours | null {
  if (!raw) return null;
  const text = raw.replace(/^\s*hours?\s*:\s*/i, '').trim();
  if (!text) return null;

  const week = emptyWeek();
  const closed = new Set<Day>();
  let currentDays: Day[] = [...DAYS];
  let any = false;

  for (const segment of text.split(/[,;]/)) {
    const seg = segment.trim().toLowerCase();
    if (!seg) continue;

    const closedMatch = new RegExp(`^closed\\s+(?:on\\s+)?${DAY_RE}(?:\\s*-\\s*${DAY_RE})?`).exec(seg);
    if (closedMatch) {
      const from = DAY_ALIASES[closedMatch[1]!]!;
      const to = closedMatch[2] ? DAY_ALIASES[closedMatch[2]]! : from;
      for (const d of dayRange(from, to)) closed.add(d);
      continue;
    }

    let rest = seg;
    const daySpec = new RegExp(`^${DAY_RE}(?:\\s*(?:-|–|to)\\s*${DAY_RE})?\\b`).exec(rest);
    if (daySpec) {
      const from = DAY_ALIASES[daySpec[1]!]!;
      const to = daySpec[2] ? DAY_ALIASES[daySpec[2]]! : from;
      currentDays = dayRange(from, to);
      rest = rest.slice(daySpec[0].length);
    } else if (/\b(daily|every day|7 days)\b/.test(rest)) {
      currentDays = [...DAYS];
    }
    rest = rest.replace(/\b(daily|every day|7 days)\b/g, ' ');

    RANGE_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = RANGE_RE.exec(rest))) {
      const a = parseTime(m[1]!);
      const b = parseTime(m[2]!);
      const range = resolveRange(a, b, /midnight/i.test(m[2]!));
      for (const d of currentDays) week[d].push(range);
      any = true;
    }
  }

  if (!any) return null;
  for (const d of closed) week[d] = [];
  return week;
}

/** Weekday and minutes-since-midnight of `at` in `timeZone`. */
export function localClock(at: Date, timeZone: string): { day: Day; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const day = get('weekday').toLowerCase().slice(0, 3) as Day;
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** true / false, or null when the hours are unknown. */
export function isOpenAt(hours: WeeklyHours | null, at: Date, timeZone: string): boolean | null {
  if (!hours) return null;
  const { day, minutes } = localClock(at, timeZone);
  const today = hours[day] ?? [];
  if (today.some(([s, e]) => minutes >= s && minutes < e)) return true;
  const prev = DAYS[(DAYS.indexOf(day) + 6) % 7]!;
  return (hours[prev] ?? []).some(([, e]) => e > 1440 && minutes + 1440 < e);
}

/** Is the place open at some point in [fromMin, toMin) on the local day of `at`? */
export function isOpenDuring(
  hours: WeeklyHours | null,
  at: Date,
  timeZone: string,
  fromMin: number,
  toMin: number,
): boolean | null {
  if (!hours) return null;
  const { day } = localClock(at, timeZone);
  return (hours[day] ?? []).some(([s, e]) => s < toMin && e > fromMin);
}

function fmt(min: number): string {
  const m = min % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const mer = h >= 12 ? 'pm' : 'am';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return mm ? `${h12}:${String(mm).padStart(2, '0')}${mer}` : `${h12}${mer}`;
}

export function describeDay(hours: WeeklyHours | null, at: Date, timeZone: string): string {
  if (!hours) return 'hours not listed';
  const { day } = localClock(at, timeZone);
  const ranges = hours[day] ?? [];
  if (ranges.length === 0) return 'closed today';
  return ranges.map(([s, e]) => `${fmt(s)}-${fmt(e)}`).join(', ');
}
