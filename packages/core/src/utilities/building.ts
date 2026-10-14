import type { ParamFieldSchema, ToolCategory, ToolModule, ToolRunContext } from '../types.js';
import {
  cloneUtilityJson,
  createUtility,
  numberParam,
  stringParam,
  UtilityInputError,
  validateUtilityParams,
  type UtilityParams,
  type UtilityResult,
} from './common.js';

export const BUILDING_UNITS = {
  length: 'metres unless field suffix specifies otherwise',
  area: 'square metres',
  volume: 'cubic metres',
  mass: 'kilograms',
  cost: 'entered currency units; rounded once to hundredths',
};
type Spec = readonly [unknown, ParamFieldSchema];
export const buildingNumber = (value: number, min = 0, max = 10000, integer = false): Spec => [
  value,
  { type: 'number', label: '', min, max, ...(integer ? { step: 1 } : {}) },
];
export const buildingChoice = (value: string, values: string[]): Spec => [
  value,
  { type: 'enum', label: '', options: values.map((value) => ({ value, label: value })) },
];
const boolean = (value: boolean): Spec => [value, { type: 'boolean', label: '' }];
const string = (value: string, maxLength = 120): Spec => [
  value,
  { type: 'string', label: '', maxLength },
];
export const buildingRows = (value: unknown): Spec => [value, { type: 'json', label: '' }];
const hidden = (spec: Spec, field: string, equals: string): Spec => [
  spec[0],
  { ...spec[1], showWhen: { field, equals } },
];
export const buildingN = (params: UtilityParams, key: string): number => numberParam(params, key);
export function buildingError(
  field: string,
  message: string,
  code: 'bounds' | 'budget' = 'bounds',
): never {
  throw new UtilityInputError(field, code, message);
}
export function buildingCount(value: number, field: string): number {
  if (!Number.isFinite(value) || !Number.isSafeInteger(value) || value < 0 || value > 1000000)
    buildingError(
      `$.result.${field}`,
      'Count exceeds one million or is not a nonnegative safe integer.',
      'budget',
    );
  return value;
}
export function purchaseCeiling(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0)
    buildingError(`$.result.${field}`, 'Invalid purchase quantity.');
  const nearest = Math.round(value);
  const result =
    nearest >= 1 && Math.abs(value - nearest) <= 8 * Number.EPSILON * Math.max(1, Math.abs(value))
      ? nearest
      : Math.ceil(value);
  return buildingCount(result, field);
}
function fullStripFloor(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0)
    buildingError(`$.result.${field}`, 'Invalid full-strip quantity.');
  const nearest = Math.round(value);
  return buildingCount(
    nearest >= 1 && Math.abs(value - nearest) <= 8 * Number.EPSILON * Math.max(1, Math.abs(value))
      ? nearest
      : Math.floor(value),
    field,
  );
}
export function buildingResult(
  result: UtilityResult,
  assumptions: string[],
  max = Number.POSITIVE_INFINITY,
  units: Record<string, string> = BUILDING_UNITS,
): UtilityResult {
  const inspect = (value: unknown, path: string): void => {
    if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > max))
      buildingError(path, 'Derived value is nonfinite or exceeds the output bound.');
    if (Array.isArray(value)) value.forEach((child, i) => inspect(child, `${path}[${i}]`));
    else if (value && typeof value === 'object')
      for (const [key, child] of Object.entries(value)) inspect(child, `${path}.${key}`);
  };
  inspect(result, '$.result');
  return { ...result, units, assumptions };
}
export function buildingSpecs(specs: Record<string, Spec>) {
  const defaults: UtilityParams = {};
  const paramSchema: Record<string, ParamFieldSchema> = {};
  for (const [key, [value, schema]] of Object.entries(specs)) {
    defaults[key] = value;
    paramSchema[key] = {
      ...schema,
      label: key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
    };
  }
  return { defaults, paramSchema };
}
export function buildingUtility(
  id: string,
  name: string,
  description: string,
  specs: Record<string, Spec>,
  calculate: (p: UtilityParams, ctx: ToolRunContext) => UtilityResult,
  assumptions: string[],
  category: ToolCategory = 'building',
  resultLimit?: number,
  units?: Record<string, string>,
): ToolModule<UtilityParams> {
  return createUtility({
    id,
    name,
    description,
    ...buildingSpecs(specs),
    category,
    keywords: id.split('-'),
    calculate: (p, ctx) => buildingResult(calculate(p, ctx), assumptions, resultLimit, units),
  });
}
const N = buildingNumber;
const P = (value: number, max = 10000) => N(value, 0.000001, max);
const A = (value: number) => N(value, 0, 1000000);
const W = (value: number) => N(value, 0, 100);
const C = (value: number, min = 0, max = 1000000) => N(value, min, max, true);
const cost = (value: number) => N(value, 0, 1000000);
const money = (value: number) => Math.round(value * 100) / 100;
const waste = (p: UtilityParams) => 1 + buildingN(p, 'wastePercent') / 100;
const n = buildingN;
const tool = buildingUtility;

export interface BoardFootPiece {
  thicknessIn: number;
  widthIn: number;
  lengthFt: number;
  quantity: number;
  pricePerBoardFoot: number;
}
export interface GutterCandidate {
  name: string;
  widthM: number;
  waterDepthM: number;
}
type RowColumn =
  | { type: 'number'; min: number; max: number; integer?: boolean }
  | { type: 'string'; minLength?: number; maxLength: number };
export function validateBuildingRows(
  value: unknown,
  field: string,
  columns: Record<string, RowColumn>,
  maxRows: number,
): Record<string, string | number>[] {
  const cloned = cloneUtilityJson(value, `$.${field}`);
  if (!Array.isArray(cloned))
    throw new UtilityInputError(`$.${field}`, 'type', 'Expected an array of rows.');
  if (cloned.length > maxRows)
    throw new UtilityInputError(`$.${field}`, 'budget', `At most ${maxRows} rows.`);
  return cloned.map((row, index) => {
    const path = `$.${field}[${index}]`;
    if (!row || typeof row !== 'object' || Array.isArray(row))
      throw new UtilityInputError(path, 'type', 'Expected a plain row object.');
    for (const key of Object.keys(row))
      if (!Object.hasOwn(columns, key))
        throw new UtilityInputError(`${path}.${key}`, 'unknown', 'Unknown column.');
    const result: Record<string, string | number> = {};
    for (const [key, spec] of Object.entries(columns)) {
      if (!Object.hasOwn(row, key))
        throw new UtilityInputError(`${path}.${key}`, 'required', 'Required column.');
      const cell = row[key];
      if (typeof cell !== spec.type)
        throw new UtilityInputError(`${path}.${key}`, 'type', `Expected ${spec.type}.`);
      if (spec.type === 'number') {
        const number = cell as number;
        if (spec.integer && !Number.isInteger(number))
          throw new UtilityInputError(`${path}.${key}`, 'integer', 'Expected a whole number.');
        if (!Number.isFinite(number) || number < spec.min || number > spec.max)
          throw new UtilityInputError(
            `${path}.${key}`,
            'bounds',
            `Use ${spec.min} through ${spec.max}.`,
          );
      } else if (
        (cell as string).trim().length < (spec.minLength ?? 1) ||
        (cell as string).length > spec.maxLength
      )
        throw new UtilityInputError(
          `${path}.${key}`,
          'bounds',
          `Use nonblank text of at most ${spec.maxLength} characters.`,
        );
      result[key] = cell as string | number;
    }
    return result;
  });
}
export function validateBoardFootPieces(value: unknown): BoardFootPiece[] {
  return validateBuildingRows(
    value,
    'pieces',
    {
      thicknessIn: { type: 'number', min: 0.000001, max: 10000 },
      widthIn: { type: 'number', min: 0.000001, max: 10000 },
      lengthFt: { type: 'number', min: 0.000001, max: 10000 },
      quantity: { type: 'number', min: 0, max: 1000000, integer: true },
      pricePerBoardFoot: { type: 'number', min: 0, max: 1000000 },
    },
    100,
  ) as unknown as BoardFootPiece[];
}
export function validateGutterCandidates(value: unknown): GutterCandidate[] {
  return validateBuildingRows(
    value,
    'candidates',
    {
      name: { type: 'string', maxLength: 120 },
      widthM: { type: 'number', min: 0.000001, max: 100 },
      waterDepthM: { type: 'number', min: 0.000001, max: 100 },
    },
    32,
  ) as unknown as GutterCandidate[];
}

const paint = tool(
  'paint-calculator',
  'Paint Calculator',
  'Estimate separate paint and primer quantities from walls, openings and entered label coverage.',
  {
    lengthM: N(4),
    widthM: N(3),
    heightM: N(2.5),
    openingsM2: A(3),
    includeCeiling: boolean(false),
    paintCoats: C(2, 0, 20),
    primerCoats: C(1, 0, 20),
    paintCoverageM2PerL: P(10),
    primerCoverageM2PerL: P(10),
    wastePercent: W(0),
    containerL: P(5),
  },
  (p) => {
    const gross = 2 * (n(p, 'lengthM') + n(p, 'widthM')) * n(p, 'heightM');
    if (n(p, 'openingsM2') > gross) buildingError('openingsM2', 'Openings exceed gross wall area.');
    const wallAreaM2 = gross - n(p, 'openingsM2'),
      ceilingAreaM2 = n(p, 'lengthM') * n(p, 'widthM');
    const includedAreaM2 = wallAreaM2 + (p.includeCeiling ? ceilingAreaM2 : 0);
    const paintL = (includedAreaM2 * n(p, 'paintCoats') * waste(p)) / n(p, 'paintCoverageM2PerL'),
      primerL = (includedAreaM2 * n(p, 'primerCoats') * waste(p)) / n(p, 'primerCoverageM2PerL');
    const paintContainers = purchaseCeiling(paintL / n(p, 'containerL'), 'paintContainers'),
      primerContainers = purchaseCeiling(primerL / n(p, 'containerL'), 'primerContainers');
    return {
      wallAreaM2,
      ceilingAreaM2,
      includedAreaM2,
      paintL,
      primerL,
      paintUsGallons: paintL / 3.785411784,
      primerUsGallons: primerL / 3.785411784,
      paintContainers,
      primerContainers,
      purchasedPaintL: paintContainers * n(p, 'containerL'),
      purchasedPrimerL: primerContainers * n(p, 'containerL'),
    };
  },
  ['Coverage is entered product label coverage; geometry does not predict surface absorption.'],
);
const concrete = tool(
  'concrete-bag-calculator',
  'Concrete Bag Calculator',
  'Calculate slab volume and whole bags using custom yield or a named Quikrete approximation.',
  {
    lengthM: N(3),
    widthM: N(2),
    thicknessM: N(0.1, 0, 10),
    wastePercent: W(0),
    bagPreset: buildingChoice('custom', ['custom', 'quikrete-80lb-1101']),
    bagYieldM3: hidden(P(0.02), 'bagPreset', 'custom'),
    bagMassKg: hidden(P(25), 'bagPreset', 'custom'),
    bagPrice: cost(0),
  },
  (p) => {
    const effectiveBagYieldM3 = p.bagPreset === 'custom' ? n(p, 'bagYieldM3') : 0.0169901079552,
      effectiveBagMassKg = p.bagPreset === 'custom' ? n(p, 'bagMassKg') : 36.2873896;
    const slabVolumeM3 = n(p, 'lengthM') * n(p, 'widthM') * n(p, 'thicknessM'),
      adjustedVolumeM3 = slabVolumeM3 * waste(p),
      bags = purchaseCeiling(adjustedVolumeM3 / effectiveBagYieldM3, 'bags');
    return {
      slabVolumeM3,
      adjustedVolumeM3,
      bags,
      purchasedYieldM3: bags * effectiveBagYieldM3,
      purchasedMassKg: bags * effectiveBagMassKg,
      cost: money(bags * n(p, 'bagPrice')),
      bagPreset: p.bagPreset as string,
      effectiveBagYieldM3,
      effectiveBagMassKg,
    };
  },
  [
    'Quikrete 80lb Concrete Mix1101 approximate yield0.60ft³; custom yield/mass are user inputs.',
    'https://www.quikrete.com/pdfs/data_sheet-concrete%20mix%201101.pdf',
  ],
);
const gravel = tool(
  'gravel-calculator',
  'Gravel Calculator',
  'Estimate volume and weight from entered bulk density.',
  {
    lengthM: N(10),
    widthM: N(2),
    depthM: N(0.1, 0, 100),
    densityKgM3: P(1600, 30000),
    wastePercent: W(0),
    pricePerMetricTonne: cost(0),
  },
  (p) => {
    const volumeM3 = n(p, 'lengthM') * n(p, 'widthM') * n(p, 'depthM') * waste(p),
      massKg = volumeM3 * n(p, 'densityKgM3');
    return {
      volumeM3,
      cubicYards: volumeM3 / 0.764554857984,
      massKg,
      metricTonnes: massKg / 1000,
      usShortTons: massKg / 907.18474,
      cost: money((massKg / 1000) * n(p, 'pricePerMetricTonne')),
    };
  },
  ['Entered density describes the chosen loose/compacted state; no quarry density is inferred.'],
);
const mulch = tool(
  'mulch-calculator',
  'Mulch Calculator',
  'Estimate loose mulch volume and whole bags.',
  {
    areaM2: A(10),
    depthM: N(0.05, 0, 10),
    bagVolumeM3: P(0.05),
    wastePercent: W(0),
    bagPrice: cost(0),
  },
  (p) => {
    const volumeM3 = n(p, 'areaM2') * n(p, 'depthM') * waste(p),
      bags = purchaseCeiling(volumeM3 / n(p, 'bagVolumeM3'), 'bags');
    return {
      volumeM3,
      cubicYards: volumeM3 / 0.764554857984,
      bags,
      cost: money(bags * n(p, 'bagPrice')),
    };
  },
  ['Loose supplied volume; settling and plant clearances are not predicted.'],
);
const roof = tool(
  'roof-pitch-rafter-calculator',
  'Roof Pitch and Rafter Calculator',
  'Calculate pitch, an overhang-extended rafter and repeated rectangular roof area.',
  { runM: P(4), riseM: N(3), ridgeLengthM: N(10), planes: C(2, 1, 4), overhangM: N(0) },
  (p) => {
    if (n(p, 'overhangM') > n(p, 'runM'))
      buildingError('overhangM', 'Overhang must not exceed run.');
    const pitchRatio = n(p, 'riseM') / n(p, 'runM'),
      extendedRunM = n(p, 'runM') + n(p, 'overhangM'),
      extendedRiseM = pitchRatio * extendedRunM,
      rafterLengthM = Math.hypot(extendedRunM, extendedRiseM);
    return {
      pitchRatio,
      risePer12: pitchRatio * 12,
      angleDegrees: (Math.atan2(n(p, 'riseM'), n(p, 'runM')) * 180) / Math.PI,
      extendedRunM,
      extendedRiseM,
      rafterLengthM,
      roofAreaM2: rafterLengthM * n(p, 'ridgeLengthM') * n(p, 'planes'),
    };
  },
  [
    'Identical rectangular planes of the entered ridge length; hip/valley geometry is not modelled. Horizontal overhang follows the entered pitch; gable-end overhang is not included.',
    'No structural member sizing or birdsmouth design.',
  ],
);
const tile = tool(
  'tile-calculator-with-waste',
  'Tile Calculator with Waste',
  'Estimate face-area tile counts and whole boxes.',
  {
    areaM2: A(10),
    tileWidthM: P(0.5),
    tileHeightM: P(0.5),
    wastePercent: W(10),
    tilesPerBox: C(10, 1),
    boxPrice: cost(0),
  },
  (p) => {
    const tileAreaM2 = n(p, 'tileWidthM') * n(p, 'tileHeightM'),
      theoreticalTiles = (n(p, 'areaM2') * waste(p)) / tileAreaM2,
      tiles = purchaseCeiling(theoreticalTiles, 'tiles'),
      boxes = purchaseCeiling(tiles / n(p, 'tilesPerBox'), 'boxes');
    return {
      tileAreaM2,
      theoreticalTiles,
      tiles,
      boxes,
      purchasedAreaM2: boxes * n(p, 'tilesPerBox') * tileAreaM2,
      cost: money(boxes * n(p, 'boxPrice')),
    };
  },
  ['Face-area estimate; layout and joints are not inferred.'],
);
const drywall = tool(
  'drywall-sheet-calculator',
  'Drywall Sheet Calculator',
  'Estimate sheets, entered fastener count and surface-based finishing material rates.',
  {
    wallAreaM2: A(32),
    ceilingAreaM2: A(12),
    includeCeiling: boolean(true),
    sheetWidthM: P(1.2),
    sheetHeightM: P(2.4),
    wastePercent: W(10),
    screwsPerSheet: C(40),
    tapeMPerM2: N(1, 0, 10000),
    compoundKgPerM2: N(0.5, 0, 30000),
  },
  (p) => {
    const includedAreaM2 = n(p, 'wallAreaM2') + (p.includeCeiling ? n(p, 'ceilingAreaM2') : 0),
      sheets = purchaseCeiling(
        (includedAreaM2 * waste(p)) / (n(p, 'sheetWidthM') * n(p, 'sheetHeightM')),
        'sheets',
      );
    return {
      includedAreaM2,
      sheets,
      screws: buildingCount(sheets * n(p, 'screwsPerSheet'), 'screws'),
      tapeM: includedAreaM2 * n(p, 'tapeMPerM2'),
      compoundKg: includedAreaM2 * n(p, 'compoundKgPerM2'),
    };
  },
  [
    'Tape/compound rates are entered surface estimates, not seam layouts or fire-rated assembly specifications.',
  ],
);
const fence = tool(
  'fence-material-calculator',
  'Fence Material Calculator',
  'Estimate one straight run, pickets and circular-hole concrete displacement.',
  {
    lengthM: N(10),
    maxBayM: P(2.5),
    railsPerBay: C(3),
    picketWidthM: P(0.1),
    picketGapM: N(0),
    holeDiameterM: P(0.2),
    holeDepthM: N(0.5, 0, 100),
    postDiameterM: P(0.05),
  },
  (p) => {
    if (n(p, 'postDiameterM') > n(p, 'holeDiameterM'))
      buildingError('postDiameterM', 'Post diameter exceeds hole diameter.');
    const length = n(p, 'lengthM'),
      bays = purchaseCeiling(length / n(p, 'maxBayM'), 'bays'),
      posts = buildingCount(length ? bays + 1 : 0, 'posts'),
      pickets = length
        ? purchaseCeiling(
            (length + n(p, 'picketGapM')) / (n(p, 'picketWidthM') + n(p, 'picketGapM')),
            'pickets',
          )
        : 0,
      concretePerHoleM3 =
        (Math.PI / 4) *
        (n(p, 'holeDiameterM') ** 2 - n(p, 'postDiameterM') ** 2) *
        n(p, 'holeDepthM');
    return {
      bays,
      posts,
      actualBayM: bays ? length / bays : 0,
      rails: buildingCount(bays * n(p, 'railsPerBay'), 'rails'),
      pickets,
      concretePerHoleM3,
      concreteM3: posts * concretePerHoleM3,
    };
  },
  [
    'One straight run without shared corners/gates; hole dimensions are inputs, not footing recommendations.',
  ],
);
const deck = tool(
  'deck-material-calculator',
  'Deck Material Calculator',
  'Estimate board stock and joists for one explicitly oriented rectangle.',
  {
    lengthM: N(6),
    widthM: N(3),
    boardWidthM: P(0.15),
    boardGapM: N(0),
    stockBoardLengthM: P(3),
    maxJoistSpacingM: P(0.5, 1),
    fastenersPerIntersection: C(2),
    wastePercent: W(10),
  },
  (p) => {
    const length = n(p, 'lengthM'),
      width = n(p, 'widthM'),
      areaM2 = length * width,
      boardRows = areaM2
        ? purchaseCeiling(
            (width + n(p, 'boardGapM')) / (n(p, 'boardWidthM') + n(p, 'boardGapM')),
            'boardRows',
          )
        : 0,
      piecesPerRow = areaM2
        ? purchaseCeiling(length / n(p, 'stockBoardLengthM'), 'piecesPerRow')
        : 0,
      baseBoardPieces = buildingCount(boardRows * piecesPerRow, 'baseBoardPieces'),
      purchasedBoards = purchaseCeiling(baseBoardPieces * waste(p), 'purchasedBoards'),
      joists = areaM2
        ? buildingCount(purchaseCeiling(length / n(p, 'maxJoistSpacingM'), 'joists') + 1, 'joists')
        : 0,
      intersections = buildingCount(boardRows * joists, 'intersections');
    return {
      areaM2,
      boardRows,
      piecesPerRow,
      baseBoardPieces,
      purchasedBoards,
      joists,
      joistLengthM: joists * width,
      intersections,
      fasteners: buildingCount(intersections * n(p, 'fastenersPerIntersection'), 'fasteners'),
      orientation: 'Boards run along length; joists span width.',
    };
  },
  [
    'No span/ledger/structural fastener/splice design. Purchase waste does not increase fastening intersections.',
  ],
);
const paver = tool(
  'paver-calculator',
  'Paver Calculator',
  'Estimate paver face counts, entered base/sand volume and outer edging.',
  {
    lengthM: N(5),
    widthM: N(4),
    paverWidthM: P(0.2),
    paverHeightM: P(0.1),
    baseDepthM: N(0.1, 0, 100),
    sandDepthM: N(0.03, 0, 100),
    wastePercent: W(10),
  },
  (p) => {
    const areaM2 = n(p, 'lengthM') * n(p, 'widthM'),
      theoreticalPavers = (areaM2 * waste(p)) / (n(p, 'paverWidthM') * n(p, 'paverHeightM'));
    return {
      areaM2,
      theoreticalPavers,
      pavers: purchaseCeiling(theoreticalPavers, 'pavers'),
      baseM3: areaM2 * n(p, 'baseDepthM'),
      sandM3: areaM2 * n(p, 'sandDepthM'),
      edgeM: areaM2 ? 2 * (n(p, 'lengthM') + n(p, 'widthM')) : 0,
    };
  },
  ['Waste affects pavers only; joint/layout and engineered base depth are not inferred.'],
);
const topsoil = tool(
  'topsoil-calculator',
  'Topsoil Calculator',
  'Estimate supplied soil volume, entered density and whole bags.',
  {
    areaM2: A(20),
    depthM: N(0.1, 0, 100),
    densityKgM3: P(1200, 30000),
    bagVolumeM3: P(0.04),
    wastePercent: W(0),
  },
  (p) => {
    const volumeM3 = n(p, 'areaM2') * n(p, 'depthM') * waste(p),
      massKg = volumeM3 * n(p, 'densityKgM3'),
      theoreticalBags = volumeM3 / n(p, 'bagVolumeM3');
    return {
      volumeM3,
      massKg,
      metricTonnes: massKg / 1000,
      theoreticalBags,
      bags: purchaseCeiling(theoreticalBags, 'bags'),
    };
  },
  ['Density/moisture and agronomic depth are user assumptions.'],
);
const sod = tool(
  'sod-calculator',
  'Sod Calculator',
  'Calculate loose rolls and separately whole-pallet purchases.',
  { areaM2: A(20), wastePercent: W(10), rollAreaM2: P(2), rollsPerPallet: C(5, 1) },
  (p) => {
    const adjustedAreaM2 = n(p, 'areaM2') * waste(p),
      rolls = purchaseCeiling(adjustedAreaM2 / n(p, 'rollAreaM2'), 'rolls'),
      pallets = purchaseCeiling(rolls / n(p, 'rollsPerPallet'), 'pallets');
    return {
      adjustedAreaM2,
      rolls,
      pallets,
      purchasedPalletAreaM2: pallets * n(p, 'rollsPerPallet') * n(p, 'rollAreaM2'),
    };
  },
  ['Product roll area and whole-pallet size are entered assumptions.'],
);
const coolingTable = [
  [150, 5000],
  [250, 6000],
  [300, 7000],
  [350, 8000],
  [400, 9000],
  [450, 10000],
  [550, 12000],
  [700, 14000],
  [1000, 18000],
  [1200, 21000],
  [1400, 23000],
  [1500, 24000],
] as const;
const cool = (spec: Spec) => hidden(spec, 'mode', 'cooling');
const hvac = tool(
  'hvac-btu-calculator',
  'Room HVAC BTU Calculator',
  'Use a bounded room-AC chart or a separate user-entered heating rate.',
  {
    mode: buildingChoice('cooling', ['cooling', 'heating']),
    areaFt2: P(200, 1000000),
    ceilingFt: cool(N(8, 4, 30)),
    shade: cool(buildingChoice('normal', ['normal', 'sunny', 'shaded'])),
    occupants: cool(C(2, 0, 100)),
    kitchen: cool(boolean(false)),
    climateFactor: cool(N(1, 0.25, 4)),
    additionalWindowBtuH: cool(N(0, 0, 1000000)),
    heatingWPerM2: hidden(N(100, 1, 1000), 'mode', 'heating'),
  },
  (p) => {
    const area = n(p, 'areaFt2');
    if (p.mode === 'heating')
      return {
        mode: 'heating',
        baseBtuH: null,
        coolingBtuH: null,
        heatingW: area * 0.09290304 * n(p, 'heatingWPerM2'),
      };
    if (area < 100 || area > 1500)
      buildingError('areaFt2', 'Cooling chart supports100 through1500 square feet.');
    const baseBtuH = coolingTable.find(([upper]) => area <= upper)![1],
      shade = p.shade === 'sunny' ? 1.1 : p.shade === 'shaded' ? 0.9 : 1;
    return {
      mode: 'cooling',
      baseBtuH,
      coolingBtuH:
        ((baseBtuH * shade * n(p, 'ceilingFt')) / 8) * n(p, 'climateFactor') +
        600 * Math.max(0, n(p, 'occupants') - 2) +
        (p.kitchen ? 4000 : 0) +
        n(p, 'additionalWindowBtuH'),
      heatingW: null,
    };
  },
  [
    'EPA room chart at8-foot ceilings with explicit upper-inclusive boundaries. Height/climate factors are user assumptions scaling chart base only, not EPA-certified adjustments or Manual J.',
    'https://www.energystar.gov/most-efficient/me-certified-room-ac/results?is_most_efficient_filter=Most+Efficient',
  ],
);
const insulation = tool(
  'insulation-calculator',
  'Insulation Calculator',
  'Estimate whole packages using entered coverage for the chosen package label.',
  {
    areaM2: A(100),
    wastePercent: W(10),
    packageCoverageM2: P(5),
    packageKind: buildingChoice('batts', ['batts', 'rolls', 'bags']),
    packagePrice: cost(10),
  },
  (p) => {
    const adjustedAreaM2 = n(p, 'areaM2') * waste(p),
      packages = purchaseCeiling(adjustedAreaM2 / n(p, 'packageCoverageM2'), 'packages');
    return {
      adjustedAreaM2,
      packages,
      packageKind: p.packageKind as string,
      cost: money(packages * n(p, 'packagePrice')),
    };
  },
  ['Entered product/thickness coverage, not inferred R-value or fill yield.'],
);
const asphalt = tool(
  'asphalt-driveway-calculator',
  'Asphalt Driveway Calculator',
  'Estimate entered installed-state volume, tonnes and delivery loads.',
  {
    lengthM: N(10),
    widthM: N(3),
    thicknessM: N(0.05, 0, 100),
    densityKgM3: P(2400, 30000),
    wastePercent: W(0),
    truckCapacityMetricTonnes: P(2),
    pricePerMetricTonne: cost(100),
  },
  (p) => {
    const volumeM3 = n(p, 'lengthM') * n(p, 'widthM') * n(p, 'thicknessM') * waste(p),
      massKg = volumeM3 * n(p, 'densityKgM3'),
      metricTonnes = massKg / 1000;
    return {
      volumeM3,
      massKg,
      metricTonnes,
      loads: purchaseCeiling(metricTonnes / n(p, 'truckCapacityMetricTonnes'), 'loads'),
      cost: money(metricTonnes * n(p, 'pricePerMetricTonne')),
    };
  },
  [
    'Density/thickness are entered state assumptions; material cost uses required tonnes, not full-load delivery pricing.',
  ],
);
const shingles = tool(
  'roofing-shingle-bundle-calculator',
  'Roofing Shingle Bundle Calculator',
  'Estimate bundles, rolls and entered ridge cap coverage.',
  {
    roofAreaM2: A(100),
    wastePercent: W(10),
    bundleCoverageM2: P(3),
    underlaymentRollM2: P(40),
    nailsPerBundle: C(25),
    ridgeLengthM: N(10),
    capCoverageM: P(0.3),
  },
  (p) => {
    const adjustedAreaM2 = n(p, 'roofAreaM2') * waste(p),
      bundles = purchaseCeiling(adjustedAreaM2 / n(p, 'bundleCoverageM2'), 'bundles');
    return {
      adjustedAreaM2,
      roofingSquares: adjustedAreaM2 / (100 * 0.09290304),
      bundles,
      underlaymentRolls: purchaseCeiling(
        adjustedAreaM2 / n(p, 'underlaymentRollM2'),
        'underlaymentRolls',
      ),
      nails: buildingCount(bundles * n(p, 'nailsPerBundle'), 'nails'),
      ridgeCaps: purchaseCeiling(n(p, 'ridgeLengthM') / n(p, 'capCoverageM'), 'ridgeCaps'),
    };
  },
  [
    'Product coverage/fasteners are inputs, not wind-zone or code requirements. Ridge requirement remains independent of area waste.',
  ],
);
const retaining = tool(
  'retaining-wall-block-calculator',
  'Retaining Wall Block Calculator',
  'Estimate course quantities, caps and entered base/drain/grid geometry.',
  {
    lengthM: N(10),
    heightM: N(1),
    blockWidthM: P(0.5),
    blockHeightM: P(0.2),
    capWidthM: P(0.5),
    baseWidthM: P(0.5),
    baseDepthM: N(0.1, 0, 100),
    drainWidthM: N(0.2),
    geogridEveryCourses: C(2, 0, 100),
    geogridLengthM: N(1),
    wastePercent: W(0),
  },
  (p) => {
    const length = n(p, 'lengthM'),
      height = n(p, 'heightM'),
      active = length > 0 && height > 0,
      columns = active ? purchaseCeiling(length / n(p, 'blockWidthM'), 'columns') : 0,
      courses = active ? purchaseCeiling(height / n(p, 'blockHeightM'), 'courses') : 0,
      baseBlocks = buildingCount(columns * courses, 'baseBlocks'),
      baseCaps = active ? purchaseCeiling(length / n(p, 'capWidthM'), 'baseCaps') : 0,
      frequency = n(p, 'geogridEveryCourses'),
      geogridLayers =
        active && frequency
          ? buildingCount(Math.floor((courses - 1) / frequency), 'geogridLayers')
          : 0;
    return {
      columns,
      courses,
      baseBlocks,
      purchasedBlocks: purchaseCeiling(baseBlocks * waste(p), 'purchasedBlocks'),
      baseCaps,
      purchasedCaps: purchaseCeiling(baseCaps * waste(p), 'purchasedCaps'),
      baseM3: active ? length * n(p, 'baseWidthM') * n(p, 'baseDepthM') : 0,
      drainM3: active ? length * height * n(p, 'drainWidthM') : 0,
      geogridLayers,
      geogridM2: geogridLayers * length * n(p, 'geogridLengthM'),
    };
  },
  [
    'Material geometry only; height/spacing/embedment/drainage are not structural adequacy conclusions. Grid excludes top course.',
  ],
);
const pond = tool(
  'pond-liner-calculator',
  'Pond Liner Calculator',
  'Estimate rectangular liner dimensions and a user-adjusted rectangular water volume.',
  {
    lengthM: P(4),
    widthM: P(3),
    maxDepthM: N(1, 0, 100),
    edgeOverlapM: N(0.5, 0, 10),
    volumeShapeFactor: N(1, 0, 1),
  },
  (p) => {
    const linerLengthM = n(p, 'lengthM') + 2 * n(p, 'maxDepthM') + 2 * n(p, 'edgeOverlapM'),
      linerWidthM = n(p, 'widthM') + 2 * n(p, 'maxDepthM') + 2 * n(p, 'edgeOverlapM'),
      waterVolumeM3 =
        n(p, 'lengthM') * n(p, 'widthM') * n(p, 'maxDepthM') * n(p, 'volumeShapeFactor');
    return {
      linerLengthM,
      linerWidthM,
      linerAreaM2: linerLengthM * linerWidthM,
      waterVolumeM3,
      waterL: waterVolumeM3 * 1000,
    };
  },
  ['Shape factor is an entered approximation; no biological capacity or waterproofing guarantee.'],
);
const french = tool(
  'french-drain-gravel-calculator',
  'French Drain Gravel Calculator',
  'Separate installed gravel/void storage from purchase waste.',
  {
    lengthM: N(10),
    trenchWidthM: P(0.4),
    trenchDepthM: P(0.5, 100),
    pipeOuterDiameterM: P(0.1),
    fabricOverlapM: N(0.2),
    gravelPorosity: N(0.35, 0, 1),
    wastePercent: W(0),
  },
  (p) => {
    const pipe = n(p, 'pipeOuterDiameterM');
    if (pipe > n(p, 'trenchWidthM') || pipe > n(p, 'trenchDepthM'))
      buildingError('pipeOuterDiameterM', 'Pipe must fit trench width and depth.');
    const trenchM3 = n(p, 'lengthM') * n(p, 'trenchWidthM') * n(p, 'trenchDepthM'),
      pipeDisplacementM3 = Math.PI * (pipe / 2) ** 2 * n(p, 'lengthM'),
      installedGravelM3 = trenchM3 - pipeDisplacementM3;
    return {
      trenchM3,
      pipeDisplacementM3,
      installedGravelM3,
      purchasedGravelM3: installedGravelM3 * waste(p),
      voidStorageM3: installedGravelM3 * n(p, 'gravelPorosity'),
      pipeM: n(p, 'lengthM'),
      fabricM2:
        n(p, 'lengthM') *
        (n(p, 'trenchWidthM') + 2 * n(p, 'trenchDepthM') + n(p, 'fabricOverlapM')),
    };
  },
  [
    'No infiltration/outlet-flow model; extra purchased gravel does not increase installed storage.',
  ],
);
const wallpaper = tool(
  'wallpaper-roll-calculator',
  'Wallpaper Roll Calculator',
  'Estimate full-height strips with pattern-repeat rounding.',
  {
    wallPerimeterM: N(10),
    heightM: P(2.5),
    rollWidthM: P(0.5),
    rollLengthM: P(10),
    patternRepeatM: N(0.5),
    trimEachEndM: N(0.1),
    extraRolls: C(0),
  },
  (p) => {
    const rawHeight = n(p, 'heightM') + 2 * n(p, 'trimEachEndM'),
      repeat = n(p, 'patternRepeatM'),
      cutHeightM = repeat
        ? purchaseCeiling(rawHeight / repeat, 'repeatMultiples') * repeat
        : rawHeight;
    const stripsPerRoll = fullStripFloor(n(p, 'rollLengthM') / cutHeightM, 'stripsPerRoll');
    if (stripsPerRoll === 0) buildingError('rollLengthM', 'No full-height strip fits this roll.');
    const strips = purchaseCeiling(n(p, 'wallPerimeterM') / n(p, 'rollWidthM'), 'strips'),
      baseRolls = purchaseCeiling(strips / stripsPerRoll, 'baseRolls'),
      extraRolls = strips ? n(p, 'extraRolls') : 0;
    return {
      strips,
      cutHeightM,
      stripsPerRoll,
      baseRolls,
      extraRolls,
      rolls: buildingCount(baseRolls + extraRolls, 'rolls'),
    };
  },
  ['Full-height strips do not subtract openings or model half-drop matching.'],
);
const board = tool(
  'board-foot-calculator',
  'Board Foot Calculator',
  'Calculate actual-dimension board feet and per-row prices.',
  {
    pieces: buildingRows([
      { thicknessIn: 1, widthIn: 12, lengthFt: 8, quantity: 2, pricePerBoardFoot: 3 },
    ]),
  },
  (p) => {
    const pieces = validateBoardFootPieces(p.pieces).map((piece) => {
      const boardFeet = (piece.thicknessIn * piece.widthIn * piece.lengthFt * piece.quantity) / 12;
      return {
        ...piece,
        boardFeet,
        volumeM3: boardFeet * 0.002359737216,
        cost: money(boardFeet * piece.pricePerBoardFoot),
      };
    });
    return {
      pieces,
      totalBoardFeet: pieces.reduce((sum, row) => sum + row.boardFeet, 0),
      totalVolumeM3: pieces.reduce((sum, row) => sum + row.volumeM3, 0),
      totalCost: money(pieces.reduce((sum, row) => sum + row.boardFeet * row.pricePerBoardFoot, 0)),
    };
  },
  [
    'Actual dimensions, not nominal finished-lumber labels;144 cubic inches per board foot.',
    'Row display costs are rounded per row; totalCost is rounded once from unrounded row costs, so displayed rows may not sum to totalCost.',
  ],
  'building',
  undefined,
  {
    boardFeet: 'board feet (144 cubic inches each)',
    volumeM3: 'cubic metres',
    pricePerBoardFoot: 'entered currency units per board foot',
    cost: 'entered currency units; row display costs rounded per row',
    totalCost: 'entered currency units; rounded once from unrounded row costs',
  },
);
const stair = tool(
  'stair-stringer-calculator',
  'Stair Stringer Calculator',
  'Calculate finite riser/tread layout from entered target geometry.',
  {
    totalRiseM: N(2.8),
    targetRiserM: P(0.175, 1),
    treadRunM: P(0.28),
    topFloorIsLastTread: boolean(true),
  },
  (p) => {
    const rise = n(p, 'totalRiseM'),
      risers = purchaseCeiling(rise / n(p, 'targetRiserM'), 'risers'),
      actualRiserM = risers ? rise / risers : 0,
      treads = buildingCount(Math.max(0, risers - (p.topFloorIsLastTread ? 1 : 0)), 'treads'),
      totalRunM = treads * n(p, 'treadRunM');
    return {
      status: !rise ? 'empty' : !treads ? 'vertical-rise-no-treads' : 'layout',
      risers,
      actualRiserM,
      treads,
      totalRunM,
      diagonalM: Math.hypot(rise, totalRunM),
      angleDegrees: rise ? (Math.atan2(rise, totalRunM) * 180) / Math.PI : 0,
    };
  },
  ['Boundary geometry is not a usable-stair/code-compliance or stringer-strength claim.'],
);
const stud = tool(
  'stud-wall-calculator',
  'Stud Wall Calculator',
  'Estimate regular/extra studs, plates and actual-bay blocking.',
  {
    lengthM: N(4),
    heightM: P(2.4),
    maxStudSpacingM: P(0.4),
    studThicknessM: P(0.038),
    plateLayers: C(3),
    blockingRows: C(1),
    extraStuds: C(0),
  },
  (p) => {
    const length = n(p, 'lengthM'),
      regularStuds = length
        ? buildingCount(
            purchaseCeiling(length / n(p, 'maxStudSpacingM'), 'regularStuds') + 1,
            'regularStuds',
          )
        : 0,
      totalStuds = length ? buildingCount(regularStuds + n(p, 'extraStuds'), 'totalStuds') : 0,
      actualIntervalM = regularStuds ? length / (regularStuds - 1) : 0;
    if (length && n(p, 'blockingRows') && actualIntervalM <= n(p, 'studThicknessM'))
      buildingError('studThicknessM', 'Blocking requires actual bay clearance.');
    return {
      regularStuds,
      totalStuds,
      actualIntervalM,
      studLengthM: totalStuds * n(p, 'heightM'),
      plateLengthM: length * n(p, 'plateLayers'),
      blockingLengthM: length
        ? n(p, 'blockingRows') * (regularStuds - 1) * (actualIntervalM - n(p, 'studThicknessM'))
        : 0,
    };
  },
  ['Entered extra studs are allowances, not header/corner or bearing-wall design.'],
);
const pipe = tool(
  'pipe-volume-calculator',
  'Pipe Volume Calculator',
  'Calculate internal cylinder volume and entered fluid density mass.',
  { internalDiameterMm: N(100), lengthM: N(10), fluidDensityKgM3: N(1000, 0, 30000) },
  (p) => {
    const volumeM3 = Math.PI * (n(p, 'internalDiameterMm') / 2000) ** 2 * n(p, 'lengthM'),
      litres = volumeM3 * 1000;
    return {
      volumeM3,
      litres,
      usGallons: litres / 3.785411784,
      fluidMassKg: volumeM3 * n(p, 'fluidDensityKgM3'),
    };
  },
  ['Internal diameter, not nominal pipe size; no pressure capacity.'],
);
const ramp = tool(
  'ramp-slope-calculator',
  'Ramp Slope Calculator',
  'Calculate geometric run segmentation from entered design slope and landing length.',
  { riseM: N(0.6), runPerRise: N(12, 0.1, 1000), maxRunM: P(3), landingLengthM: N(1.5, 0, 100) },
  (p) => {
    const rise = n(p, 'riseM'),
      horizontalRunM = rise * n(p, 'runPerRise'),
      runs = purchaseCeiling(horizontalRunM / n(p, 'maxRunM'), 'runs'),
      intermediateLandings = Math.max(0, runs - 1);
    return {
      status: rise ? 'layout' : 'empty',
      horizontalRunM,
      slopePercent: 100 / n(p, 'runPerRise'),
      angleDegrees: (Math.atan(1 / n(p, 'runPerRise')) * 180) / Math.PI,
      slopePathM: Math.hypot(rise, horizontalRunM),
      runs,
      intermediateLandings,
      horizontalExtentM: horizontalRunM + intermediateLandings * n(p, 'landingLengthM'),
    };
  },
  [
    'Entered design ratio stays defined for zero-rise empty layout. Segmentation does not establish ADA/local-code compliance or required landing width.',
  ],
);
const gutter = tool(
  'gutter-size-calculator',
  'Rectangular Gutter Size Calculator',
  'Compare entered rectangular flowing-water sections using Manning uniform-flow capacity.',
  {
    projectedRoofAreaM2: A(100),
    rainMmH: N(100, 0, 1000),
    runoffCoefficient: N(1, 0, 1),
    catchmentFactor: N(1, 0.1, 5),
    safetyFactor: N(1, 1, 5),
    downspoutCapacityLS: P(1),
    manningN: N(0.02, 0.008, 0.2),
    slope: N(0.01, 0.0001, 0.2),
    candidates: buildingRows([
      { name: 'small rectangle', widthM: 0.1, waterDepthM: 0.05 },
      { name: 'large rectangle', widthM: 0.2, waterDepthM: 0.1 },
    ]),
  },
  (p) => {
    const requiredM3S =
        ((n(p, 'projectedRoofAreaM2') * n(p, 'rainMmH')) / 3600000) *
        n(p, 'runoffCoefficient') *
        n(p, 'catchmentFactor') *
        n(p, 'safetyFactor'),
      requiredLS = requiredM3S * 1000,
      candidates = validateGutterCandidates(p.candidates).map((row, index) => {
        const areaM2 = row.widthM * row.waterDepthM,
          capacityLS =
            (1000 / n(p, 'manningN')) *
            areaM2 *
            (areaM2 / (row.widthM + 2 * row.waterDepthM)) ** (2 / 3) *
            Math.sqrt(n(p, 'slope'));
        return { index, name: row.name, areaM2, capacityLS, passes: capacityLS >= requiredLS };
      });
    let selectedIndex: number | null = null;
    for (const row of candidates)
      if (row.passes && (selectedIndex === null || row.areaM2 < candidates[selectedIndex]!.areaM2))
        selectedIndex = row.index;
    return {
      requiredM3S,
      requiredLS,
      downspouts: purchaseCeiling(requiredLS / n(p, 'downspoutCapacityLS'), 'downspouts'),
      candidates,
      selectedIndex,
      status: !candidates.length
        ? 'no-candidates'
        : selectedIndex === null
          ? 'no-capacity-candidate'
          : 'selected',
    };
  },
  [
    'Steady uniform open rectangular flow only; flowing depth is not full height/freeboard. Projected area stays horizontal. Outlet/blockage/return-period/code constraints are not modelled.',
    'https://www.fhwa.dot.gov/engineering/hydraulics/pubs/08090/HDS4_608.pdf',
  ],
);
const ac = tool(
  'ac-tonnage-calculator',
  'AC Tonnage Calculator',
  'Estimate refrigeration tons using an explicit user-entered area/load rate.',
  {
    areaFt2: A(1000),
    btuHPerFt2: N(20, 1, 1000),
    ceilingFactor: N(1, 0.25, 4),
    climateFactor: N(1, 0.25, 4),
    extraLoadBtuH: N(0, 0, 100000000),
  },
  (p) => {
    const loadBtuH =
      n(p, 'areaFt2') * n(p, 'btuHPerFt2') * n(p, 'ceilingFactor') * n(p, 'climateFactor') +
      n(p, 'extraLoadBtuH');
    return { loadBtuH, refrigerationTons: loadBtuH / 12000 };
  },
  [
    'Entered rate/factors are examples, not a regional table or whole-building Manual J calculation.',
  ],
);

export interface ConstructionMaterial {
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
}
export interface ConstructionLabor {
  description: string;
  hours: number;
  hourlyRate: number;
}
export interface ConstructionEstimateParams {
  title: string;
  customer: string;
  currency: string;
  materials: ConstructionMaterial[];
  labor: ConstructionLabor[];
  markupPercent: number;
  discount: number;
  taxPercent: number;
  notes: string;
  issueDate: string;
  format: 'json' | 'pdf';
}
export type ValidatedConstructionEstimate = ConstructionEstimateParams;
export type ConstructionEstimateResult = UtilityResult & {
  totalMinor: number;
  currency: string;
  pdfMetadataDate: string;
};
const constructionSpecs = buildingSpecs({
  title: string('Construction estimate'),
  customer: string('Example customer'),
  currency: string('USD', 3),
  materials: buildingRows([{ description: 'Material', quantity: 10, unit: 'each', unitPrice: 5 }]),
  labor: buildingRows([{ description: 'Labor', hours: 2, hourlyRate: 20 }]),
  markupPercent: W(10),
  discount: cost(0),
  taxPercent: W(5),
  notes: string('Quantities and rates are estimates.', 2000),
  issueDate: string('', 10),
  format: buildingChoice('json', ['json', 'pdf']),
});
function decimal(value: number, field: string, maxScale: number): [bigint, bigint] {
  const [coefficient, exponentText] = value.toString().toLowerCase().split('e');
  const exponent = exponentText === undefined ? 0 : Number(exponentText),
    parts = coefficient!.split('.'),
    digits = parts.join(''),
    scale = (parts[1]?.length ?? 0) - exponent;
  if (scale > maxScale)
    throw new UtilityInputError(field, 'bounds', `At most ${maxScale} decimal places.`);
  return scale > 0
    ? [BigInt(digits), 10n ** BigInt(scale)]
    : [BigInt(digits) * 10n ** BigInt(-scale), 1n];
}
const halfUp = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);
const minor = (value: number, field: string) => {
  const [a, b] = decimal(value, field, 6);
  return halfUp(a * 100n, b);
};
export function validateConstructionEstimate(params: UtilityParams): ValidatedConstructionEstimate {
  const p = validateUtilityParams(
    constructionSpecs.defaults,
    constructionSpecs.paramSchema,
    params,
  );
  const materials = validateBuildingRows(
    p.materials,
    'materials',
    {
      description: { type: 'string', maxLength: 120 },
      quantity: { type: 'number', min: 0, max: 1000000 },
      unit: { type: 'string', maxLength: 120 },
      unitPrice: { type: 'number', min: 0, max: 1000000 },
    },
    100,
  ) as unknown as ConstructionMaterial[];
  const labor = validateBuildingRows(
    p.labor,
    'labor',
    {
      description: { type: 'string', maxLength: 120 },
      hours: { type: 'number', min: 0, max: 1000000 },
      hourlyRate: { type: 'number', min: 0, max: 1000000 },
    },
    100,
  ) as unknown as ConstructionLabor[];
  for (const [rowIndex, row] of materials.entries())
    for (const key of ['quantity', 'unitPrice'] as const)
      decimal(row[key], `$.materials[${rowIndex}].${key}`, 6);
  for (const [rowIndex, row] of labor.entries())
    for (const key of ['hours', 'hourlyRate'] as const)
      decimal(row[key], `$.labor[${rowIndex}].${key}`, 6);
  for (const key of ['markupPercent', 'taxPercent']) decimal(n(p, key), key, 4);
  decimal(n(p, 'discount'), 'discount', 6);
  const currency = stringParam(p, 'currency'),
    issueDate = stringParam(p, 'issueDate');
  if (!/^[A-Z]{3}$/.test(currency))
    buildingError(
      'currency',
      'Enter three uppercase ASCII letters; currency is context, not conversion.',
    );
  if (issueDate) {
    const stamp = new Date(`${issueDate}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(issueDate) ||
      Number(issueDate.slice(0, 4)) < 1900 ||
      !Number.isFinite(stamp.getTime()) ||
      stamp.toISOString().slice(0, 10) !== issueDate
    )
      buildingError('issueDate', 'Use a valid YYYY-MM-DD year1900..9999 or leave blank.');
  }
  return { ...p, materials, labor } as unknown as ValidatedConstructionEstimate;
}
export function calculateConstructionEstimate(
  p: ValidatedConstructionEstimate,
): ConstructionEstimateResult {
  const line = (a: number, b: number, field: string) => {
    const [an, ad] = decimal(a, field, 6),
      [bn, bd] = decimal(b, field, 6);
    return halfUp(an * bn * 100n, ad * bd);
  };
  const materials = p.materials.map((row, i) => ({
    ...row,
    lineMinor: Number(line(row.quantity, row.unitPrice, `$.materials[${i}]`)),
  }));
  const labor = p.labor.map((row, i) => ({
    ...row,
    lineMinor: Number(line(row.hours, row.hourlyRate, `$.labor[${i}]`)),
  }));
  const subtotal = materials
      .concat(labor as unknown as typeof materials)
      .reduce((sum, row) => sum + BigInt(row.lineMinor), 0n),
    [markupN, markupD] = decimal(p.markupPercent, 'markupPercent', 4),
    markup = halfUp(subtotal * markupN, markupD * 100n),
    discount = minor(p.discount, 'discount');
  if (discount > subtotal + markup)
    buildingError('discount', 'Rounded discount exceeds subtotal plus markup.');
  const taxable = subtotal + markup - discount,
    [taxN, taxD] = decimal(p.taxPercent, 'taxPercent', 4),
    tax = halfUp(taxable * taxN, taxD * 100n),
    total = taxable + tax;
  if (total > 100000000000000n)
    buildingError('$.result.totalMinor', 'Estimate exceeds100 trillion minor units.', 'budget');
  const minors = {
      subtotalMinor: Number(subtotal),
      markupMinor: Number(markup),
      discountMinor: Number(discount),
      taxableMinor: Number(taxable),
      taxMinor: Number(tax),
      totalMinor: Number(total),
    },
    formattedTotals: Record<string, string> = {},
    numericTotals: Record<string, number> = {};
  for (const [key, value] of Object.entries(minors)) {
    const integer = BigInt(value);
    formattedTotals[key] = `${integer / 100n}.${String(integer % 100n).padStart(2, '0')}`;
    numericTotals[key] = value / 100;
  }
  return buildingResult(
    {
      title: p.title,
      customer: p.customer,
      notes: p.notes,
      currency: p.currency,
      issueDate: p.issueDate,
      pdfMetadataDate: p.issueDate || '2000-01-01',
      materials,
      labor,
      ...minors,
      formattedTotals,
      numericTotals,
    },
    [
      'All currencies use explicit hundredths. Round each line half-up, then markup, discount and tax separately. Displayed components add exactly in minor units.',
    ],
    1e14,
  ) as ConstructionEstimateResult;
}
async function constructionPdf(
  p: ValidatedConstructionEstimate,
  result: ConstructionEstimateResult,
  ctx: ToolRunContext,
): Promise<Blob> {
  const { PDFDocument, StandardFonts, PDFHexString } = await import('@cantoo/pdf-lib');
  if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'PDF cancelled.');
  const pdf = await PDFDocument.create({ updateMetadata: false }),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  const metadataDate = new Date(`${result.pdfMetadataDate}T00:00:00Z`);
  pdf.setCreationDate(metadataDate);
  pdf.setModificationDate(metadataDate);
  pdf.setTitle(p.title);
  pdf.setAuthor('Wyreup');
  const bytes = new TextEncoder().encode(JSON.stringify(p)),
    digest = await crypto.subtle.digest('SHA-256', bytes),
    hex = Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  pdf.context.trailerInfo.ID = pdf.context.obj([PDFHexString.of(hex), PDFHexString.of(hex)]);
  const lineTotal = (minorUnits: number): string => {
    const value = BigInt(minorUnits);
    return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
  };
  const rows = [
    ...p.materials.map(
      (row, i) =>
        `Material ${i + 1}: ${row.description} | ${row.quantity} ${row.unit} @ ${row.unitPrice} | ${lineTotal((result.materials as unknown as { lineMinor: number }[])[i]!.lineMinor)}`,
    ),
    ...p.labor.map(
      (row, i) =>
        `Labor ${i + 1}: ${row.description} | ${row.hours} hours @ ${row.hourlyRate} | ${lineTotal((result.labor as unknown as { lineMinor: number }[])[i]!.lineMinor)}`,
    ),
  ];
  const text = [
    p.title,
    `Customer: ${p.customer}`,
    `Currency: ${p.currency} (hundredths) | Issue date: ${p.issueDate || 'not entered'}`,
    ...rows,
    ...Object.entries(result.formattedTotals as Record<string, string>).map(
      ([key, value]) => `${key}: ${value}`,
    ),
    p.notes,
    ...(result.assumptions as string[]),
  ];
  const supportedCharacters = new Set(font.getCharacterSet());
  for (const part of text) {
    for (const character of part) {
      if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'PDF cancelled.');
      if (
        character !== '\n' &&
        character !== '\r' &&
        !supportedCharacters.has(character.codePointAt(0)!)
      )
        throw new UtilityInputError(
          'text',
          'bounds',
          'PDF standard font cannot represent some characters. Use JSON or WinAnsi text.',
        );
    }
  }
  const titleLines = p.title.split(/\r\n|\r|\n/),
    suffix = ` | ${p.currency} | Line items / totals`;
  const continuationWidth = (value: string) =>
    Math.max(
      font.widthOfTextAtSize(value, 10),
      Array.from(value).reduce(
        (width, character) => width + font.widthOfTextAtSize(character, 10),
        0,
      ),
    );
  let continuation = titleLines[0]! + suffix;
  if (titleLines.length > 1 || continuationWidth(continuation) > 510) {
    const characters = Array.from(titleLines[0]!);
    let prefix = '';
    if (titleLines[0]!.trim()) {
      for (const character of characters) {
        if (continuationWidth(prefix + character + '...' + suffix) > 510) break;
        prefix += character;
      }
    }
    continuation = prefix + '...' + suffix;
  }
  let page = pdf.addPage([595.28, 841.89]),
    y = 790;
  const draw = (line: string) => {
    if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'PDF cancelled.');
    if (y < 45) {
      if (pdf.getPageCount() >= 64)
        buildingError('$.result.pages', 'PDF exceeds64 pages.', 'budget');
      page = pdf.addPage([595.28, 841.89]);
      y = 790;
      page.drawText(continuation, {
        x: 40,
        y,
        font,
        size: 10,
        lineHeight: 15,
      });
      y -= 20;
    }
    page.drawText(line, { x: 40, y, font, size: 10 });
    y -= 15;
  };
  for (const part of text) {
    for (const paragraph of part.split(/\r\n|\r|\n/)) {
      let line = '';
      for (const char of paragraph) {
        if (font.widthOfTextAtSize(line + char, 10) > 510) {
          draw(line);
          line = '';
        }
        line += char;
      }
      draw(line);
    }
  }
  const output = await pdf.save({ useObjectStreams: false });
  if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'PDF cancelled.');
  if (output.byteLength > 8 * 1024 * 1024)
    buildingError('$.result.pdf', 'PDF exceeds8MiB.', 'budget');
  return new Blob([Uint8Array.from(output).buffer], { type: 'application/pdf' });
}
export const constructionEstimateGenerator: ToolModule<UtilityParams> = {
  id: 'construction-estimate-generator',
  slug: 'construction-estimate-generator',
  name: 'Construction Estimate Generator',
  description:
    'Create a local line-item estimate in JSON or a paginated PDF. Explicit hundredths and editable rates; no tax/compliance inference.',
  category: 'building',
  keywords: ['construction', 'estimate', 'pdf', 'materials', 'labor'],
  input: { accept: [], min: 0, max: 0 },
  output: { mime: 'application/*', multiple: false },
  ...constructionSpecs,
  interactive: false,
  batchable: false,
  cost: 'free',
  memoryEstimate: 'medium',
  surfaces: ['web', 'cli', 'mcp'],
  chainSuggestions: [],
  async run(inputs, params, ctx) {
    if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'Estimate cancelled.');
    if (inputs.length)
      throw new UtilityInputError('$input', 'bounds', 'This generator does not accept files.');
    const p = validateConstructionEstimate(params),
      result = calculateConstructionEstimate(p);
    let output: Blob;
    if (p.format === 'pdf') output = await constructionPdf(p, result, ctx);
    else
      output = new Blob([JSON.stringify(cloneUtilityJson(result, '$result'))], {
        type: 'application/json',
      });
    if (ctx.signal.aborted) throw new UtilityInputError('$run', 'abort', 'Estimate cancelled.');
    ctx.onProgress({ stage: 'done', percent: 100 });
    return [output];
  },
  __testFixtures: {
    valid: [],
    weird: [],
    expectedOutputMime: ['application/json', 'application/pdf'],
  },
};
export const buildingTools: ToolModule<UtilityParams>[] = [
  paint,
  concrete,
  gravel,
  mulch,
  roof,
  tile,
  drywall,
  fence,
  deck,
  paver,
  topsoil,
  sod,
  hvac,
  insulation,
  asphalt,
  shingles,
  retaining,
  pond,
  french,
  wallpaper,
  board,
  stair,
  stud,
  pipe,
  ramp,
  gutter,
  ac,
  constructionEstimateGenerator,
];
