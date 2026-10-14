import type { ToolModule, ToolRunContext } from '../../types.js';

export interface CronFromTextParams {
  mode?: 'text' | 'fields';
  minute?: string;
  hour?: string;
  dayOfMonth?: string;
  month?: string;
  dayOfWeek?: string;
  timezone?: string;
  currentDate?: string;
  nextCount?: number;
  /** Natural-language schedule description. Required. */
  description?: string;
}

export const defaultCronFromTextParams: CronFromTextParams = {
  mode: 'text',
  minute: '*',
  hour: '*',
  dayOfMonth: '*',
  month: '*',
  dayOfWeek: '*',
  timezone: 'UTC',
  currentDate: '',
  nextCount: 5,
  description: '',
};

function validateField(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string' || !value || value.length > 128)
    throw new Error(`Invalid ${label} field`);
  for (const part of value.split(',')) {
    const match = /^(\*|[0-9]+(?:-[0-9]+)?)(?:\/([0-9]+))?$/.exec(part);
    if (!match) throw new Error(`Invalid ${label} field`);
    if (match[1] !== '*') {
      const values = match[1]!.split('-').map(Number);
      if (
        values.some((v) => !Number.isSafeInteger(v) || v < min || v > max) ||
        (values.length === 2 && values[0]! > values[1]!)
      )
        throw new Error(`Invalid ${label} bounds`);
    }
    if (match[2] !== undefined) {
      const step = Number(match[2]);
      if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1)
        throw new Error(`Invalid ${label} step`);
    }
  }
  return value;
}

function validateAnchor(value: unknown): string {
  if (typeof value !== 'string') throw new Error('currentDate must be an explicit ISO instant');
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match) throw new Error('currentDate must be an explicit ISO instant');
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const zone = match[8]!;
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > days[month - 1]! ||
    Number(match[4]) > 23 ||
    Number(match[5]) > 59 ||
    Number(match[6]) > 59 ||
    (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new Error('Invalid currentDate ISO instant');
  return value;
}

export interface CronFromTextResult {
  description: string;
  cron: string;
  explanation: string;
  confidence: 'high' | 'medium' | 'low' | 'no-match';
  fields: {
    minute: string;
    hour: string;
    dayOfMonth: string;
    month: string;
    dayOfWeek: string;
  };
  matchedTokens: string[];
  upgrade?: string;
  warning?: string;
}

const DAY_NAMES: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function weekdayPattern(name: string): string {
  // Plurals apply to full names; abbreviation "thu" must not consume "thus".
  return `\\b${name}${name.endsWith('day') ? 's?' : ''}\\b`;
}

const TIME_PATTERN = /\b(?:midnight|noon|\d{1,2}:\d{2}\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm))\b/g;
const MONTH_END_PATTERN = /\blast day of (?:the )?month\b|\bend of (?:the )?month\b/g;
const MONTH_DAY_PATTERN =
  /\b(first|last|1st|2nd|3rd|\d{1,2}(?:th|st|nd|rd)?)\s+of\s+(?:the\s+)?month\b/g;
const INTERVAL_PATTERN = /\bevery\s+(?:\d+\s+)?(?:minutes?|hours?|days?|weeks?|months?)\b/g;

interface Time {
  hour: number;
  minute: number;
}

/** Extract a HH:MM 24h, HH:MM 12h with am/pm, "midnight", "noon", or bare hour with am/pm. */
function parseTime(lower: string): Time | null {
  if (/\bmidnight\b/.test(lower)) return { hour: 0, minute: 0 };
  if (/\bnoon\b/.test(lower)) return { hour: 12, minute: 0 };

  // Match HH:MM or H:MM, optional am/pm.
  const m = lower.match(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/);
  if (m) {
    let h = parseInt(m[1]!, 10);
    const mm = parseInt(m[2]!, 10);
    const period = m[3];
    if (period && (h < 1 || h > 12)) return null;
    if (period === 'pm' && h < 12) h += 12;
    if (period === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) return { hour: h, minute: mm };
  }

  // Bare-hour with am/pm: "9am", "9 pm", "11 PM"
  const m2 = lower.match(/\b(\d{1,2})\s*(am|pm)\b/);
  if (m2) {
    let h = parseInt(m2[1]!, 10);
    const period = m2[2]!;
    if (h < 1 || h > 12) return null;
    if (period === 'pm' && h < 12) h += 12;
    if (period === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23) return { hour: h, minute: 0 };
  }

  return null;
}

function parseDaysOfWeek(lower: string): { values: number[]; label: string } | null {
  const matched: { day: number; name: string }[] = [];
  const labels: string[] = [];
  if (/\bweekdays?\b/.test(lower)) {
    matched.push(...[1, 2, 3, 4, 5].map((day) => ({ day, name: DAY_LABELS[day]! })));
    labels.push('weekdays');
  }
  if (/\bweekends?\b/.test(lower)) {
    for (const day of [0, 6])
      if (!matched.some((entry) => entry.day === day))
        matched.push({ day, name: DAY_LABELS[day]! });
    labels.push('weekends');
  }
  for (const [name, day] of Object.entries(DAY_NAMES)) {
    // Whole-word match so "fri" doesn't match "friend".
    const re = new RegExp(weekdayPattern(name));
    if (re.test(lower) && !matched.some((m) => m.day === day)) {
      matched.push({ day, name });
      labels.push(DAY_LABELS[day]!);
    }
  }
  if (matched.length === 0) return null;
  matched.sort((a, b) => a.day - b.day);
  const label = labels.join(', ');
  return { values: matched.map((m) => m.day), label };
}

function parseDayOfMonth(lower: string): { value: number | 'L'; label: string } | null {
  if (new RegExp(MONTH_END_PATTERN.source).test(lower)) {
    return { value: 'L', label: 'last day of the month' };
  }
  const m = new RegExp(MONTH_DAY_PATTERN.source).exec(lower);
  if (m && /of\s+(the\s+)?month/.test(lower)) {
    const word = m[1]!;
    if (word === 'first' || word === '1st') return { value: 1, label: '1st of the month' };
    if (word === 'last') return { value: 'L', label: 'last day of the month' };
    const n = parseInt(word, 10);
    const suffix = /(?:st|nd|rd|th)$/.exec(word)?.[0];
    const expectedSuffix =
      n % 100 >= 11 && n % 100 <= 13
        ? 'th'
        : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th');
    if (suffix && suffix !== expectedSuffix) return null;
    if (n >= 1 && n <= 31) return { value: n, label: `day ${n} of the month` };
  }
  return null;
}

function parseEvery(
  lower: string,
): { unit: 'minute' | 'hour' | 'day' | 'week' | 'month'; n: number } | null {
  // "every X minutes/hours/days/weeks/months" or "every minute/hour/day"
  const m = lower.match(/\bevery\s+(\d+)\s+(minutes?|hours?|days?|weeks?|months?)\b/);
  if (m) {
    const n = parseInt(m[1]!, 10);
    const unit = m[2]!.replace(/s$/, '') as 'minute' | 'hour' | 'day' | 'week' | 'month';
    if (n > 0) return { unit, n };
  }
  const m2 = lower.match(/\bevery\s+(minute|hour|day|week|month)\b/);
  if (m2) return { unit: m2[1] as 'minute' | 'hour' | 'day' | 'week' | 'month', n: 1 };
  return null;
}

function formatTime(t: Time): string {
  const period = t.hour < 12 ? 'AM' : 'PM';
  const h12 = t.hour === 0 ? 12 : t.hour > 12 ? t.hour - 12 : t.hour;
  const mm = String(t.minute).padStart(2, '0');
  return `${h12}:${mm} ${period}`;
}

export function generateCronFromText(description: string): CronFromTextResult {
  if (typeof description !== 'string' || new TextEncoder().encode(description).length > 4096)
    throw new Error('Description must be text within 4 KiB');
  const desc = (description ?? '').trim();
  if (!desc) {
    throw new Error('cron-from-text requires a non-empty "description" parameter.');
  }
  // Remove framing only at the original description's end, before replacing spans.
  const lower = desc.toLowerCase().replace(/\.$/, '');
  const tokens: string[] = [];
  const noMatch = (): CronFromTextResult => ({
    description: desc,
    cron: '',
    explanation:
      'No matching unambiguous schedule heuristic. Use one time, supported calendar intervals and one day restriction, or enter structured fields. Calendar steps reset at field boundaries.',
    confidence: 'no-match',
    fields: { minute: '', hour: '', dayOfMonth: '', month: '', dayOfWeek: '' },
    matchedTokens: [],
    upgrade: 'Pro: AI-generated cron for arbitrary schedule descriptions.',
  });

  const time = parseTime(lower);
  if (time) tokens.push(`time ${formatTime(time)}`);
  const dows = parseDaysOfWeek(lower);
  if (dows) tokens.push(`day-of-week ${dows.label}`);
  const dom = parseDayOfMonth(lower);
  if (dom) tokens.push(`day-of-month ${dom.label}`);
  const every = parseEvery(lower);
  if (every) tokens.push(`interval every ${every.n} ${every.unit}${every.n > 1 ? 's' : ''}`);
  const timePhrases = [...lower.matchAll(TIME_PATTERN)];
  const intervalPhrases = [...lower.matchAll(INTERVAL_PATTERN)];
  const monthPhrase = /\bof\s+(?:the\s+)?month\b/.test(lower);
  const monthPhraseCount = [...lower.matchAll(/\bof\s+(?:the\s+)?month\b/g)].length;
  const ordinalPhrases = [...lower.matchAll(/\b(?:first|last|\d+(?:st|nd|rd|th))\b/g)];
  const numericClocks = [...lower.matchAll(/\bat\s+(\d[\d:]*(?:\s*(?:am|pm))?)/g)];
  const unsupportedClock = numericClocks.some(
    ([, clock]) =>
      !/^(?:\d{1,2}:\d{2}(?:\s*(?:am|pm))?|\d{1,2}\s*(?:am|pm))$/.test(clock!) ||
      !parseTime(clock!),
  );
  if (
    unsupportedClock ||
    /\bo'clock\b/.test(lower) ||
    (ordinalPhrases.length > 0 && !dom) ||
    timePhrases.length > 1 ||
    (timePhrases.length && !time) ||
    intervalPhrases.length > 1 ||
    (intervalPhrases.length && !every) ||
    (monthPhrase && (!dom || ordinalPhrases.length > 1 || monthPhraseCount > 1)) ||
    (dom && dows) ||
    (every && dom) ||
    (every?.unit === 'day' && every.n > 1 && dows) ||
    (every?.unit === 'month' && dows) ||
    (every && time && (every.unit === 'minute' || every.unit === 'hour')) ||
    (every &&
      (!Number.isSafeInteger(every.n) ||
        every.n > { minute: 59, hour: 23, day: 31, week: 1, month: 1 }[every.unit]))
  )
    return noMatch();

  if (every && dows) {
    let restriction = lower.replace(/^run\s+/, '').trim();
    if (restriction.startsWith(',') || restriction.endsWith(',')) return noMatch();
    let framingCommas = 0;
    const removeClause = (pattern: string) => {
      restriction = restriction.replace(
        new RegExp(`(?:,\\s*)?${pattern}(?:\\s*,)?`, 'g'),
        (clause) => {
          framingCommas += clause.match(/,/g)?.length ?? 0;
          return ' ';
        },
      );
    };
    removeClause(INTERVAL_PATTERN.source);
    if (time) removeClause(`(?:\\bat\\s+)?${TIME_PATTERN.source}`);
    const day = `(?:${Object.keys(DAY_NAMES)
      .map((name) => `${name}${name.endsWith('day') ? 's?' : ''}`)
      .join('|')}|weekdays?|weekends?)`;
    const completeRestriction = new RegExp(
      `^on\\s+(?:the\\s+)?${day}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${day})*$`,
    );
    if (framingCommas > 1 || !completeRestriction.test(restriction.trim())) return noMatch();
  }

  // Accept only complete supported phrases. Retain every unrecognised word,
  // digit and operator rather than emitting the recognised subset of a schedule.
  let remaining = lower;
  if (dom) remaining = remaining.replace(MONTH_END_PATTERN, ' ').replace(MONTH_DAY_PATTERN, ' ');
  if (every) remaining = remaining.replace(INTERVAL_PATTERN, ' ');
  if (time) remaining = remaining.replace(TIME_PATTERN, ' ');
  if (dows) {
    remaining = remaining.replace(/\b(?:weekdays?|weekends?)\b/g, ' ');
    for (const name of Object.keys(DAY_NAMES))
      remaining = remaining.replace(new RegExp(weekdayPattern(name), 'g'), ' ');
  }
  remaining = remaining.replace(/\b(?:on|at|the|every|and|run)\b/g, ' ').replace(/,/g, ' ');
  remaining = remaining.trim();
  if (remaining) return noMatch();

  // Build cron fields. Default: every minute (* * * * *).
  let minute = '*';
  let hour = '*';
  let dayOfMonth = '*';
  const month = '*';
  let dayOfWeek = '*';
  const parts: string[] = [];

  if (every) {
    if (every.unit === 'minute') {
      minute = every.n === 1 ? '*' : `*/${every.n}`;
      parts.push(every.n === 1 ? 'every minute' : `every ${every.n} minutes`);
    } else if (every.unit === 'hour') {
      minute = '0';
      hour = every.n === 1 ? '*' : `*/${every.n}`;
      parts.push(every.n === 1 ? 'every hour' : `every ${every.n} hours`);
    } else if (every.unit === 'day') {
      minute = '0';
      hour = '0';
      dayOfMonth = every.n === 1 ? '*' : `*/${every.n}`;
      parts.push(every.n === 1 ? 'every day' : `every ${every.n} days`);
    } else if (every.unit === 'week') {
      minute = '0';
      hour = '0';
      dayOfWeek = '0';
      parts.push(dows ? 'every week' : 'every week (Sunday)');
    } else if (every.unit === 'month') {
      minute = '0';
      hour = '0';
      dayOfMonth = '1';
      parts.push('every month (1st)');
    }
  }

  if (time) {
    minute = String(time.minute);
    hour = String(time.hour);
    parts.push(`at ${formatTime(time)}`);
  }

  if (dows) {
    dayOfWeek = dows.values.join(',');
    parts.push(`on ${dows.label}`);
  }

  if (dom) {
    dayOfMonth = dom.value === 'L' ? 'L' : String(dom.value);
    parts.push(`on the ${dom.label}`);
  }

  // If nothing matched, return no-match.
  if (!time && !dows && !dom && !every) {
    return noMatch();
  }

  const cron = `${minute} ${hour} ${dayOfMonth} ${month} ${dayOfWeek}`;

  // Confidence — every time + dow combination is high; bare interval-only is medium.
  let confidence: 'high' | 'medium' | 'low' = 'high';
  if (every && !time && !dows && !dom) confidence = 'medium';
  if (!every && !time && (dows || dom)) {
    confidence = 'medium';
    parts.unshift('every minute');
  }
  const resets =
    every &&
    every.n > 1 &&
    (every.unit === 'day' ||
      (every.unit === 'minute' && 60 % every.n !== 0) ||
      (every.unit === 'hour' && 24 % every.n !== 0));

  return {
    description: desc,
    cron,
    explanation: parts.join(', '),
    confidence,
    fields: { minute, hour, dayOfMonth, month, dayOfWeek },
    matchedTokens: tokens,
    ...(resets
      ? {
          warning:
            'Calendar field steps reset at hour, day or month boundaries; this is not a constant elapsed interval.',
        }
      : {}),
  };
}

export const cronFromText: ToolModule<CronFromTextParams> = {
  id: 'cron-from-text',
  slug: 'cron-from-text',
  name: 'Cron From Text',
  description:
    'Generate cron from a limited set of complete schedule phrases or five structured fields. Unknown constraints return no-match. Preview future runs from an explicit date and IANA timezone; scheduler dialects differ.',
  llmDescription:
    'Convert a plain-English schedule like "every weekday at 9am" or "every 5 minutes" into a 5-field cron expression (minute hour day-of-month month day-of-week). Returns JSON with cron, explanation, fields breakdown, and confidence. For unparseable phrasings, returns confidence: "no-match" — call the AI variant or revise.',
  category: 'inspect',
  keywords: ['cron', 'schedule', 'crontab', 'natural language', 'from text', 'generate'],

  input: {
    accept: ['text/plain'],
    min: 0,
    max: 1,
    sizeLimit: 4 * 1024,
  },
  output: { mime: 'application/json' },

  interactive: true,
  batchable: true,
  cost: 'free',
  memoryEstimate: 'low',

  defaults: defaultCronFromTextParams,

  paramSchema: {
    mode: {
      type: 'enum',
      label: 'Mode',
      options: [
        { value: 'text', label: 'Natural language' },
        { value: 'fields', label: 'Five fields and next runs' },
      ],
    },
    minute: {
      type: 'string',
      label: 'Minute (0–59)',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    hour: {
      type: 'string',
      label: 'Hour (0–23)',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    dayOfMonth: {
      type: 'string',
      label: 'Day of month (1–31)',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    month: {
      type: 'string',
      label: 'Month (1–12)',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    dayOfWeek: {
      type: 'string',
      label: 'Day of week (0–7; Sunday 0 or 7)',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    timezone: {
      type: 'string',
      label: 'IANA timezone',
      maxLength: 128,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    currentDate: {
      type: 'string',
      label: 'Start instant (ISO with Z or offset)',
      maxLength: 64,
      help: 'Required. No implicit current time. Restricted day-of-month and day-of-week fields use OR semantics.',
      showWhen: { field: 'mode', equals: 'fields' },
    },
    nextCount: {
      type: 'number',
      label: 'Next runs',
      min: 1,
      max: 50,
      step: 1,
      showWhen: { field: 'mode', equals: 'fields' },
    },
    description: {
      type: 'string',
      label: 'description',
      help: 'Use every N minutes/hours/days, every week/month, one time, weekday names or a day of the month. Combining an interval and weekday restriction requires explicit on, such as every week on Monday; independent clauses are refused. Unsupported words and constraints return no-match; daily, weekly, each day, ranges, exceptions and nth weekdays require structured fields. A bare day restriction means every minute on that day. Calendar steps reset at field boundaries.',
      placeholder: 'every weekday at 9am',
      multiline: true,
      showWhen: { field: 'mode', equals: 'text' },
    },
  },

  async run(inputs: File[], params: CronFromTextParams, ctx: ToolRunContext): Promise<Blob[]> {
    if (ctx.signal.aborted) throw new Error('Aborted');
    if (params.mode !== undefined && params.mode !== 'text' && params.mode !== 'fields')
      throw new Error('Invalid cron mode');
    if (params.mode === 'fields') {
      if (inputs.length) throw new Error('Structured fields mode does not accept files');
      const fields = {
        minute: validateField(params.minute ?? '*', 'minute', 0, 59),
        hour: validateField(params.hour ?? '*', 'hour', 0, 23),
        dayOfMonth: validateField(params.dayOfMonth ?? '*', 'day of month', 1, 31),
        month: validateField(params.month ?? '*', 'month', 1, 12),
        dayOfWeek: validateField(params.dayOfWeek ?? '*', 'day of week', 0, 7),
      };
      const currentDate = validateAnchor(params.currentDate);
      const timezone = params.timezone ?? 'UTC';
      if (
        typeof timezone !== 'string' ||
        !timezone ||
        timezone.length > 128 ||
        /^[+-]/.test(timezone)
      )
        throw new Error('Invalid IANA timezone');
      try {
        new Intl.DateTimeFormat('en', { timeZone: timezone });
      } catch {
        throw new Error('Invalid IANA timezone');
      }
      const nextCount = params.nextCount ?? 5;
      if (!Number.isInteger(nextCount) || nextCount < 1 || nextCount > 50)
        throw new Error('nextCount must be an integer from 1 to 50');
      const cron = Object.values(fields).join(' ');
      ctx.onProgress({ stage: 'processing', percent: 50, message: 'Previewing schedule' });
      const { CronExpressionParser } = await import('cron-parser');
      if (ctx.signal.aborted) throw new Error('Aborted');
      const expression = CronExpressionParser.parse(cron, {
        currentDate,
        tz: timezone,
        strict: false,
      });
      const nextRuns: string[] = [];
      for (let i = 0; i < nextCount; i++) {
        if (ctx.signal.aborted) throw new Error('Aborted');
        nextRuns.push(expression.next().toISOString()!);
      }
      const result = {
        cron,
        fields,
        timezone,
        currentDate,
        nextRuns,
        dayMatching: 'OR when both day-of-month and day-of-week are restricted',
        warning:
          'Preview uses cron-parser five-field semantics. Verify the target scheduler dialect and timezone; this tool does not execute schedules.',
      };
      ctx.onProgress({ stage: 'done', percent: 100, message: 'Done' });
      return [new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })];
    }
    if (inputs.length > 1 || inputs.some((file) => file.size > 4096))
      throw new Error('Text mode accepts at most one 4 KiB file');
    let description = params.description ?? '';
    if (typeof description !== 'string' || new TextEncoder().encode(description).length > 4096)
      throw new Error('Description must be text within 4 KiB');
    if (!description.trim() && inputs.length === 1) {
      const bytes = await inputs[0]!.slice(0, 4097).arrayBuffer();
      if (ctx.signal.aborted) throw new Error('Aborted');
      if (bytes.byteLength > 4096) throw new Error('Description exceeds 4096 bytes');
      description = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    }
    ctx.onProgress({ stage: 'processing', percent: 50, message: 'Parsing schedule' });
    const result = generateCronFromText(description);
    if (ctx.signal.aborted) throw new Error('Aborted');
    const output =
      result.fields.dayOfMonth === 'L'
        ? {
            ...result,
            warning: [
              result.warning,
              'L is a non-POSIX extension. Verify support in the target scheduler.',
            ]
              .filter(Boolean)
              .join(' '),
          }
        : result;
    ctx.onProgress({ stage: 'done', percent: 100, message: 'Done' });
    return [new Blob([JSON.stringify(output, null, 2)], { type: 'application/json' })];
  },

  seoContent: {
    intro:
      'Describe a schedule in plain English or enter five numeric cron fields. Preview future runs using an explicit start instant and IANA timezone. The heuristic engine parses intervals, times, days of the week, and days of the month locally. Scheduler dialects differ: verify the expression and timezone in the system where it will run.',
    useCases: [
      'Translate a schedule from a meeting note ("run every weekday at 9am") into a cron line.',
      'Bootstrap a GitHub Actions workflow `on.schedule.cron` value without reaching for a cheat sheet.',
      'Sanity-check a complicated schedule by translating it back from English.',
      'Generate the cron for a Wyreup trigger rule so it fires on the cadence you describe.',
    ],
    faq: [
      {
        q: 'What syntax does the output use?',
        a: 'Five fields: minute, hour, day-of-month, month, day-of-week. Structured mode accepts numeric lists, ranges, steps and wildcards, with 0 or 7 for Sunday. Restricted day-of-month and day-of-week fields use OR in the preview. Target schedulers may use different fields, day matching or timezones.',
      },
      {
        q: 'Does it support "every weekday" and "weekends"?',
        a: 'Yes. "Weekdays" maps to `1,2,3,4,5`; "weekends" to `0,6`. You can also list specific days like "every Monday and Friday at 6pm".',
      },
      {
        q: 'Can I generate cron for "last day of the month"?',
        a: 'Natural-language mode emits the `L` extension for "last day of the month" and warns that it is non-POSIX. Verify target scheduler support. Structured mode intentionally rejects `L`, `?` and `#`.',
      },
      {
        q: 'What if my schedule is unusual?',
        a: 'For phrasings the heuristic can\'t parse the result returns `confidence: "no-match"` plus an `upgrade` field. The hosted-AI Pro tier will handle arbitrary phrasings; meanwhile, simplify or split the schedule.',
      },
    ],
    alsoTry: [
      {
        id: 'cron-parser',
        why: 'Verify the cron expression by parsing it back into a schedule description.',
      },
      {
        id: 'timestamp-converter',
        why: 'Convert between unix timestamps, ISO dates, and human-readable formats.',
      },
    ],
  },

  __testFixtures: {
    valid: [],
    weird: [],
    expectedOutputMime: ['application/json'],
  },
};
