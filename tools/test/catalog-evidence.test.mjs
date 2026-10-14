import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const root = path.resolve(new URL('../../', import.meta.url).pathname);
const read = (name) =>
  JSON.parse(fs.readFileSync(path.join(root, `docs/CATALOG-INTEGRATION-${name}.json`)));
const documents = () => ({
  mapping: read('MAPPING'),
  oracles: read('ORACLES'),
  gates: read('SOURCE-GATES'),
});
const checker = () => import('../check-catalog-evidence.mjs');
const validate = async (data, options = {}) =>
  (await checker()).validateCatalogEvidence({ root, ...data, ...options });

test('all193 pending rows validate without pretending verification', async () => {
  const result = await validate(documents());
  assert.equal(result.rows, 193);
  assert.equal(result.engineReferences, 196);
  assert.equal(result.verifiedRows, 0);
});
test('planning numeric and record controls bind actual tool calls and the original absolute precision', async () => {
  const { protectedPlanningCaseCandidates, boundFixtureOracle } = await checker();
  const data = documents();
  const find = (id) =>
    data.mapping.rows.flatMap((row) => row.engines).find((item) => item.id === id);
  const engine = find('calorie-calculator');
  const candidates = await protectedPlanningCaseCandidates(root, data.oracles, engine);
  const candidate = candidates.find(
    (item) =>
      item.params.coefficient === 'female' && item.oracle.expected.restingKcalPerDay === 1482.75,
  );
  assert(candidate, 'Independent female resting-energy literal must be bound to its real run.');
  assert.equal(candidate.oracle.absoluteTolerance, 5e-9);
  const fixture = {
    key: 'test-protected-planning',
    engineId: engine.id,
    params: candidate.params,
    inputs: [],
    qualificationKind: 'additional exact protected planning vector',
    sourceCaseBinding: candidate.binding,
    authorityPins: [candidate.binding.sourcePin],
    artifactOracles: [{ ...candidate.oracle, authority: 'Protected planning test literal.' }],
  };
  await boundFixtureOracle(root, fixture, data.oracles, engine);
  fixture.artifactOracles[0].expected.restingKcalPerDay = 1482.76;
  await assert.rejects(
    boundFixtureOracle(root, fixture, data.oracles, engine),
    /planning.*authority/,
  );
  const meat = await protectedPlanningCaseCandidates(
    root,
    data.oracles,
    find('meat-cooking-time-calculator'),
  );
  assert(
    meat.some(
      (item) => item.oracle.expected.internalF === 145 && item.oracle.expected.restMinutes === 3,
    ),
  );
  assert(
    !meat.some((item) => item.oracle.expected.internalF === 165),
    'Helper-only cookingBand call cannot stand in for a module run.',
  );
});
test('absolute planning precision is not changed into relative error', async () => {
  const { checkArtifact } = await checker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-planning-precision-'));
  try {
    const content = '{"amount":1000000.0000001}';
    fs.writeFileSync(path.join(dir, 'result.json'), content);
    const artifact = {
      path: 'result.json',
      bytes: Buffer.byteLength(content),
      sha256: sha(content),
    };
    await assert.rejects(
      checkArtifact(dir, artifact, {
        kind: 'json-fields',
        expected: { amount: 1000000 },
        absoluteTolerance: 5e-9,
        authority: 'Protected toBeCloseTo(expected, 8) control.',
      }),
      /oracle mismatch/,
    );
    const nearContent = '{"amount":1.0000000001}';
    fs.writeFileSync(path.join(dir, 'near.json'), nearContent);
    await checkArtifact(
      dir,
      { path: 'near.json', bytes: Buffer.byteLength(nearContent), sha256: sha(nearContent) },
      {
        kind: 'json-fields',
        expected: { amount: 1 },
        absoluteTolerance: 5e-9,
        authority: 'Protected toBeCloseTo(expected, 8) control.',
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
test('all four random-name public controls bind actual exported module IDs rather than helper-only pools', async () => {
  const { protectedNameModuleFixtures, boundFixtureOracle } = await checker();
  const data = documents();
  const fixtures = await protectedNameModuleFixtures(root, data.oracles);
  assert.deepEqual(
    fixtures.map((fixture) => fixture.engineId),
    ['podcast-name-generator', 'band-name-generator', 'clan-name-generator', 'dnd-name-generator'],
  );
  for (const fixture of fixtures) {
    const engine = data.mapping.rows
      .flatMap((row) => row.engines)
      .find((item) => item.id === fixture.engineId);
    const selections = structuredClone(engine.oracle.selectedSourceCaseIndexes);
    await boundFixtureOracle(root, fixture, data.oracles, engine);
    assert.deepEqual(engine.oracle.selectedSourceCaseIndexes, selections);
  }
  const wrongTool = structuredClone(fixtures[0]);
  wrongTool.engineId = 'dice-roller';
  await assert.rejects(
    boundFixtureOracle(
      root,
      wrongTool,
      data.oracles,
      data.mapping.rows.flatMap((row) => row.engines).find((item) => item.id === 'dice-roller'),
    ),
    /names.*authority/,
  );
  const helperOnly = structuredClone(fixtures[2]);
  helperOnly.sourceCaseBinding.sourceCaseIndex = 49;
  await assert.rejects(
    boundFixtureOracle(
      root,
      helperOnly,
      data.oracles,
      data.mapping.rows
        .flatMap((row) => row.engines)
        .find((item) => item.id === 'clan-name-generator'),
    ),
    /names.*authority/,
  );
});
test('release refuses pending rows even when their metadata is valid', async () => {
  await assert.rejects(validate(documents(), { requireVerified: true }), /pending|unresolved/);
});
test('populated unknown IDs are refused even while pending', async () => {
  const data = documents();
  data.mapping.rows[0].engineIds[0] = 'invented-engine';
  await assert.rejects(validate(data), /canonical|engine/);
});
test('immutable193 classification and row identity cannot be substituted', async () => {
  const data = documents();
  data.mapping.rows[0].rowNumber = 2;
  await assert.rejects(validate(data), /row|duplicate/);
});
test('Markdown-only367 cannot be credited to a word counter', async () => {
  const data = documents();
  const engine = data.mapping.rows[0].engines[0];
  engine.oracle.selectedSourceCaseIndexes.push(367);
  engine.oracle.qualification.currentSourceCaseIndexes.push(367);
  await assert.rejects(validate(data), /367|selection/);
});
test('timer cases retain43and44 but refuse seating-only45', async () => {
  const data = documents();
  const engine = data.mapping.rows[164].engines[0];
  assert.deepEqual(engine.oracle.selectedSourceCaseIndexes, [43, 44]);
  engine.oracle.selectedSourceCaseIndexes.push(45);
  engine.oracle.qualification.currentSourceCaseIndexes.push(45);
  await assert.rejects(validate(data), /timer|selection/);
});
test('qualification duplicates must mirror actual selected cases', async () => {
  const data = documents();
  data.mapping.rows[0].engines[0].oracle.qualification.currentSourceCaseIndexes.push(367);
  await assert.rejects(validate(data), /qualification|selection/);
});
test('stale source pins refuse verification rather than silently refreshing', async () => {
  const data = documents();
  data.mapping.rows[0].engines[0].sourceBinding.pins[0].sha256 = '0'.repeat(64);
  await assert.rejects(validate(data), /stale|hash/);
});
test('a verified scalar cannot omit its full artifact or integrated source acceptance', async () => {
  const data = documents();
  data.mapping.rows[0].status = 'verified';
  data.mapping.rows[0].engines[0].status = 'verified';
  data.mapping.rows[0].engines[0].verification = { cases: [] };
  await assert.rejects(validate(data), /artifact|cases|SOURCE|gate/);
});
test('historical gate names cannot replace the actual owner gate resolver', async () => {
  const data = documents();
  data.mapping.rows[0].engines[0].requiredGateIds = ['invented-live-manual-gate'];
  await assert.rejects(validate(data), /gate/);
});
test('self-declared branch coverage cannot omit actual enum, selected case or runtime branches', async () => {
  const { requiredBranchKeys } = await checker();
  const branches = requiredBranchKeys(
    { surfaces: ['cli'], paramSchema: { language: { options: [{ value: 'json' }] } } },
    { oracle: { selectedSourceCaseIndexes: [7], expectedFixtureIndexes: [0] } },
  );
  assert.deepEqual(branches, [
    'adapter:cli:typed-params',
    'canonical-known-answer',
    'declared-fixture:0',
    'packed:cjs:current',
    'packed:cjs:node22.13',
    'packed:esm:current',
    'packed:esm:node22.13',
    'parameter:language="json"',
    'source-case:7',
  ]);
});
test('altered expected JSON cannot replace its protected independent literal fixture', async () => {
  const { boundFixtureOracle } = await checker();
  const data = documents();
  const fixture = data.oracles.executableFixtures[0];
  const engine = data.mapping.rows
    .flatMap((row) => row.engines)
    .find((item) => item.id === fixture.engineId);
  await boundFixtureOracle(root, fixture, data.oracles, engine);
  fixture.artifactOracles[0].expected.scheduledPayment = 999;
  await assert.rejects(
    boundFixtureOracle(root, fixture, data.oracles, engine),
    /protected independent literal/,
  );
});
test('full artifacts use independent expected values, never MIME or size alone', async () => {
  const { checkArtifact } = await checker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-oracle-'));
  try {
    fs.writeFileSync(path.join(dir, 'result.json'), '{"answer":42,"other":"retained"}');
    const artifact = {
      path: 'result.json',
      bytes: 32,
      sha256: sha(fs.readFileSync(path.join(dir, 'result.json'))),
    };
    artifact.bytes = fs.statSync(path.join(dir, artifact.path)).size;
    await checkArtifact(dir, artifact, {
      kind: 'json-fields',
      expected: { answer: 42 },
      authority: 'independent literal test control',
    });
    await assert.rejects(
      checkArtifact(dir, artifact, {
        kind: 'json-fields',
        expected: { answer: 41 },
        authority: 'independent literal test control',
      }),
      /answer/,
    );
    await assert.rejects(
      checkArtifact(dir, artifact, { kind: 'mime', expected: 'application/json' }),
      /oracle/,
    );
    await assert.rejects(
      checkArtifact(
        dir,
        { ...artifact, path: '../result.json' },
        { kind: 'json-fields', expected: { answer: 42 } },
      ),
      /path/,
    );
    await assert.rejects(
      checkArtifact(
        dir,
        { ...artifact, bytes: 0 },
        { kind: 'json-fields', expected: { answer: 42 } },
      ),
      /empty|bytes/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('a protected expected-empty control still requires the exact full artifact and source assertion', async () => {
  const { checkArtifact } = await checker();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-empty-oracle-'));
  const source = 'packages/core/test/utilities/text-developer.test.ts';
  const sourceBytes = fs.readFileSync(path.join(root, source));
  const assertionExpression =
    "expect(await output('remove-duplicate-lines-online', {}, '')).toBe('')";
  try {
    fs.mkdirSync(path.dirname(path.join(dir, source)), { recursive: true });
    fs.writeFileSync(path.join(dir, source), sourceBytes);
    fs.writeFileSync(path.join(dir, 'empty.txt'), '');
    const artifact = { path: 'empty.txt', bytes: 0, sha256: sha('') };
    const oracle = {
      kind: 'text-exact',
      expected: '',
      authority: 'Actual protected empty duplicate-lines output assertion',
      expectedEmptyControl: {
        engineId: 'remove-duplicate-lines-online',
        inputText: '',
        params: {},
        assertionExpression,
        sourcePin: { path: source, bytes: sourceBytes.length, sha256: sha(sourceBytes) },
      },
    };
    await checkArtifact(dir, artifact, oracle);
    await assert.rejects(
      checkArtifact(dir, artifact, { ...oracle, expectedEmptyControl: undefined }),
      /empty/,
    );
    await assert.rejects(checkArtifact(dir, { ...artifact, path: 'absent.txt' }, oracle), /ENOENT/);
    await assert.rejects(
      checkArtifact(dir, { ...artifact, sha256: '0'.repeat(64) }, oracle),
      /Stale/,
    );
    await assert.rejects(
      checkArtifact(dir, artifact, {
        ...oracle,
        expectedEmptyControl: { ...oracle.expectedEmptyControl, engineId: 'word-counter' },
      }),
      /engine|literal/,
    );
    await assert.rejects(
      checkArtifact(dir, artifact, {
        ...oracle,
        expectedEmptyControl: {
          ...oracle.expectedEmptyControl,
          assertionExpression:
            "expect(await output('remove-duplicate-lines-online', {}, 'not an original control')).toBe('')",
        },
      }),
      /source|assertion/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('empty negative controls cannot replace a meaningful nonempty canonical positive', async () => {
  const { requireNonemptyCanonicalCase } = await checker();
  assert.throws(
    () =>
      requireNonemptyCanonicalCase([
        { coveredBranches: ['canonical-known-answer'], artifacts: [{ bytes: 0 }] },
      ]),
    /nonempty canonical/,
  );
  assert.throws(
    () =>
      requireNonemptyCanonicalCase([
        { coveredBranches: ['empty-input'], artifacts: [{ bytes: 0 }] },
        { coveredBranches: ['other-branch'], artifacts: [{ bytes: 4 }] },
      ]),
    /nonempty canonical/,
  );
  requireNonemptyCanonicalCase([
    { coveredBranches: ['empty-input'], artifacts: [{ bytes: 0 }] },
    { coveredBranches: ['canonical-known-answer'], artifacts: [{ bytes: 4 }] },
  ]);
});

test('the empty control and nonempty canonical companion bind the same actual selected tool-output case', async () => {
  const { boundFixtureOracle } = await checker();
  const data = documents();
  const engine = data.mapping.rows
    .flatMap((row) => row.engines)
    .find((item) => item.id === 'remove-duplicate-lines-online');
  for (const key of ['duplicate-lines-empty', 'duplicate-lines-canonical']) {
    const fixture = data.oracles.executableFixtures.find((item) => item.key === key);
    assert(fixture);
    await boundFixtureOracle(root, fixture, data.oracles, engine);
    const altered = globalThis.structuredClone(fixture);
    altered.params = { trim: true };
    await assert.rejects(boundFixtureOracle(root, altered, data.oracles, engine), /deep-equal/);
    const unselected = globalThis.structuredClone(engine);
    unselected.oracle.selectedSourceCaseIndexes = [];
    await assert.rejects(
      boundFixtureOracle(root, fixture, data.oracles, unselected),
      /selected source case/,
    );
  }
});

test('all nineteen additional text vectors bind their protected actual case inputs and expected values', async () => {
  const { boundFixtureOracle } = await checker();
  const data = documents();
  const fixtures = data.oracles.executableFixtures.filter(
    (item) => item.qualificationKind === 'additional exact protected text vector',
  );
  assert.equal(fixtures.length, 19);
  for (const fixture of fixtures) {
    const engine = data.mapping.rows
      .flatMap((row) => row.engines)
      .find((item) => item.id === fixture.engineId);
    await boundFixtureOracle(root, fixture, data.oracles, engine);
    const altered = globalThis.structuredClone(fixture);
    altered.params.unrelated = true;
    await assert.rejects(
      boundFixtureOracle(root, altered, data.oracles, engine),
      /protected source|case input/,
    );
    const wrongExpected = globalThis.structuredClone(fixture);
    wrongExpected.artifactOracles[0].expected = 'invented';
    await assert.rejects(
      boundFixtureOracle(root, wrongExpected, data.oracles, engine),
      /protected source|expected/,
    );
  }
});

test('all six web-only controls bind their actual original inputs and full source/property authority', async () => {
  const { boundFixtureOracle } = await checker();
  const data = documents();
  const fixtures = data.oracles.executableFixtures.filter((item) => item.surface === 'web');
  assert.equal(fixtures.length, 6);
  for (const fixture of fixtures) {
    const engine = data.mapping.rows
      .flatMap((row) => row.engines)
      .find((item) => item.id === fixture.engineId);
    await boundFixtureOracle(root, fixture, data.oracles, engine);
    const wrong = globalThis.structuredClone(fixture);
    wrong.artifactOracles[0].authority = 'MIME/size substitute';
    await assert.rejects(boundFixtureOracle(root, wrong, data.oracles, engine), /Browser fixture/);
  }
});

test('an independent artifact checker refuses the producer owner before writing receipts', async () => {
  const { checkArtifactRun } = await checker();
  await assert.rejects(
    checkArtifactRun({
      root,
      directory: 'docs/catalog-artifacts/qualified-empty-current-0',
      owner: 'catalog_gap_inventory',
    }),
    /ownership must differ/,
  );
});
