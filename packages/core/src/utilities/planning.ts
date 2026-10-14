import Papa from 'papaparse';
import type { ParamFieldSchema, ToolModule, ToolRunContext } from '../types.js';
import { createUtility, numberParam, stringParam, UtilityInputError, type UtilityParams, type UtilityResult } from './common.js';

const encoder = new TextEncoder();
const LB_KG = 0.45359237;
const OZ_G = 28.349523125;
const GALLON_L = 3.785411784;
function invalid(field: string, message: string): never { throw new UtilityInputError(field, 'bounds', message); }
function temporalInput<T>(field: string, message: string, read: () => T): T {
  try { return read(); }
  catch (cause) { if (cause instanceof RangeError) invalid(field, message); throw cause; }
}
function cancelled(signal?: AbortSignal) { if (signal?.aborted) throw new DOMException('Cancelled.', 'AbortError'); }
const n = (p: UtilityParams, key: string, max = 1e9, min = 0, integer = false) => numberParam(p, key, { min, max, integer });
const positive = (p: UtilityParams, key: string, max = 1e9) => { const value = n(p, key, max); if (!value) invalid(key, 'Must be greater than zero.'); return value; };
const s = (p: UtilityParams, key: string) => stringParam(p, key);
const num = (label: string, min: number, max: number, integer = false): ParamFieldSchema => ({ type: 'number', label, min, max, ...(integer ? { step: 1 } : {}) });
const choice = (label: string, values: string[]): ParamFieldSchema => ({ type: 'enum', label, options: values.map(value => ({ value, label: value })) });
const text = (label: string, maxLength = 120, multiline = false): Extract<ParamFieldSchema, { type: 'string' }> => ({ type: 'string', label, maxLength, multiline });
const bool = (label: string): ParamFieldSchema => ({ type: 'boolean', label });
function utility(id: string, name: string, description: string, defaults: UtilityParams, paramSchema: Record<string, ParamFieldSchema>, calculate: (p: UtilityParams, ctx: ToolRunContext) => UtilityResult | Promise<UtilityResult>) {
  return createUtility({ id, name, description, defaults, paramSchema, calculate, category: 'planning', keywords: [id, ...name.toLowerCase().split(' ')] });
}

export type Uint32Reader = () => number;
export function secureUint32(): number {
  if (!globalThis.crypto?.getRandomValues) invalid('randomness', 'Cryptographic randomness is unavailable.');
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}
export function uniformInteger(min: number, max: number, readUint32: Uint32Reader = secureUint32, signal?: AbortSignal): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) invalid('range', 'Use ordered safe integer bounds.');
  const span = max - min + 1;
  if (span < 1 || span > 4294967296) invalid('range', 'Inclusive range must contain at most 2^32 integers.');
  const threshold = Math.floor(4294967296 / span) * span;
  for (let attempt = 0; attempt < 128; attempt++) {
    cancelled(signal);
    const value = readUint32();
    if (!Number.isInteger(value) || value < 0 || value > 4294967295) invalid('randomness', 'Invalid uint32 entropy value.');
    if (value < threshold) return min + value % span;
  }
  return invalid('randomness', 'Entropy rejection limit exceeded.');
}
export function sampleUniqueIntegers(min: number, max: number, count: number, readUint32: Uint32Reader = secureUint32, signal?: AbortSignal): number[] {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) invalid('range', 'Use ordered safe integer bounds.');
  const span = max - min + 1;
  if (span < 1 || span > 4294967296 || !Number.isInteger(count) || count < 0 || count > span || count > 1000) invalid('count', 'Count exceeds the available range or 1000 results.');
  const swaps = new Map<number, number>();
  const output: number[] = [];
  for (let i = 0; i < count; i++) {
    const remaining = span - i;
    const index = uniformInteger(0, remaining - 1, readUint32, signal);
    output.push(min + (swaps.get(index) ?? index));
    swaps.set(index, swaps.get(remaining - 1) ?? remaining - 1);
    swaps.delete(remaining - 1);
  }
  return output;
}

export function bmiCategory(value: number): string {
  if (!Number.isFinite(value) || value <= 0) invalid('bmi', 'BMI must be positive and finite.');
  return value < 18.5 ? 'Underweight' : value < 25 ? 'Healthy weight' : value < 30 ? 'Overweight' : value < 35 ? 'Class 1 obesity' : value < 40 ? 'Class 2 obesity' : 'Class 3 obesity';
}
const bmi = utility('bmi-calculator', 'Adult BMI Calculator', 'Calculate adult BMI in metric or imperial units and its screening category.',
  { age: 30, weight: 70, weightUnit: 'kg', heightUnit: 'cm', heightCm: 175, feet: 5, inches: 9 },
  { age: num('Age', 20, 120, true), weight: num('Weight', 0, 1103), weightUnit: choice('Weight unit', ['kg', 'lb']), heightUnit: choice('Height unit', ['cm', 'ft-in']), heightCm: { ...num('Height (cm)', 90, 275), showWhen: { field: 'heightUnit', equals: 'cm' } }, feet: { ...num('Feet', 0, 9, true), showWhen: { field: 'heightUnit', equals: 'ft-in' } }, inches: { ...num('Inches', 0, 12), showWhen: { field: 'heightUnit', equals: 'ft-in' } } }, p => {
    const kg = n(p, 'weight', 1103) * (p.weightUnit === 'lb' ? LB_KG : 1);
    const inches = p.heightUnit === 'ft-in' ? n(p, 'inches', 12) : 0;
    if (inches >= 12) invalid('inches', 'Inches must be less than 12.');
    const cm = p.heightUnit === 'cm' ? n(p, 'heightCm', 275, 90) : (n(p, 'feet', 9, 0, true) * 12 + inches) * 2.54;
    if (kg < 25 || kg > 500 || cm < 90 || cm > 275) invalid('measurements', 'Adult bounds: 25–500 kg and 90–275 cm.');
    const value = kg / (cm / 100) ** 2;
    return { bmi: value, category: bmiCategory(value), weightKg: kg, heightCm: cm, note: 'Adult screening category; BMI does not diagnose health.', source: 'https://www.cdc.gov/bmi/adult-calculator/bmi-categories.html' };
  });

async function temporalDate(value: string, field = 'date') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid(field, 'Use YYYY-MM-DD.');
  const { Temporal } = await import('@js-temporal/polyfill');
  const date = temporalInput(field, 'Use a valid calendar date.', () => Temporal.PlainDate.from(value, { overflow: 'reject' }));
  if (date.year < 1900 || date.year > 2100) invalid(field, 'Years must be 1900–2100.');
  return date;
}
const age = utility('age-calculator', 'Age Calculator', 'Calculate calendar age, elapsed days and your next birthday with an explicit leap-day policy.',
  { birth: '1990-01-01', asOf: '2026-01-01', leapPolicy: 'feb28' },
  { birth: text('Birth date', 10), asOf: text('As of date', 10), leapPolicy: choice('Non-leap year birthday', ['feb28', 'mar1']) }, async p => {
    const birth = await temporalDate(s(p, 'birth'), 'birth'); const asOf = await temporalDate(s(p, 'asOf'), 'asOf');
    const { Temporal } = await import('@js-temporal/polyfill');
    if (Temporal.PlainDate.compare(birth, asOf) > 0) invalid('birth', 'Birth must be on or before the as-of date.');
    const anniversary = (year: number) => {
      const leap = Temporal.PlainDate.from({ year, month: 1, day: 1 }).inLeapYear;
      const fallback = birth.month === 2 && birth.day === 29 && !leap;
      return Temporal.PlainDate.from({ year, month: fallback && p.leapPolicy === 'mar1' ? 3 : birth.month, day: fallback ? (p.leapPolicy === 'mar1' ? 1 : 28) : birth.day }, { overflow: 'reject' });
    };
    const thisYear = anniversary(asOf.year); const birthdayToday = thisYear.equals(asOf);
    const next = Temporal.PlainDate.compare(thisYear, asOf) <= 0 ? anniversary(asOf.year + 1) : thisYear;
    const elapsed = birth.until(asOf, { largestUnit: 'years' });
    return { years: elapsed.years, months: elapsed.months, days: elapsed.days, totalDays: birth.until(asOf, { largestUnit: 'days' }).days, birthdayToday, nextAnniversary: next.toString(), daysUntilBirthday: birthdayToday ? 0 : asOf.until(next, { largestUnit: 'days' }).days, leapPolicy: s(p, 'leapPolicy'), note: 'Calendar calculation; not a legal age determination.' };
  });
const timezone = utility('time-zone-converter', 'Time Zone Converter', 'Convert an IANA wall time with explicit handling of repeated and nonexistent DST times.',
  { wallTime: '2026-01-15T12:00', sourceZone: 'Asia/Manila', targetZones: 'UTC\nAmerica/New_York\nEurope/London', repeated: 'reject' },
  { wallTime: text('Local date and time', 19), sourceZone: text('Source IANA time zone', 100), targetZones: text('Target IANA zones (one per line)', 1200, true), repeated: choice('Repeated time choice', ['reject', 'earlier', 'later']) }, async p => {
    const { Temporal } = await import('@js-temporal/polyfill');
    const raw = s(p, 'wallTime');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw) || /:60$/.test(raw)) invalid('wallTime', 'Use YYYY-MM-DDTHH:mm[:ss], without leap seconds.');
    const wall = temporalInput('wallTime', 'Use a valid local date and time.', () => Temporal.PlainDateTime.from(raw, { overflow: 'reject' }));
    if (wall.year < 1900 || wall.year > 2100) invalid('wallTime', 'Years must be 1900–2100.');
    const sourceZone = s(p, 'sourceZone');
    if (/^[+-]/.test(sourceZone)) invalid('sourceZone', 'Use an IANA zone, not a fixed offset.');
    const earlier = temporalInput('sourceZone', 'Use a supported IANA time zone.', () => wall.toZonedDateTime(sourceZone, { disambiguation: 'earlier' }));
    const later = temporalInput('sourceZone', 'Use a supported IANA time zone.', () => wall.toZonedDateTime(sourceZone, { disambiguation: 'later' }));
    const earlierMatches = earlier.toPlainDateTime().equals(wall); const laterMatches = later.toPlainDateTime().equals(wall);
    if (!earlierMatches && !laterMatches) invalid('wallTime', 'Nonexistent local time during a DST gap.');
    const repeated = earlierMatches && laterMatches && earlier.epochNanoseconds !== later.epochNanoseconds;
    if (repeated && p.repeated === 'reject') invalid('repeated', 'Repeated local time: choose earlier or later.');
    const chosen = repeated && p.repeated === 'later' ? later : earlierMatches ? earlier : later;
    const zones = s(p, 'targetZones').split(/\r?\n|,/).map(z => z.trim()).filter(Boolean);
    if (!zones.length || zones.length > 12 || new Set(zones).size !== zones.length) invalid('targetZones', 'Enter 1–12 distinct IANA zones.');
    const targets = zones.map(zone => {
      if (/^[+-]/.test(zone)) invalid('targetZones', 'Use IANA zones, not fixed offsets.');
      const target = temporalInput('targetZones', 'Use supported IANA time zones.', () => chosen.toInstant().toZonedDateTimeISO(zone));
      return { zone, wallTime: target.toPlainDateTime().toString(), offset: target.offset };
    });
    return { instant: chosen.toInstant().toString(), sourceZone, sourceOffset: chosen.offset, repeatedTime: repeated, targets, note: 'IANA rules supplied by this runtime; future rules may change.' };
  });

const random = utility('random-number-generator', 'Random Number Generator', 'Generate inclusive cryptographic random integers, optionally without replacement.',
  { min: 1, max: 100, count: 10, unique: false }, { min: num('Minimum', -1e9, 1e9, true), max: num('Maximum', -1e9, 1e9, true), count: num('Count', 1, 1000, true), unique: bool('Unique values') }, (p, ctx) => {
    const min = n(p, 'min', 1e9, -1e9, true); const max = n(p, 'max', 1e9, -1e9, true); const count = n(p, 'count', 1000, 1, true);
    const values = p.unique === true ? sampleUniqueIntegers(min, max, count, secureUint32, ctx.signal) : Array.from({ length: count }, () => uniformInteger(min, max, secureUint32, ctx.signal));
    return { values, count, min, max, mode: p.unique === true ? 'without replacement' : 'independent draws' };
  });
const dice = utility('dice-roller', 'Dice Roller', 'Roll cryptographic uniform dice faces and add an integer modifier.', { sides: 6, count: 2, modifier: 0 },
  { sides: num('Sides', 2, 1000, true), count: num('Dice count', 1, 100, true), modifier: num('Modifier', -100000, 100000, true) }, (p, ctx) => {
    const sides = n(p, 'sides', 1000, 2, true); const count = n(p, 'count', 100, 1, true); const modifier = n(p, 'modifier', 100000, -100000, true);
    const values = Array.from({ length: count }, () => uniformInteger(1, sides, secureUint32, ctx.signal)); const subtotal = values.reduce((a, b) => a + b, 0);
    return { values, sides, count, modifier, subtotal, total: subtotal + modifier };
  });
const coin = utility('coin-flip', 'Coin Flip', 'Flip cryptographic uniform coins and count heads, tails and the longest streak.', { count: 1 }, { count: num('Flip count', 1, 1000, true) }, (p, ctx) => {
  const values = Array.from({ length: n(p, 'count', 1000, 1, true) }, () => uniformInteger(0, 1, secureUint32, ctx.signal));
  let streak = 0; let longestStreak = 0; let previous = -1;
  for (const value of values) { streak = value === previous ? streak + 1 : 1; previous = value; longestStreak = Math.max(streak, longestStreak); }
  const heads = values.filter(v => v === 1).length;
  return { values: values.map(v => v ? 'Heads' : 'Tails'), heads, tails: values.length - heads, count: values.length, headRatio: heads / values.length, longestStreak };
});
const calorie = utility('calorie-calculator', 'Calorie Calculator', 'Estimate resting energy with Mifflin–St Jeor and a user-selected activity scenario.',
  { age: 30, weightKg: 70, heightCm: 175, coefficient: 'male', multiplier: 1.5 }, { age: num('Age', 20, 78, true), weightKg: num('Weight (kg)', 25, 300), heightCm: num('Height (cm)', 100, 250), coefficient: choice('Equation coefficient', ['male', 'female']), multiplier: num('Activity multiplier', 1, 2.5) }, p => {
    const resting = 10 * n(p, 'weightKg', 300, 25) + 6.25 * n(p, 'heightCm', 250, 100) - 5 * n(p, 'age', 78, 20, true) + (p.coefficient === 'male' ? 5 : -161);
    return { restingKcalPerDay: resting, maintenanceKcalPerDay: resting * n(p, 'multiplier', 2.5, 1), multiplier: n(p, 'multiplier', 2.5, 1), equation: 'Mifflin–St Jeor', note: 'Equation and activity scenario estimates; no intake prescription.', source: 'https://pubmed.ncbi.nlm.nih.gov/2305711/' };
  });

export type PlanningRowsKind = 'gpa' | 'grade' | 'cocktail';
export interface PlanningRow { name: string; first: number; second: number; weightText: string; row: number }
export function parseGradeWeight(value: unknown): number {
  if (typeof value !== 'string') invalid('weight', 'Weight must be decimal text.');
  const trimmed = value.replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,2})?$/.test(trimmed)) invalid('weight', 'Use a decimal percent with at most two decimal places.');
  const [whole, fraction = ''] = trimmed.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (result > 10000) invalid('weight', 'Percent must be 0–100.');
  return result;
}
export function parsePlanningRows(input: string, kind: PlanningRowsKind, delimiter = ',', hasHeader = true, scale = 4, signal?: AbortSignal): PlanningRow[] {
  cancelled(signal);
  if (encoder.encode(input).length > 102400) invalid('rowsText', 'Rows exceed 100 KiB.');
  if (delimiter !== ',' && delimiter !== '\t') invalid('delimiter', 'Use comma or tab.');
  if (!['gpa', 'grade', 'cocktail'].includes(kind)) invalid('rows', 'Unknown row type.');
  const parsed = Papa.parse<string[]>(input, { delimiter, dynamicTyping: false, skipEmptyLines: false });
  if (parsed.errors.length) invalid('rowsText', parsed.errors[0]!.message);
  const meaningful = parsed.data.map((cells, index) => ({ cells, row: index + 1 })).filter(({ cells }) => cells.some(cell => cell.trim() !== ''));
  const headers = kind === 'gpa' ? ['name', 'credits', 'points'] : kind === 'grade' ? ['name', 'grade', 'weight'] : ['name', 'volumeml', 'abvpercent'];
  let order = [0, 1, 2];
  if (hasHeader && meaningful.length) {
    const header = meaningful.shift()!.cells.map(cell => cell.trim().toLowerCase().replace(/[ _]/g, ''));
    if (header.length !== 3 || new Set(header).size !== 3 || headers.some(h => !header.includes(h))) invalid('rowsText', `Headers must be ${headers.join(', ')}.`);
    order = headers.map(h => header.indexOf(h));
  }
  const limit = kind === 'cocktail' ? 50 : 200;
  if (meaningful.length > limit || (!meaningful.length && kind !== 'grade')) invalid('rowsText', `Enter 1–${limit} rows.`);
  return meaningful.map(({ cells, row }) => {
    cancelled(signal);
    if (cells.length !== 3) invalid('rowsText', `Row ${row}: expected exactly three columns.`);
    const name = cells[order[0]!]!; const firstText = cells[order[1]!]!.trim(); const secondText = cells[order[2]!]!.trim();
    if ([...name].length > 120) invalid('rowsText', `Row ${row}: name exceeds 120 characters.`);
    if (!firstText || !secondText) invalid('rowsText', `Row ${row}: numeric cells must not be blank.`);
    const first = Number(firstText); let second: number;
    try { second = kind === 'grade' ? parseGradeWeight(secondText) : Number(secondText); }
    catch (cause) { invalid('rowsText', `Row ${row}: ${cause instanceof Error ? cause.message : 'invalid weight'}`); }
    const firstMax = kind === 'cocktail' ? 10000 : 100; const secondMax = kind === 'gpa' ? scale : kind === 'grade' ? 10000 : 100;
    if (!Number.isFinite(first) || !Number.isFinite(second) || first < 0 || first > firstMax || second < 0 || second > secondMax) invalid('rowsText', `Row ${row}: values are outside their bounds.`);
    return { name, first, second, weightText: kind === 'grade' ? secondText : '', row };
  });
}
const rowSchema = { rowsText: text('Rows CSV or TSV', 100000, true), delimiter: choice('Delimiter', [',', '\t']), hasHeader: bool('First row contains headers') };
const gpa = utility('gpa-calculator', 'GPA Calculator', 'Calculate a credit-weighted GPA from numeric grade points with an explicit scale.', { rowsText: 'name,credits,points\nCourse 1,3,4\nCourse 2,3,3', delimiter: ',', hasHeader: true, scale: 4 }, { ...rowSchema, scale: num('Grade point scale', 1, 10) }, (p, ctx) => {
  const rows = parsePlanningRows(s(p, 'rowsText'), 'gpa', s(p, 'delimiter'), p.hasHeader === true, n(p, 'scale', 10, 1), ctx.signal);
  const totalCredits = rows.reduce((a, row) => a + row.first, 0); const qualityPoints = rows.reduce((a, row) => a + row.first * row.second, 0);
  return { gpa: totalCredits ? qualityPoints / totalCredits : null, totalCredits, qualityPoints, excludedZeroCreditRows: rows.filter(row => row.first === 0).length, status: totalCredits ? 'calculated' : 'no-credit', courses: rows.map(row => ({ name: row.name, credits: row.first, points: row.second })) };
});
const grade = utility('grade-calculator', 'Grade Calculator', 'Calculate the score needed on remaining work using exact decimal percentage weights.', { rowsText: 'name,grade,weight\nWork 1,80,40\nWork 2,90,30', delimiter: ',', hasHeader: true, target: 85, remainingWeight: '30' }, { ...rowSchema, target: num('Target grade', 0, 100), remainingWeight: text('Remaining weight (%)', 6) }, (p, ctx) => {
  const rows = parsePlanningRows(s(p, 'rowsText'), 'grade', s(p, 'delimiter'), p.hasHeader === true, 4, ctx.signal); const remaining = parseGradeWeight(p.remainingWeight);
  const completed = rows.reduce((a, row) => a + row.second, 0);
  if (completed + remaining !== 10000) invalid('weight', 'Completed and remaining weights must total exactly 100%.');
  const weighted = rows.reduce((a, row) => a + row.first * row.second, 0); const contribution = weighted / 10000; const target = n(p, 'target', 100);
  const needed = remaining ? Math.max(0, (target - contribution) * 10000 / remaining) : null;
  return { completedContribution: contribution, completedAverage: completed ? weighted / completed : null, remainingWeightPercent: remaining / 100, neededGrade: needed, finalGrade: remaining ? null : contribution, status: remaining ? (needed! > 100 ? 'unattainable' : 'calculated') : contribution >= target ? 'final-met' : 'final-below', work: rows.map(row => ({ name: row.name, grade: row.first, weightPercent: row.second / 100 })) };
});
const cocktail = utility('cocktail-dilution-calculator', 'Cocktail Dilution Calculator', 'Calculate final cocktail ABV from ingredient volumes and measured added water.', { rowsText: 'name,volumeMl,abvPercent\nSpirit,60,40\nMixer,30,0', delimiter: ',', hasHeader: true, mode: 'added-water', waterMl: 20, dilutionPercent: 20 }, { ...rowSchema, mode: choice('Water input', ['added-water', 'target-dilution']), waterMl: { ...num('Added water (mL)', 0, 10000), showWhen: { field: 'mode', equals: 'added-water' } }, dilutionPercent: { ...num('Dilution (% of initial volume)', 0, 1000), showWhen: { field: 'mode', equals: 'target-dilution' } } }, (p, ctx) => {
  const rows = parsePlanningRows(s(p, 'rowsText'), 'cocktail', s(p, 'delimiter'), p.hasHeader === true, 4, ctx.signal); const initial = rows.reduce((a, r) => a + r.first, 0);
  if (!initial) invalid('volume', 'Initial volume must be greater than zero.');
  const ethanol = rows.reduce((a, r) => a + r.first * r.second / 100, 0); const added = p.mode === 'added-water' ? n(p, 'waterMl', 10000) : initial * n(p, 'dilutionPercent', 1000) / 100;
  if (added > 10000) invalid('water', 'Derived added water exceeds 10000 mL.');
  return { initialMl: initial, ethanolMl: ethanol, addedWaterMl: added, finalMl: initial + added, finalAbvPercent: 100 * ethanol / (initial + added), dilutionPercent: 100 * added / initial, waterFractionOfFinal: added / (initial + added), note: 'Measured dilution calculation; stirring time does not determine melt water.' };
});

const pool = utility('pool-volume-calculator', 'Pool Volume Calculator', 'Estimate rectangular or oval pool volume, water mass and fill time.', { shape: 'rectangle', lengthM: 8, widthM: 4, shallowM: 1, deepM: 2, includeFlow: true, flowLPerMinute: 20 }, { shape: choice('Shape', ['rectangle', 'oval']), lengthM: num('Length (m)', 0, 1000), widthM: num('Width (m)', 0, 1000), shallowM: num('Shallow depth (m)', 0, 100), deepM: num('Deep depth (m)', 0, 100), includeFlow: bool('Calculate fill time'), flowLPerMinute: { ...num('Flow (L/min)', 0, 100000), showWhen: { field: 'includeFlow', equals: true } } }, p => {
  const averageDepthM = (positive(p, 'shallowM', 100) + positive(p, 'deepM', 100)) / 2; const liters = positive(p, 'lengthM', 1000) * positive(p, 'widthM', 1000) * averageDepthM * (p.shape === 'oval' ? Math.PI / 4 : 1) * 1000;
  return { liters, cubicMeters: liters / 1000, usGallons: liters / GALLON_L, approximateWaterKg: liters, averageDepthM, fillMinutes: p.includeFlow === true ? liters / positive(p, 'flowLPerMinute', 100000) : null, fillStatus: p.includeFlow === true ? 'calculated' : 'not-requested', assumption: 'Geometric approximation with average depth and approximately 1 kg per liter of water.' };
});
const aquarium = utility('aquarium-volume-calculator', 'Aquarium Volume Calculator', 'Calculate clear water and gross substrate volumes separately for a rectangular or cylindrical aquarium.', { shape: 'rectangle', lengthCm: 60, widthCm: 30, diameterCm: 40, tankHeightCm: 40, waterDepthCm: 30, substrateDepthCm: 5 }, { shape: choice('Shape', ['rectangle', 'cylinder']), lengthCm: { ...num('Length (cm)', 0, 1000), showWhen: { field: 'shape', equals: 'rectangle' } }, widthCm: { ...num('Width (cm)', 0, 1000), showWhen: { field: 'shape', equals: 'rectangle' } }, diameterCm: { ...num('Diameter (cm)', 0, 1000), showWhen: { field: 'shape', equals: 'cylinder' } }, tankHeightCm: num('Tank height (cm)', 0, 1000), waterDepthCm: num('Clear water depth (cm)', 0, 1000), substrateDepthCm: num('Substrate depth (cm)', 0, 1000) }, p => {
  const area = p.shape === 'rectangle' ? positive(p, 'lengthCm', 1000) * positive(p, 'widthCm', 1000) : Math.PI * (positive(p, 'diameterCm', 1000) / 2) ** 2; const water = positive(p, 'waterDepthCm', 1000); const substrate = n(p, 'substrateDepthCm', 1000);
  if (water + substrate > positive(p, 'tankHeightCm', 1000)) invalid('depth', 'Water plus substrate exceeds tank height.');
  return { waterLiters: area * water / 1000, substrateGrossLiters: area * substrate / 1000, note: 'Clear water depth excludes substrate; substrate is not subtracted again. Decoration displacement is not included.' };
});
const coffee = utility('coffee-ratio-calculator', 'Coffee Ratio Calculator', 'Calculate coffee or water mass from a configurable brew ratio.', { mode: 'coffee-to-water', coffeeG: 20, waterG: 320, ratio: 16 }, { mode: choice('Calculate', ['coffee-to-water', 'water-to-coffee']), coffeeG: { ...num('Coffee (g)', 0, 100000), showWhen: { field: 'mode', equals: 'coffee-to-water' } }, waterG: { ...num('Water (g)', 0, 100000), showWhen: { field: 'mode', equals: 'water-to-coffee' } }, ratio: num('Water grams per coffee gram', 1, 30) }, p => {
  const ratio = n(p, 'ratio', 30, 1); const coffeeG = p.mode === 'coffee-to-water' ? positive(p, 'coffeeG', 100000) : positive(p, 'waterG', 100000) / ratio;
  return { coffeeG, waterG: coffeeG * ratio, ratio, note: 'Mass ratio; no density conversion or brewing quality guarantee.' };
});
const rice = utility('rice-water-ratio-calculator', 'Rice Water Ratio Calculator', 'Calculate dry rice and water volumes using named manufacturer stove examples or your own ratio.', { preset: 'mahatma-white-stove', unit: 'US-cup', dryVolume: 1, customRatio: 2, customCookMinutes: 20, customRestMinutes: 5 }, { preset: choice('Recipe example', ['mahatma-white-stove', 'mahatma-jasmine-stove', 'custom']), unit: choice('Volume unit', ['US-cup', 'mL']), dryVolume: num('Dry rice volume', 0, 23659), customRatio: { ...num('Water per dry rice volume', 0, 10), showWhen: { field: 'preset', equals: 'custom' } }, customCookMinutes: { ...num('Cook minutes', 0, 240), showWhen: { field: 'preset', equals: 'custom' } }, customRestMinutes: { ...num('Rest minutes', 0, 240), showWhen: { field: 'preset', equals: 'custom' } } }, p => {
  const dry = positive(p, 'dryVolume', 23659); const cups = p.unit === 'US-cup' ? dry : dry / 236.5882365;
  if (cups > 100) invalid('dryVolume', 'Maximum is 100 US cups equivalent.');
  const custom = p.preset === 'custom'; const jasmine = p.preset === 'mahatma-jasmine-stove'; const ratio = custom ? positive(p, 'customRatio', 10) : jasmine ? 1.5 : 2;
  return { dryVolume: dry, waterVolume: dry * ratio, unit: s(p, 'unit'), ratio, cookMinutes: custom ? n(p, 'customCookMinutes', 240) : jasmine ? 15 : 20, restMinutes: custom ? n(p, 'customRestMinutes', 240) : null, source: custom ? 'User supplied; follow your rice and cooker instructions.' : jasmine ? 'https://mahatmarice.com/products/jasmine-white-rice/' : 'https://mahatmarice.com/products/white-rice/', note: 'Volume only. Stove examples do not transfer automatically to pressure cookers.' + (custom ? '' : ' The cited manufacturer stove example does not specify a rest time.') };
});
async function finishRange(start: string, minMinutes: number, maxMinutes: number): Promise<UtilityResult> {
  if (!start) return { earliestFinish: null, latestFinish: null, finishStatus: 'no-start-time' };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(start) || /:60(?:[.Z+-])/.test(start)) invalid('start', 'Use a full RFC3339 timestamp with seconds and an offset.');
  const { Temporal } = await import('@js-temporal/polyfill'); const instant = temporalInput('start', 'Use a valid RFC3339 instant.', () => Temporal.Instant.from(start));
  return { earliestFinish: instant.add({ milliseconds: Math.round(minMinutes * 60000) }).toString(), latestFinish: instant.add({ milliseconds: Math.round(maxMinutes * 60000) }).toString(), finishStatus: 'elapsed-instant-estimate' };
}
const thaw = utility('turkey-thaw-time-calculator', 'Turkey Thaw Time Calculator', 'Estimate refrigerator or cold-water thawing time with USDA handling instructions.', { weight: 12, unit: 'lb', method: 'fridge', start: '' }, { weight: num('Turkey weight', 0, 24), unit: choice('Weight unit', ['lb', 'kg']), method: choice('Thaw method', ['fridge', 'cold-water']), start: text('Optional start timestamp (RFC3339)', 40) }, async p => {
  const lb = positive(p, 'weight', 24) / (p.unit === 'kg' ? LB_KG : 1); if (lb < 4 || lb > 24) invalid('weight', 'Supported turkey weights: 4–24 lb.');
  const fridge = p.method === 'fridge'; const minHours = fridge ? lb / 5 * 24 : lb * 0.5; const maxHours = fridge ? lb / 4 * 24 : minHours;
  return { weightLb: lb, minHours, maxHours, minDays: minHours / 24, maxDays: maxHours / 24, instructions: fridge ? 'Refrigerate at 40°F / 4.4°C or below.' : 'Use a leakproof bag in cold water; change water every 30 minutes and cook immediately after thawing.', source: 'https://www.fsis.usda.gov/food-safety/safe-food-handling-and-preparation/poultry/turkey-basics-safe-thawing', ...await finishRange(s(p, 'start'), minHours * 60, maxHours * 60) };
});
export function cookingBand(cut: string, lb: number) {
  if (!Number.isFinite(lb)) invalid('weight', 'Weight must be finite.');
  const rows: Record<string, [number, number, number, number, number, boolean]> = { 'beef-rib-bone-in': [4, 6, 325, 23, 25, true], 'beef-rib-boneless': [4, 6, 325, 28, 33, true], 'beef-round-rump': [2.5, 4, 325, 30, 35, true], 'beef-tenderloin': [4, 6, 425, 45, 60, false] };
  const beef = rows[cut];
  if (beef) { if (lb < beef[0] || lb > beef[1]) invalid('weight', 'Weight is outside the cited cut band.'); return { ovenF: beef[2], minMinutes: beef[3] * (beef[5] ? lb : 1), maxMinutes: beef[4] * (beef[5] ? lb : 1), internalF: 145, restMinutes: 3, band: `${beef[0]}–${beef[1]} lb`, timingBasis: beef[5] ? 'minutes per pound' : 'total minutes' }; }
  if (cut === 'chicken-whole-unstuffed') {
    if (!((lb >= 3 && lb <= 4) || (lb >= 5 && lb <= 7))) invalid('weight', 'Chicken bands are 3–4 or 5–7 lb.');
    return { ovenF: 350, minMinutes: lb <= 4 ? 75 : 120, maxMinutes: lb <= 4 ? 90 : 135, internalF: 165, restMinutes: 0, band: lb <= 4 ? '3–4 lb' : '5–7 lb', timingBasis: 'total minutes' };
  }
  if (cut !== 'turkey-whole-unstuffed' || lb < 8 || lb > 24) invalid('cut', 'Unsupported cut or weight band.');
  const band = lb < 12 ? [8, 12, 165, 180] : lb < 14 ? [12, 14, 180, 225] : lb < 18 ? [14, 18, 225, 255] : lb < 20 ? [18, 20, 255, 270] : [20, 24, 270, 300];
  return { ovenF: 325, minMinutes: band[2]!, maxMinutes: band[3]!, internalF: 165, restMinutes: 0, band: `${band[0]}–${band[1]} lb (heavier band at shared edges)`, timingBasis: 'total minutes' };
}
const cooking = utility('meat-cooking-time-calculator', 'Meat Cooking Time Calculator', 'Use published USDA roast weight bands, oven settings and safe internal temperatures.', { cut: 'beef-rib-bone-in', weight: 5, unit: 'lb', start: '' }, { cut: choice('Supported roast', ['beef-rib-bone-in', 'beef-rib-boneless', 'beef-round-rump', 'beef-tenderloin', 'chicken-whole-unstuffed', 'turkey-whole-unstuffed']), weight: num('Weight', 0, 24), unit: choice('Weight unit', ['lb', 'kg']), start: text('Optional start timestamp (RFC3339)', 40) }, async p => {
  const lb = positive(p, 'weight', 24) / (p.unit === 'kg' ? LB_KG : 1); const band = cookingBand(s(p, 'cut'), lb);
  return { weightLb: lb, ...band, ovenC: (band.ovenF - 32) * 5 / 9, internalC: (band.internalF - 32) * 5 / 9, restNote: band.restMinutes ? 'Rest at least 3 minutes.' : 'No minimum rest in cited chart.', safety: 'Time is an estimate. Verify the required internal temperature with a food thermometer.', source: 'https://www.foodsafety.gov/food-safety-charts/meat-poultry-charts', temperatureSource: 'https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures', ...await finishRange(s(p, 'start'), band.minMinutes, band.maxMinutes) };
});
const pizza = utility('pizza-dough-calculator', 'Pizza Dough Calculator', 'Calculate dough ingredient masses from ball count, ball mass and baker percentages.', { count: 4, ballG: 250, hydrationPercent: 65, saltPercent: 2, yeastPercent: 0.2, oilPercent: 0 }, { count: num('Dough balls', 1, 100, true), ballG: num('Ball mass (g)', 50, 2000), hydrationPercent: num('Hydration (%)', 20, 120), saltPercent: num('Salt (%)', 0, 10), yeastPercent: num('Yeast (%)', 0, 10), oilPercent: num('Oil (%)', 0, 30) }, p => {
  const mass = n(p, 'count', 100, 1, true) * n(p, 'ballG', 2000, 50); if (mass > 100000) invalid('mass', 'Maximum dough mass is 100000 g.');
  const h = n(p, 'hydrationPercent', 120, 20) / 100; const salt = n(p, 'saltPercent', 10) / 100; const yeast = n(p, 'yeastPercent', 10) / 100; const oil = n(p, 'oilPercent', 30) / 100; const flourG = mass / (1 + h + salt + yeast + oil);
  return { flourG, waterG: flourG * h, saltG: flourG * salt, yeastG: flourG * yeast, oilG: flourG * oil, totalG: mass, ballG: n(p, 'ballG', 2000, 50), note: 'Baker percentages use flour mass; fermentation time is not inferred.' };
});
const sourdough = utility('sourdough-calculator', 'Sourdough Calculator', 'Calculate added flour, water, starter and salt while including starter hydration.', { totalG: 1000, hydrationPercent: 70, saltPercent: 2, starterPercent: 20, starterHydrationPercent: 100 }, { totalG: num('Total dough mass (g)', 100, 100000), hydrationPercent: num('Total hydration (%)', 20, 200), saltPercent: num('Salt (%)', 0, 10), starterPercent: num('Starter mass (% of total flour)', 0, 100), starterHydrationPercent: num('Starter hydration (%)', 10, 300) }, p => {
  const totalG = n(p, 'totalG', 100000, 100); const h = n(p, 'hydrationPercent', 200, 20) / 100; const salt = n(p, 'saltPercent', 10) / 100; const starter = n(p, 'starterPercent', 100) / 100; const hs = n(p, 'starterHydrationPercent', 300, 10) / 100;
  const totalFlourG = totalG / (1 + h + salt); const starterG = starter * totalFlourG; const starterFlourG = starterG / (1 + hs); const starterWaterG = starterG - starterFlourG; const addedFlourG = totalFlourG - starterFlourG; const addedWaterG = h * totalFlourG - starterWaterG;
  if (addedFlourG < 0 || addedWaterG < 0) invalid('starter', 'Starter contributes more flour or water than the recipe target.');
  return { totalG, totalFlourG, totalWaterG: h * totalFlourG, starterG, starterFlourG, starterWaterG, addedFlourG, addedWaterG, saltG: salt * totalFlourG, note: 'Starter is included once in the target mass and total hydration.' };
});
const bread = utility('bread-hydration-calculator', 'Bread Hydration Calculator', 'Calculate total dough hydration including the flour and water carried by a starter.', { flourG: 500, waterG: 350, starterG: 100, starterHydrationPercent: 100, otherDryG: 10 }, { flourG: num('Added flour (g)', 0, 100000), waterG: num('Added water (g)', 0, 100000), starterG: num('Starter (g)', 0, 100000), starterHydrationPercent: num('Starter hydration (%)', 10, 300), otherDryG: num('Other dry ingredients (g)', 0, 100000) }, p => {
  const addedFlourG = positive(p, 'flourG', 100000); const addedWaterG = n(p, 'waterG', 100000); const starterG = n(p, 'starterG', 100000); const hs = n(p, 'starterHydrationPercent', 300, 10) / 100; const totalFlourG = addedFlourG + starterG / (1 + hs); const totalWaterG = addedWaterG + starterG * hs / (1 + hs); const totalG = addedFlourG + addedWaterG + starterG + n(p, 'otherDryG', 100000);
  if (totalG > 100000) invalid('total', 'Maximum total dough mass is 100000 g.');
  return { addedFlourG, addedWaterG, totalFlourG, totalWaterG, hydrationPercent: totalWaterG / totalFlourG * 100, totalG };
});
const cake = utility('cake-pan-size-converter', 'Cake Pan Size Converter', 'Scale a recipe by round or rectangular pan area and depth.', { unit: 'in', sourceShape: 'round', targetShape: 'round', sourceLength: 8, sourceWidth: 8, sourceDepth: 2, sourceCount: 1, targetLength: 9, targetWidth: 9, targetDepth: 2, targetCount: 1 }, { unit: choice('Length unit', ['in', 'cm']), sourceShape: choice('Source shape', ['round', 'rectangle']), targetShape: choice('Target shape', ['round', 'rectangle']), sourceLength: num('Source diameter or length', 0, 100), sourceWidth: { ...num('Source width', 0, 100), showWhen: { field: 'sourceShape', equals: 'rectangle' } }, sourceDepth: num('Source depth', 0, 30), sourceCount: num('Source pans', 1, 20, true), targetLength: num('Target diameter or length', 0, 100), targetWidth: { ...num('Target width', 0, 100), showWhen: { field: 'targetShape', equals: 'rectangle' } }, targetDepth: num('Target depth', 0, 30), targetCount: num('Target pans', 1, 20, true) }, p => {
  const factor = p.unit === 'in' ? 2.54 : 1;
  const length = (key: string, cap: number) => { const value = positive(p, key, cap) * factor; if (value > cap) invalid(key, `Maximum equivalent is ${cap} cm.`); return value; };
  const area = (prefix: string) => { const x = length(`${prefix}Length`, 100); return p[`${prefix}Shape`] === 'round' ? Math.PI * x * x / 4 : x * length(`${prefix}Width`, 100); };
  const areaFactor = area('target') * n(p, 'targetCount', 20, 1, true) / (area('source') * n(p, 'sourceCount', 20, 1, true));
  return { areaFactor, volumeFactor: areaFactor * length('targetDepth', 30) / length('sourceDepth', 30), note: 'Recipe geometry scaling; baking time is not predicted.' };
});
const yeast = utility('yeast-converter', 'Yeast Converter', 'Convert yeast masses using visible fresh, active-dry and instant equivalence factors.', { amount: 7, unit: 'g', from: 'active-dry', to: 'instant', equivalence: 'king-arthur', customFromFactor: 0.4, customToFactor: 0.33, includeTeaspoons: false, gramsPerTeaspoon: 3 }, { amount: num('Amount', 0, 1000), unit: choice('Mass unit', ['g', 'oz']), from: choice('From yeast', ['fresh', 'active-dry', 'instant']), to: choice('To yeast', ['fresh', 'active-dry', 'instant']), equivalence: choice('Equivalence factors', ['king-arthur', 'custom']), customFromFactor: { ...num('User/manufacturer source factor', 0, 10), showWhen: { field: 'equivalence', equals: 'custom' } }, customToFactor: { ...num('User/manufacturer target factor', 0, 10), showWhen: { field: 'equivalence', equals: 'custom' } }, includeTeaspoons: bool('Also calculate teaspoons'), gramsPerTeaspoon: { ...num('User/manufacturer grams per teaspoon of target yeast', 0, 100), showWhen: { field: 'includeTeaspoons', equals: true } } }, p => {
  const factors: Record<string, number> = { fresh: 1, 'active-dry': 0.4, instant: 0.33 }; const inputG = positive(p, 'amount', 1000) * (p.unit === 'oz' ? OZ_G : 1); if (inputG > 1000) invalid('amount', 'Maximum is 1000 g equivalent.');
  const fromFactor = p.equivalence === 'custom' ? positive(p, 'customFromFactor', 10) : factors[s(p, 'from')]!; const toFactor = p.equivalence === 'custom' ? positive(p, 'customToFactor', 10) : factors[s(p, 'to')]!; const resultG = inputG / fromFactor * toFactor;
  return { inputG, resultG, resultOz: resultG / OZ_G, teaspoons: p.includeTeaspoons === true ? resultG / positive(p, 'gramsPerTeaspoon', 100) : null, teaspoonStatus: p.includeTeaspoons === true ? 'user-density' : 'not-requested', fromFactor, toFactor, factors, note: 'General fresh-based factors or explicit user factors; manufacturer instructions take precedence.', source: p.equivalence === 'custom' ? 'User/manufacturer supplied factors' : 'https://www.kingarthurbaking.com/pro/reference/yeast' };
});
const fabric = utility('sewing-fabric-yardage-calculator', 'Sewing Fabric Yardage Calculator', 'Estimate repeated rectangular pieces in a fabric roll with seam allowance and waste.', { pieceWidthCm: 20, pieceHeightCm: 30, count: 12, rollWidthCm: 140, rotate: true, allowanceCm: 1, wastePercent: 10 }, { pieceWidthCm: num('Piece width (cm)', 0, 10000), pieceHeightCm: num('Piece height (cm)', 0, 10000), count: num('Pieces', 1, 10000, true), rollWidthCm: num('Roll width (cm)', 0, 10000), rotate: bool('Allow rotation'), allowanceCm: num('Allowance on each edge (cm)', 0, 20), wastePercent: num('Waste (%)', 0, 100) }, p => {
  const width = positive(p, 'pieceWidthCm', 10000) + 2 * n(p, 'allowanceCm', 20); const height = positive(p, 'pieceHeightCm', 10000) + 2 * n(p, 'allowanceCm', 20); const roll = positive(p, 'rollWidthCm', 10000); const count = n(p, 'count', 10000, 1, true);
  const options = [[width, height, false] as const, ...(p.rotate === true ? [[height, width, true] as const] : [])].map(([w, h, rotated]) => ({ across: Math.floor(roll / w), height: h, rotated })).filter(o => o.across > 0).map(o => ({ ...o, rows: Math.ceil(count / o.across), lengthCm: Math.ceil(count / o.across) * o.height }));
  if (!options.length) invalid('rollWidthCm', 'Neither permitted orientation fits the roll.');
  const best = options.reduce((a, b) => b.lengthCm < a.lengthCm ? b : a); const finalLengthCm = best.lengthCm * (1 + n(p, 'wastePercent', 100) / 100);
  return { piecesAcross: best.across, rows: best.rows, rotated: best.rotated, baseLengthCm: best.lengthCm, finalLengthCm, yards: finalLengthCm / 91.44, note: 'Repeated rectangular pieces in a fixed orientation; not mixed nesting or grain matching.' };
});
const shipping = utility('shipping-dimensional-weight-calculator', 'Shipping Dimensional Weight Calculator', 'Calculate UPS daily/retail or custom dimensional weight with explicit units and rounding.', { length: 12, width: 12, height: 12, mass: 10, inputUnits: 'in-lb', mode: 'ups-daily', customBasis: 'in-lb', customDivisor: 139, customRounding: 'none' }, { length: num('Length', 0, 10000), width: num('Width', 0, 10000), height: num('Height', 0, 10000), mass: num('Actual mass', 0, 220463), inputUnits: choice('Input units', ['in-lb', 'cm-kg']), mode: choice('Rule', ['ups-daily', 'ups-retail', 'custom']), customBasis: { ...choice('Custom divisor basis', ['in-lb', 'cm-kg']), showWhen: { field: 'mode', equals: 'custom' } }, customDivisor: { ...num('Custom dimensional divisor', 0, 100000), showWhen: { field: 'mode', equals: 'custom' } }, customRounding: { ...choice('Custom axis rounding', ['none', 'nearest-half-up']), showWhen: { field: 'mode', equals: 'custom' } } }, p => {
  const inputMetric = p.inputUnits === 'cm-kg'; const cm = ['length', 'width', 'height'].map(k => positive(p, k, 10000) * (inputMetric ? 1 : 2.54)); if (cm.some(v => v > 10000)) invalid('dimensions', 'Axes exceed 10000 cm equivalent.');
  const kg = n(p, 'mass', 220463) * (inputMetric ? 1 : LB_KG); if (kg > 100000) invalid('mass', 'Mass exceeds 100000 kg equivalent.');
  const custom = p.mode === 'custom'; const metric = custom && p.customBasis === 'cm-kg'; const rawAxes = cm.map(v => metric ? v : v / 2.54); const actual = metric ? kg : kg / LB_KG;
  const rounding = custom ? s(p, 'customRounding') : 'nearest-half-up'; const axes = rawAxes.map(v => rounding === 'nearest-half-up' ? Math.floor(v + 0.5) : v); if (axes.some(v => !v)) invalid('dimensions', 'A rounded dimension is zero.');
  const divisor = custom ? positive(p, 'customDivisor', 100000) : p.mode === 'ups-retail' ? 166 : 139; const dimensional = axes.reduce((a, v) => a * v, 1) / divisor; const billed = Math.max(Math.ceil(actual), Math.ceil(dimensional));
  return { basis: metric ? 'cm³/kg' : 'in³/lb', axes, divisor, rounding, rawActualWeight: actual, dimensionalWeight: dimensional, roundedActualWeight: Math.ceil(actual), roundedDimensionalWeight: Math.ceil(dimensional), billableWeight: billed, billableKg: metric ? billed : billed * LB_KG, equivalentUnroundedCmKgDivisor: metric ? divisor : divisor * 16.387064 / LB_KG, note: 'Estimate under the selected rule; service tariffs and actual carrier charges may differ.', source: 'https://www.ups.com/us/en/support/shipping-support/shipping-dimensions-weight' };
});
const pallet = utility('pallet-loading-calculator', 'Pallet Loading Calculator', 'Estimate carton capacity using six fixed orientations, height and gross mass limits.', { palletLengthCm: 120, palletWidthCm: 100, cartonACm: 40, cartonBCm: 30, cartonCCm: 25, maxHeightCm: 150, palletHeightCm: 15, cartonKg: 5, palletKg: 20, maxGrossKg: 1000 }, { palletLengthCm: num('Pallet length (cm)', 0, 10000), palletWidthCm: num('Pallet width (cm)', 0, 10000), cartonACm: num('Carton A (cm)', 0, 10000), cartonBCm: num('Carton B (cm)', 0, 10000), cartonCCm: num('Carton C (cm)', 0, 10000), maxHeightCm: num('Maximum loaded height (cm)', 0, 10000), palletHeightCm: num('Pallet height (cm)', 0, 10000), cartonKg: num('Carton mass (kg)', 0, 1e6), palletKg: num('Pallet mass (kg)', 0, 1e6), maxGrossKg: num('Maximum gross mass (kg)', 0, 1e8) }, p => {
  const a = positive(p, 'cartonACm', 10000), b = positive(p, 'cartonBCm', 10000), c = positive(p, 'cartonCCm', 10000); const height = positive(p, 'maxHeightCm', 10000) - n(p, 'palletHeightCm', 10000); const remainingKg = n(p, 'maxGrossKg', 1e8) - n(p, 'palletKg', 1e6); const cartonKg = n(p, 'cartonKg', 1e6);
  if (height <= 0 || remainingKg < 0) invalid('limits', 'Loaded height must exceed pallet height and gross limit must cover pallet mass.');
  const options = [[a, b, c], [b, a, c], [a, c, b], [c, a, b], [b, c, a], [c, b, a]].map(([x, y, z]) => {
    const perLayer = Math.floor(positive(p, 'palletLengthCm', 10000) / x!) * Math.floor(positive(p, 'palletWidthCm', 10000) / y!); const layers = Math.floor(height / z!); const geometric = perLayer * layers; const count = cartonKg ? Math.min(geometric, Math.floor(remainingKg / cartonKg)) : geometric;
    return { x: x!, y: y!, z: z!, perLayer, layers, count };
  });
  const best = options.reduce((x, y) => y.count > x.count ? y : x);
  if (best.count <= 0 || best.count > 1e7) invalid('capacity', 'No fitting capacity, or estimated count exceeds 10 million.');
  return { cartonCount: best.count, orientationCm: [best.x, best.y, best.z], perLayer: best.perLayer, fullLayers: Math.floor(best.count / best.perLayer), partialLayerCount: best.count % best.perLayer, loadedHeightCm: n(p, 'palletHeightCm', 10000) + Math.ceil(best.count / best.perLayer) * best.z, grossKg: n(p, 'palletKg', 1e6) + best.count * cartonKg, note: 'Single orientation; no mixed packing, stability or load-strength promise.' };
});
const propane = utility('propane-usage-calculator', 'Propane Usage Calculator', 'Estimate propane energy, consumption, runtime and cost using an explicit heating value.', { ratingBtuPerHour: 40000, dutyPercent: 50, durationHours: 8, availableGallons: 5, pricePerGallon: 3, heatingBasis: 'HHV', customHeatingValue: 91420 }, { ratingBtuPerHour: num('Input rating (BTU/hour)', 0, 1e8), dutyPercent: num('Duty (%)', 0, 100), durationHours: num('Duration (hours)', 0, 1e5), availableGallons: num('Available US gallons', 0, 1e6), pricePerGallon: num('Price per US gallon', 0, 1e9), heatingBasis: choice('Heating value', ['HHV', 'LHV', 'custom']), customHeatingValue: { ...num('Custom BTU per US gallon', 0, 1e8), showWhen: { field: 'heatingBasis', equals: 'custom' } } }, p => {
  const rating = positive(p, 'ratingBtuPerHour', 1e8); const duty = positive(p, 'dutyPercent', 100) / 100; const heatingValue = p.heatingBasis === 'custom' ? positive(p, 'customHeatingValue', 1e8) : p.heatingBasis === 'HHV' ? 91420 : 84250; const energyBtu = rating * duty * n(p, 'durationHours', 1e5); const gallons = energyBtu / heatingValue;
  return { energyBtu, usGallons: gallons, runtimeHours: n(p, 'availableGallons', 1e6) * heatingValue / (rating * duty), cost: gallons * n(p, 'pricePerGallon', 1e9), heatingValueBtuPerGallon: heatingValue, note: 'Input burner energy estimate; useful delivered heat and safe cylinder filling are not inferred.', source: 'https://afdc.energy.gov/fuels/properties' };
});

function boundedLabel(value: unknown, max = 120): string {
  if (typeof value !== 'string' || [...value].length > max || [...value].some(char => char.codePointAt(0)! < 32 || char.codePointAt(0) === 127) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) invalid('label', 'Use bounded text without control characters or invalid Unicode.');
  return value;
}
export async function validateContractParticulars(p: UtilityParams): Promise<void> {
  for (const key of ['photographer', 'client']) if (!boundedLabel(s(p, key)).trim()) invalid(key, 'Required.');
  boundedLabel(s(p, 'location'));
  for (const [key, limit] of [['project', 2000], ['deliverables', 4000], ['usageTerms', 4000], ['cancellationTerms', 4000]] as const) if ([...s(p, key)].length > limit) invalid(key, `Maximum ${limit} characters.`);
  if (!s(p, 'project').trim()) invalid('project', 'Required.');
  if (!/^[A-Za-z]{3}$/.test(s(p, 'currency'))) invalid('currency', 'Use three ASCII letters.');
  if (n(p, 'deposit', 1e9) > n(p, 'fee', 1e9)) invalid('deposit', 'Deposit exceeds fee.');
  await temporalDate(s(p, 'date')); await temporalDate(s(p, 'deliveryDate'), 'deliveryDate');
  n(p, 'hours', 168);
  if (encoder.encode(JSON.stringify(p)).length > 102400) invalid('draft', 'Particulars exceed 100 KiB.');
}
const contract = utility('photography-contract-generator', 'Photography Contract Generator', 'Create an original editable plain-text photography agreement draft from your particulars and terms.', { photographer: null, client: null, project: null, date: '2026-01-01', location: '', fee: 0, deposit: 0, currency: 'USD', hours: 2, deliverables: '', deliveryDate: '2026-01-08', usageTerms: '', cancellationTerms: '' }, { photographer: { ...text('Photographer', 240), minLength: 1 }, client: { ...text('Client', 240), minLength: 1 }, project: { ...text('Project', 4000, true), minLength: 1 }, date: text('Session date', 10), location: text('Location', 240), fee: num('Fee', 0, 1e9), deposit: num('Deposit', 0, 1e9), currency: text('Currency (three letters)', 3), hours: num('Coverage hours', 0, 168), deliverables: text('Deliverables', 8000, true), deliveryDate: text('Delivery date', 10), usageTerms: text('Usage terms', 8000, true), cancellationTerms: text('Cancellation terms', 8000, true) }, async p => {
  await validateContractParticulars(p);
  const draft = `PHOTOGRAPHY AGREEMENT DRAFT\nDraft for review; add applicable terms before signing.\n\nPhotographer: ${s(p, 'photographer')}\nClient: ${s(p, 'client')}\nProject: ${s(p, 'project')}\nSession date: ${s(p, 'date')}\nLocation: ${s(p, 'location')}\nCoverage hours: ${n(p, 'hours', 168)}\nFee: ${n(p, 'fee', 1e9)} ${s(p, 'currency').toUpperCase()}\nDeposit: ${n(p, 'deposit', 1e9)} ${s(p, 'currency').toUpperCase()}\nBalance: ${n(p, 'fee', 1e9) - n(p, 'deposit', 1e9)} ${s(p, 'currency').toUpperCase()}\n\nDeliverables:\n${s(p, 'deliverables')}\nDelivery date: ${s(p, 'deliveryDate')}\n\nUsage terms:\n${s(p, 'usageTerms')}\n\nCancellation terms:\n${s(p, 'cancellationTerms')}\n\nAdditional agreed terms:\n\nPhotographer signature: __________________ Date: __________\nClient signature: ________________________ Date: __________\n\nThis editable template does not determine legal enforceability, copyright assignment, or model-release rights.`;
  return { draft, status: 'draft-for-review' };
});

export interface StopwatchSnapshot { version: 1; kind: 'stopwatch'; state: 'running' | 'paused'; elapsedMs: number; laps: { totalMs: number; deltaMs: number }[] }
export interface CountdownSnapshot { version: 1; kind: 'countdown'; state: 'running' | 'paused' | 'done'; durationMs: number; elapsedMs: number }
export interface SeatingPlan { version: 1; kind: 'seating'; guests: { id: string; name: string }[]; tables: { id: string; name: string; capacity: number }[]; assignments: { guestId: string; tableId: string }[] }
export type PlanningSnapshot = StopwatchSnapshot | CountdownSnapshot | SeatingPlan;
function exact(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid('snapshot', 'Expected a plain record.');
  const record = value as Record<string, unknown>; const actual = Object.keys(record);
  if (actual.length !== keys.length || actual.some(key => !keys.includes(key))) invalid('snapshot', 'Missing or unexpected fields.');
  return record;
}
function snapshotNumber(value: unknown, max: number, min = 0, integer = false): number { return n({ value }, 'value', max, min, integer); }
function snapshotBudget(value: unknown) {
  let leaves = 0;
  function visit(current: unknown, depth: number) {
    if (depth > 10) invalid('snapshot', 'Nesting exceeds 10 levels.');
    if (current && typeof current === 'object') {
      if (!Array.isArray(current) && Object.getPrototypeOf(current) !== Object.prototype) invalid('snapshot', 'Expected JSON records.');
      for (const [key, child] of Object.entries(current)) { if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid('snapshot', 'Forbidden key.'); visit(child, depth + 1); }
    } else { if (++leaves > 10000 || current === undefined || typeof current === 'number' && !Number.isFinite(current)) invalid('snapshot', 'Invalid or excessive scalar values.'); }
  }
  visit(value, 0);
}
export function validatePlanningSnapshot(value: unknown, expectedKind?: PlanningSnapshot['kind']): PlanningSnapshot {
  snapshotBudget(value);
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (expectedKind && kind !== expectedKind) invalid('snapshot', 'Wrong session kind.');
  if (kind === 'stopwatch') {
    const p = exact(value, ['version', 'kind', 'state', 'elapsedMs', 'laps']);
    if (p.version !== 1 || typeof p.state !== 'string' || !['running', 'paused'].includes(p.state) || !Array.isArray(p.laps) || p.laps.length > 200) invalid('snapshot', 'Invalid stopwatch session.');
    const elapsedMs = snapshotNumber(p.elapsedMs, 604800000); let previous = 0;
    const laps = p.laps.map(lap => { const row = exact(lap, ['totalMs', 'deltaMs']); const totalMs = snapshotNumber(row.totalMs, elapsedMs); const deltaMs = snapshotNumber(row.deltaMs, elapsedMs); if (totalMs < previous || Math.abs(totalMs - previous - deltaMs) > 1e-6) invalid('laps', 'Lap totals and deltas disagree.'); previous = totalMs; return { totalMs, deltaMs }; });
    return { version: 1, kind, state: p.state as 'running' | 'paused', elapsedMs, laps };
  }
  if (kind === 'countdown') {
    const p = exact(value, ['version', 'kind', 'state', 'durationMs', 'elapsedMs']);
    if (p.version !== 1 || typeof p.state !== 'string' || !['running', 'paused', 'done'].includes(p.state)) invalid('snapshot', 'Invalid countdown session.');
    const durationMs = snapshotNumber(p.durationMs, 86400000, 1000); const elapsedMs = snapshotNumber(p.elapsedMs, durationMs);
    if ((p.state === 'done') !== (elapsedMs === durationMs)) invalid('state', 'Done state must match zero remaining time.');
    return { version: 1, kind, state: p.state as CountdownSnapshot['state'], durationMs, elapsedMs };
  }
  if (kind !== 'seating') invalid('kind', 'Unsupported session kind.');
  const p = exact(value, ['version', 'kind', 'guests', 'tables', 'assignments']);
  if (p.version !== 1 || !Array.isArray(p.guests) || !Array.isArray(p.tables) || !Array.isArray(p.assignments) || p.guests.length > 500 || p.tables.length > 100 || p.assignments.length > 500) invalid('snapshot', 'Seating plan exceeds guest/table/assignment limits.');
  const ids = new Set<string>();
  const id = (value: unknown) => { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,36}$/.test(value) || ['__proto__', 'constructor', 'prototype'].includes(value) || ids.has(value)) invalid('id', 'IDs must be valid and unique across guests and tables.'); ids.add(value); return value; };
  const guests = p.guests.map(row => { const r = exact(row, ['id', 'name']); return { id: id(r.id), name: boundedLabel(r.name) }; });
  const tables = p.tables.map(row => { const r = exact(row, ['id', 'name', 'capacity']); return { id: id(r.id), name: boundedLabel(r.name), capacity: snapshotNumber(r.capacity, 100, 1, true) }; });
  const guestIds = new Set(guests.map(g => g.id)); const tableIds = new Set(tables.map(t => t.id)); const assigned = new Set<string>(); const counts = new Map<string, number>();
  const assignments = p.assignments.map(row => { const r = exact(row, ['guestId', 'tableId']); if (typeof r.guestId !== 'string' || typeof r.tableId !== 'string' || !guestIds.has(r.guestId) || !tableIds.has(r.tableId) || assigned.has(r.guestId)) invalid('assignment', 'Assignments require existing guest/table references and one table per guest.'); assigned.add(r.guestId); counts.set(r.tableId, (counts.get(r.tableId) ?? 0) + 1); return { guestId: r.guestId, tableId: r.tableId }; });
  if (tables.some(t => (counts.get(t.id) ?? 0) > t.capacity)) invalid('capacity', 'An assigned table exceeds capacity.');
  const result: SeatingPlan = { version: 1, kind, guests, tables, assignments };
  if (encoder.encode(JSON.stringify(result)).length > 1048576) invalid('snapshot', 'Seating plan exceeds 1 MiB.');
  return result;
}
export function safeCsvCell(value: string | number): string {
  let raw = String(value);
  if (typeof value === 'string' && (/^\s*[=+\-@]/u.test(raw) || /^[\t\r\n]/.test(raw))) raw = `'${raw}`;
  return `"${raw.replace(/"/g, '""')}"`;
}
export function seatingCsv(plan: SeatingPlan): string {
  const validated = validatePlanningSnapshot(plan, 'seating') as SeatingPlan; const assignments = new Map(validated.assignments.map(a => [a.guestId, a.tableId])); const tables = new Map(validated.tables.map(t => [t.id, t.name]));
  return [['guestId', 'guest', 'tableId', 'table'], ...validated.guests.map(g => { const tableId = assignments.get(g.id) ?? ''; return [g.id, g.name, tableId, tables.get(tableId) ?? 'Unassigned']; })].map(row => row.map(safeCsvCell).join(',')).join('\r\n');
}
function sessionTool(kind: PlanningSnapshot['kind'], id: string, name: string, mime: string, fixture: string): ToolModule<UtilityParams> {
  return { id, slug: id, name, description: kind === 'seating' ? 'Build, edit, print and export a local seating plan with guest assignments and table capacities.' : kind === 'stopwatch' ? 'Time a live browser stopwatch with pause, resume, laps and session recovery.' : 'Run a live browser countdown with pause, resume and an optional user-enabled alert.', category: 'planning', keywords: [id, kind, 'local'], input: { accept: ['application/json'], min: 1, max: 1, sizeLimit: kind === 'seating' ? 1048576 : 102400 }, output: { mime, multiple: false }, surfaces: ['web'], interactive: true, batchable: false, cost: 'free', memoryEstimate: 'low', defaults: {}, paramSchema: {}, async run(inputs, params, ctx) {
    cancelled(ctx.signal); if (Object.keys(params).length || inputs.length !== 1 || inputs[0]!.size > (kind === 'seating' ? 1048576 : 102400)) invalid('input', 'Supply one bounded JSON session and no parameters.');
    const raw = await inputs[0]!.text(); cancelled(ctx.signal); if (encoder.encode(raw).length > (kind === 'seating' ? 1048576 : 102400)) invalid('input', 'Session exceeds byte limit.');
    const snapshot = validatePlanningSnapshot(JSON.parse(raw) as unknown, kind); let output: string;
    if (snapshot.kind === 'seating') output = seatingCsv(snapshot);
    else if (snapshot.kind === 'countdown') output = JSON.stringify(snapshot, null, 2);
    else output = [['rowType', 'lap', 'totalMs', 'deltaMs', 'elapsedMs', 'state'], ['summary', '', '', '', snapshot.elapsedMs, snapshot.state], ...snapshot.laps.map((lap, index) => ['lap', index + 1, lap.totalMs, lap.deltaMs, '', snapshot.state])].map(row => row.map(safeCsvCell).join(',')).join('\r\n');
    cancelled(ctx.signal); ctx.onProgress({ stage: 'done', percent: 100 }); return [new Blob([output], { type: mime })];
  }, __testFixtures: { valid: [fixture], weird: [], expectedOutputMime: [mime] } };
}
export const stopwatchTool = sessionTool('stopwatch', 'stopwatch', 'Stopwatch', 'text/csv', 'test/fixtures/planning-stopwatch-session.json');
export const countdownTool = sessionTool('countdown', 'countdown-timer', 'Countdown Timer', 'application/json', 'test/fixtures/planning-countdown-session.json');
export const seatingTool = sessionTool('seating', 'wedding-seating-chart-builder', 'Wedding Seating Chart Builder', 'text/csv', 'test/fixtures/planning-seating-plan.json');
export const planningTools: ToolModule<UtilityParams>[] = [bmi, age, random, timezone, stopwatchTool, countdownTool, calorie, gpa, grade, dice, coin, pool, aquarium, coffee, rice, thaw, cooking, pizza, sourdough, bread, cake, yeast, fabric, seatingTool, contract, shipping, pallet, propane, cocktail];
