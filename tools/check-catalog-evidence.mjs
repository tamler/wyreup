import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const CATALOG_FILES = Object.freeze({
  mapping: 'docs/CATALOG-INTEGRATION-MAPPING.json',
  oracles: 'docs/CATALOG-INTEGRATION-ORACLES.json',
  gates: 'docs/CATALOG-INTEGRATION-SOURCE-GATES.json',
});
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function fail(message) {
  throw new Error(message);
}
export function confinedPath(root, relative) {
  if (
    typeof relative !== 'string' ||
    !relative ||
    relative.includes('\\') ||
    relative.includes('\0') ||
    path.isAbsolute(relative) ||
    relative.split('/').some((part) => part === '..' || part === '.' || part === '')
  )
    fail(`Invalid evidence path: ${String(relative)}`);
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(path.resolve(root) + path.sep)) fail('Evidence path escapes root.');
  return absolute;
}
async function readOwned(root, relative) {
  const absolute = confinedPath(root, relative);
  const realRoot = await fs.realpath(root);
  const real = await fs.realpath(absolute);
  if (!real.startsWith(realRoot + path.sep))
    fail(`Evidence path resolves outside root: ${relative}`);
  const stat = await fs.stat(real);
  if (!stat.isFile()) fail(`Evidence path is not a file: ${relative}`);
  return fs.readFile(real);
}
export async function verifyPin(root, pin, { nonempty = false } = {}) {
  if (
    !pin ||
    !Number.isSafeInteger(pin.bytes) ||
    pin.bytes < 0 ||
    !/^[a-f0-9]{64}$/.test(pin.sha256)
  )
    fail('Malformed evidence pin.');
  if (nonempty && pin.bytes === 0) fail('Full artifact cannot be empty.');
  const bytes = await readOwned(root, pin.path);
  if (bytes.length !== pin.bytes || sha(bytes) !== pin.sha256)
    fail(`Stale hash/bytes: ${pin.path}`);
  return bytes;
}
function matchFields(actual, expected, tolerance, prefix = '$', absoluteTolerance) {
  if (
    typeof expected === 'number' &&
    (tolerance !== undefined || absoluteTolerance !== undefined)
  ) {
    if (
      typeof actual !== 'number' ||
      !Number.isFinite(actual) ||
      (absoluteTolerance !== undefined
        ? Math.abs(actual - expected) >= absoluteTolerance
        : Math.abs(actual - expected) > tolerance * Math.max(1, Math.abs(expected)))
    )
      fail(`Independent numeric oracle mismatch at ${prefix}`);
    return;
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual) !== Array.isArray(expected))
      fail(`Independent oracle shape mismatch at ${prefix}`);
    if (Array.isArray(expected) && actual.length !== expected.length)
      fail(`Independent array length mismatch at ${prefix}`);
    for (const [key, value] of Object.entries(expected))
      matchFields(actual[key], value, tolerance, `${prefix}.${key}`, absoluteTolerance);
    return;
  }
  if (!Object.is(actual, expected)) fail(`Independent oracle mismatch at ${prefix}`);
}
export async function checkArtifact(root, artifact, oracle) {
  const expectedEmpty = await qualifiesExpectedEmptyArtifact(root, oracle);
  const bytes = await verifyPin(root, artifact, { nonempty: !expectedEmpty });
  if (!oracle || typeof oracle.authority !== 'string' || !oracle.authority.trim())
    fail('Independent oracle authority is required.');
  if (oracle.kind === 'names-original-public-properties') {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
      oracle.count !== 12 ||
      oracle.distinctNames !== 12 ||
      oracle.noticeIncludes !== 'not been checked'
    )
      fail('Unrecognized protected public-name property control.');
    if (
      !Array.isArray(value.ideas) ||
      value.ideas.length !== oracle.count ||
      value.ideas.some((idea) => !idea || typeof idea.name !== 'string') ||
      new Set(value.ideas.map((idea) => idea.name)).size !== oracle.distinctNames ||
      typeof value.notice !== 'string' ||
      !value.notice.includes(oracle.noticeIncludes)
    )
      fail('Independent public-name count/uniqueness/notice oracle mismatch.');
  } else if (oracle.kind === 'pitch-original-melody') {
    const report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    assert.deepEqual(
      report.notes.map((note) => [note.id, note.note]),
      [
        ['n0', 57],
        ['n1', 69],
      ],
    );
    for (const [index, hz] of [220, 440].entries()) {
      const note = report.notes[index];
      if (
        ![note.frequency, note.start, note.end].every(Number.isFinite) ||
        Math.abs(note.frequency / hz - 1) >= 0.01 ||
        Math.abs(note.start - index) > 0.15 ||
        Math.abs(note.end - index - 1) > 0.15
      )
        fail('Original melody pitch/timing oracle mismatch.');
    }
  } else if (oracle.kind === 'midi-original-melody') {
    checkOriginalMelodyMidi(bytes);
  } else if (oracle.kind === 'json-fields') {
    if (
      !oracle.expected ||
      typeof oracle.expected !== 'object' ||
      !Object.keys(oracle.expected).length
    )
      fail('Nonempty independent JSON fields are required.');
    if (
      oracle.relativeTolerance !== undefined &&
      (!Number.isFinite(oracle.relativeTolerance) ||
        oracle.relativeTolerance < 0 ||
        oracle.relativeTolerance > 1e-9)
    )
      fail('Invalid independently specified tolerance.');
    if (
      oracle.absoluteTolerance !== undefined &&
      (oracle.absoluteTolerance !== 5e-9 || oracle.relativeTolerance !== undefined)
    )
      fail('Invalid protected planning precision.');
    matchFields(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      oracle.expected,
      oracle.relativeTolerance,
      '$',
      oracle.absoluteTolerance,
    );
  } else if (oracle.kind === 'text-exact') {
    if (typeof oracle.expected !== 'string' || (!oracle.expected.length && !expectedEmpty))
      fail('Nonempty independent text is required.');
    assert.equal(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      oracle.expected,
      'Independent full text oracle mismatch.',
    );
  } else if (oracle.kind === 'bytes-exact') {
    if (typeof oracle.expectedHex !== 'string' || !/^(?:[a-f0-9]{2})+$/.test(oracle.expectedHex))
      fail('Nonempty independent byte oracle required.');
    assert.equal(
      bytes.toString('hex'),
      oracle.expectedHex,
      'Independent full byte oracle mismatch.',
    );
  } else
    fail(
      `Unsupported independent oracle: ${String(oracle.kind)}; MIME/size is not semantic acceptance.`,
    );
}
function checkOriginalMelodyMidi(bytes) {
  if (bytes.length < 26 || bytes.length > 1024 * 1024) fail('Bounded original SMF size required.');
  assert.equal(bytes.subarray(0, 4).toString(), 'MThd');
  assert.equal(bytes.readUInt32BE(4), 6);
  assert.deepEqual(
    [bytes.readUInt16BE(8), bytes.readUInt16BE(10), bytes.readUInt16BE(12)],
    [0, 1, 480],
  );
  assert.equal(bytes.subarray(14, 18).toString(), 'MTrk');
  assert.equal(bytes.readUInt32BE(18), bytes.length - 22);
  let offset = 22,
    tick = 0,
    tempo = 0,
    signature = 0,
    ended = false;
  const notes = [],
    ticks = [];
  while (offset < bytes.length) {
    let delta = 0,
      length = 0,
      byte;
    do {
      if (offset >= bytes.length || ++length > 4) fail('Malformed SMF delta.');
      byte = bytes[offset++];
      delta = delta * 128 + (byte & 127);
    } while (byte & 128);
    tick += delta;
    const status = bytes[offset++];
    if (status === 255) {
      const type = bytes[offset++],
        count = bytes[offset++];
      if (offset + count > bytes.length) fail('Truncated SMF metadata.');
      if (type === 81) {
        assert.equal(count, 3);
        assert.equal(bytes.readUIntBE(offset, 3), 500000);
        tempo++;
      } else if (type === 88) {
        assert.equal(count, 4);
        assert.deepEqual([...bytes.subarray(offset, offset + count)], [4, 2, 24, 8]);
        signature++;
      } else {
        assert.equal(type, 47);
        assert.equal(count, 0);
        ended = true;
      }
      offset += count;
    } else {
      if (![128, 144].includes(status) || offset + 2 > bytes.length)
        fail('Unsupported/truncated original melody note event.');
      const note = bytes[offset++],
        velocity = bytes[offset++];
      if (note > 127 || velocity > 127 || (status === 144 ? velocity === 0 : velocity !== 0))
        fail('Invalid original melody note/velocity.');
      notes.push([status === 144, note]);
      ticks.push(tick);
    }
    if (ended && offset !== bytes.length) fail('SMF has data after final EOT.');
  }
  assert.equal(ended, true);
  assert.equal(tempo, 1);
  assert.equal(signature, 1);
  assert.deepEqual(notes, [
    [true, 57],
    [false, 57],
    [true, 69],
    [false, 69],
  ]);
  for (const [index, seconds] of [0, 1, 1, 2].entries())
    if (Math.abs(ticks[index] - seconds * 960) > 144)
      fail('Original SMF note timing oracle mismatch.');
}
export async function qualifiesExpectedEmptyArtifact(root, oracle) {
  if (!oracle?.expectedEmptyControl) return false;
  if (oracle.kind !== 'text-exact' || oracle.expected !== '')
    fail('Expected-empty control must declare its exact empty text output.');
  await validateProtectedToolOutputControl(root, oracle.expectedEmptyControl, oracle.expected);
  return true;
}
async function validateProtectedToolOutputControl(root, control, expected) {
  if (
    control.engineId !== 'remove-duplicate-lines-online' ||
    typeof control.inputText !== 'string' ||
    typeof expected !== 'string' ||
    (expected === '' && control.inputText !== '') ||
    !control.params ||
    Object.keys(control.params).length ||
    control.sourcePin?.path !== 'packages/core/test/utilities/text-developer.test.ts' ||
    typeof control.assertionExpression !== 'string'
  )
    fail('Expected-empty engine/input literal is outside the protected control.');
  const bytes = await verifyPin(root, control.sourcePin, { nonempty: true });
  if (!bytes.toString('utf8').includes(control.assertionExpression))
    fail('Expected-empty assertion is absent from its pinned source.');
  const ts = createRequire(import.meta.url)('typescript');
  const ast = ts.createSourceFile(
    'empty-control.ts',
    `${control.assertionExpression};`,
    ts.ScriptTarget.Latest,
    true,
  );
  const statement = ast.statements[0];
  const assertion = statement && ts.isExpressionStatement(statement) ? statement.expression : null;
  const call =
    assertion &&
    ts.isCallExpression(assertion) &&
    ts.isPropertyAccessExpression(assertion.expression)
      ? assertion.expression
      : null;
  const expectCall = call && ts.isCallExpression(call.expression) ? call.expression : null;
  const awaited = expectCall?.arguments[0];
  const outputCall =
    awaited && ts.isAwaitExpression(awaited) && ts.isCallExpression(awaited.expression)
      ? awaited.expression
      : null;
  if (
    ast.parseDiagnostics.length ||
    ast.statements.length !== 1 ||
    !assertion ||
    !call ||
    call.name.text !== 'toBe' ||
    assertion.arguments.length !== 1 ||
    !ts.isStringLiteralLike(assertion.arguments[0]) ||
    assertion.arguments[0].text !== expected ||
    !expectCall ||
    !ts.isIdentifier(expectCall.expression) ||
    expectCall.expression.text !== 'expect' ||
    expectCall.arguments.length !== 1 ||
    !outputCall ||
    !ts.isIdentifier(outputCall.expression) ||
    outputCall.expression.text !== 'output' ||
    outputCall.arguments.length !== 3 ||
    !ts.isStringLiteralLike(outputCall.arguments[0]) ||
    outputCall.arguments[0].text !== control.engineId ||
    !ts.isObjectLiteralExpression(outputCall.arguments[1]) ||
    outputCall.arguments[1].properties.length !== 0 ||
    !ts.isStringLiteralLike(outputCall.arguments[2]) ||
    outputCall.arguments[2].text !== control.inputText
  )
    fail('Expected-empty assertion must be the exact protected literal tool-output control.');
}
export function requireNonemptyCanonicalCase(cases) {
  if (
    !cases.some(
      (item) =>
        item.coveredBranches?.includes('canonical-known-answer') &&
        item.artifacts?.some(
          (artifact) => Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0,
        ),
    )
  )
    fail('Each verified engine requires a meaningful nonempty canonical positive artifact.');
}
async function validateCommandReceipt(root, pin, role, engineId, bindingDigest) {
  const receipt = JSON.parse(await verifyPin(root, pin, { nonempty: true }));
  if (
    receipt.role !== role ||
    receipt.engineId !== engineId ||
    receipt.exitCode !== 0 ||
    receipt.sourceBindingDigest !== bindingDigest
  )
    fail(`Missing/nonzero/stale ${role} receipt for ${engineId}`);
  if (
    !Array.isArray(receipt.command) ||
    receipt.command.length < 2 ||
    receipt.command.some((item) => typeof item !== 'string' || !item)
  )
    fail('Literal executable/argument command is required.');
  if (!Number.isSafeInteger(receipt.caseCount) || receipt.caseCount < 1)
    fail('Zero-case command cannot verify a row.');
  if (
    typeof receipt.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(receipt.startedAt)) ||
    typeof receipt.finishedAt !== 'string' ||
    Date.parse(receipt.finishedAt) < Date.parse(receipt.startedAt)
  )
    fail('Actual command timing is required.');
  if (role === 'checker' && receipt.owner === receipt.producerOwner)
    fail('Producer and independent checker ownership must differ.');
  if (typeof receipt.owner !== 'string' || !receipt.owner) fail('Command owner is required.');
  await verifyPin(root, receipt.log, { nonempty: true });
  for (const item of receipt.commandSourcePins ?? [])
    await verifyPin(root, item, { nonempty: true });
  if (!receipt.commandSourcePins?.length)
    fail('Actual executable/check script source pins required.');
  return receipt;
}
export function sourceBindingDigest(binding) {
  return sha(JSON.stringify(binding));
}
export function requiredBranchKeys(tool, engine) {
  const branches = ['canonical-known-answer'];
  for (const [key, field] of Object.entries(tool.paramSchema ?? {})) {
    for (const option of field.options ?? [])
      branches.push(`parameter:${key}=${JSON.stringify(option.value)}`);
  }
  for (const index of engine.oracle.selectedSourceCaseIndexes)
    branches.push(`source-case:${index}`);
  for (const index of engine.oracle.expectedFixtureIndexes)
    branches.push(`declared-fixture:${index}`);
  const surfaces = tool.surfaces ?? ['web', 'cli', 'mcp'];
  if (surfaces.includes('cli') || surfaces.includes('mcp')) {
    for (const format of ['esm', 'cjs'])
      for (const runtime of ['current', 'node22.13']) branches.push(`packed:${format}:${runtime}`);
    for (const surface of ['cli', 'mcp'])
      if (surfaces.includes(surface)) branches.push(`adapter:${surface}:typed-params`);
  }
  if (surfaces.includes('web'))
    branches.push('browser:genuine-production:desktop', 'browser:genuine-production:mobile');
  return [...new Set(branches)].sort();
}
export async function boundFixtureOracle(root, authority, oracles, engine) {
  if (authority.qualificationKind === 'supplemental original public names property control') {
    const fixtures = await protectedNameModuleFixtures(root, oracles);
    if (
      authority.engineId !== engine.id ||
      !fixtures.some((fixture) => isDeepStrictEqual(fixture, authority))
    )
      fail('Protected public names fixture differs from actual module/source/property authority.');
    return;
  }
  if (authority.qualificationKind === 'additional exact protected planning vector') {
    const candidates = await protectedPlanningCaseCandidates(root, oracles, engine);
    if (
      !candidates.some(
        (candidate) =>
          isDeepStrictEqual(candidate.binding, authority.sourceCaseBinding) &&
          isDeepStrictEqual(candidate.params, authority.params) &&
          isDeepStrictEqual(candidate.oracle, {
            kind: authority.artifactOracles?.[0]?.kind,
            expected: authority.artifactOracles?.[0]?.expected,
            ...(authority.artifactOracles?.[0]?.absoluteTolerance === undefined
              ? {}
              : { absoluteTolerance: authority.artifactOracles[0].absoluteTolerance }),
          }) &&
          authority.artifactOracles.length === 1 &&
          authority.inputs.length === 0 &&
          isDeepStrictEqual(authority.authorityPins, [candidate.binding.sourcePin]),
      )
    )
      fail('Protected planning fixture differs from actual input/expected authority.');
    return;
  }
  if (authority.qualificationKind === 'genuine browser fixed independent control') {
    const candidates = await protectedBrowserFixtures(root);
    if (
      !candidates.some((candidate) => isDeepStrictEqual(candidate, authority)) ||
      authority.engineId !== engine.id
    )
      fail('Browser fixture differs from its actual original input/source/property authority.');
    return;
  }
  if (authority.qualificationKind === 'additional exact protected text vector') {
    const candidates = await protectedTextCaseCandidates(root, oracles, engine);
    if (
      !authority.sourceCaseBinding ||
      !candidates.some(
        (candidate) =>
          isDeepStrictEqual(candidate.binding, authority.sourceCaseBinding) &&
          isDeepStrictEqual(candidate.params, authority.params) &&
          candidate.text === authority.inputs?.[0]?.text &&
          authority.inputs.length === 1 &&
          isDeepStrictEqual(candidate.oracle, {
            kind: authority.artifactOracles?.[0]?.kind,
            expected: authority.artifactOracles?.[0]?.expected,
          }) &&
          authority.artifactOracles.length === 1 &&
          isDeepStrictEqual(authority.authorityPins, [candidate.binding.sourcePin]),
      )
    )
      fail(
        'Additional text fixture differs from its protected source case input/expected authority.',
      );
    return;
  }
  if (
    authority.toolOutputControl ||
    authority.artifactOracles?.some((oracle) => oracle.expectedEmptyControl)
  ) {
    if (
      authority.artifactOracles.length !== 1 ||
      !engine.oracle.selectedSourceCaseIndexes.includes(authority.sourceCaseIndex)
    )
      fail('Expected-empty fixture must bind its actual selected source case.');
    const oracle = authority.artifactOracles[0];
    if (oracle.kind !== 'text-exact')
      fail('Protected literal tool output needs its exact text oracle.');
    const control = authority.toolOutputControl ?? oracle.expectedEmptyControl;
    await validateProtectedToolOutputControl(root, control, oracle.expected);
    if (oracle.expected === '') {
      assert.deepEqual(oracle.expectedEmptyControl, control);
      await qualifiesExpectedEmptyArtifact(root, oracle);
    }
    const sourceCase = oracles.sourceCaseCatalog[authority.sourceCaseIndex];
    if (
      !sourceCase ||
      sourceCase.source !== control.sourcePin.path ||
      sourceCase.sourceSha256 !== control.sourcePin.sha256 ||
      !sourceCase.exactCaseBody.includes(control.assertionExpression) ||
      engine.id !== control.engineId
    )
      fail('Expected-empty source case/engine authority differs from the protected catalog.');
    assert.deepEqual(authority.params, control.params);
    assert.deepEqual(authority.inputs, [
      { name: 'fixed.txt', mime: 'text/plain', text: control.inputText },
    ]);
    assert.deepEqual(authority.authorityPins, [control.sourcePin]);
    return;
  }
  if (
    !Number.isSafeInteger(authority.fixtureIndex) ||
    !engine.oracle.expectedFixtureIndexes.includes(authority.fixtureIndex)
  )
    fail('Executable fixture must belong to this actual row/engine authority.');
  const fixture = oracles.declaredFixtureCatalog[authority.fixtureIndex];
  if (
    !fixture ||
    fixture.engineId !== engine.id ||
    authority.key !== `declared-fixture-${authority.fixtureIndex}`
  )
    fail('Executable oracle fixture identity mismatch.');
  const sourceBytes = await readOwned(root, fixture.source);
  if (
    sha(sourceBytes) !== fixture.sourceSha256 ||
    !sourceBytes.toString('utf8').includes(fixture.exactFixtureBody)
  )
    fail('Independent literal fixture body/source is stale or substituted.');
  const ts = createRequire(path.join(root, 'package.json'))('typescript');
  const ast = ts.createSourceFile(
    'expected.ts',
    `(${fixture.expectedExpression});`,
    ts.ScriptTarget.Latest,
    true,
  );
  if (ast.parseDiagnostics.length || !ts.isExpressionStatement(ast.statements[0]))
    fail('Malformed independent literal fixture.');
  function literal(node) {
    if (ts.isParenthesizedExpression(node)) return literal(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand)
    )
      return -Number(node.operand.text);
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isObjectLiteralExpression(node)) {
      const value = {};
      for (const item of node.properties) {
        if (
          !ts.isPropertyAssignment(item) ||
          !(ts.isIdentifier(item.name) || ts.isStringLiteralLike(item.name))
        )
          fail('Independent expected record must be literal data.');
        if (['__proto__', 'prototype', 'constructor'].includes(item.name.text))
          fail('Unsafe independent literal key.');
        value[item.name.text] = literal(item.initializer);
      }
      return value;
    }
    fail('Independent fixture expects literal data; no eval/producer-derived expected fallback.');
  }
  if (authority.artifactOracles.length !== 1 || authority.artifactOracles[0].kind !== 'json-fields')
    fail('Declared scalar fixture requires its independent JSON field oracle.');
  assert.deepEqual(
    authority.artifactOracles[0].expected,
    literal(ast.statements[0].expression),
    'Executable expected values must match the protected independent literal fixture.',
  );
  const tolerance =
    fixture.source.endsWith('/building.test.ts') || fixture.source.endsWith('/hardware.test.ts')
      ? 1e-9
      : undefined;
  assert.equal(
    authority.artifactOracles[0].relativeTolerance,
    tolerance,
    'Tolerance must match the original independent source authority.',
  );
}
export async function protectedBrowserFixtures(root) {
  const source = 'packages/web/test/catalog-baseline-browser.test.ts';
  const bytes = await readOwned(root, source);
  const sourcePin = { path: source, bytes: bytes.length, sha256: sha(bytes) };
  const ts = createRequire(import.meta.url)('typescript');
  const ast = ts.createSourceFile(
    'browser-controls.ts',
    bytes.toString('utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  if (ast.parseDiagnostics.length) fail('Actual browser control source is invalid.');
  const cases = new Map();
  function walk(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'it' &&
      ts.isArrowFunction(node.arguments[1])
    ) {
      const body = node.arguments[1].body;
      let id;
      function findPage(child) {
        if (
          ts.isCallExpression(child) &&
          ts.isIdentifier(child.expression) &&
          child.expression.text === 'pageFor' &&
          ts.isStringLiteralLike(child.arguments[0])
        )
          id = child.arguments[0].text;
        ts.forEachChild(child, findPage);
      }
      findPage(body);
      if (id) cases.set(id, { node, body });
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  function literal(node) {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
      return -literal(node.operand);
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isObjectLiteralExpression(node))
      return Object.fromEntries(
        node.properties.map((property) => {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name))
            throw new Error('Nonliteral browser property.');
          return [property.name.text, literal(property.initializer)];
        }),
      );
    throw new Error('Browser expected value is not literal data.');
  }
  async function pin(relative) {
    const data = await readOwned(root, relative);
    return { path: relative, bytes: data.length, sha256: sha(data) };
  }
  const fixtures = [];
  for (const [engineId, inputPath] of [
    ['stopwatch', 'packages/core/test/fixtures/planning-stopwatch-session.json'],
    ['countdown-timer', 'packages/core/test/fixtures/planning-countdown-session.json'],
    ['wedding-seating-chart-builder', 'packages/core/test/fixtures/planning-seating-plan.json'],
    ['gamepad-tester', null],
    ['touchscreen-dead-zone-tester', null],
    ['mp3-to-midi', 'packages/core/test/fixtures/catalog-files/melody-220-440.mp3'],
  ]) {
    const sourceCase = cases.get(engineId);
    if (!sourceCase) fail(`Actual genuine browser control absent: ${engineId}`);
    const expectations = [];
    const declarations = new Map();
    function collect(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        declarations.set(node.name.text, node.initializer);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ['toEqual', 'toMatchObject'].includes(node.expression.name.text) &&
        node.arguments.length === 1
      ) {
        try {
          const expected = node.arguments[0];
          const value = literal(
            ts.isIdentifier(expected) ? declarations.get(expected.text) : expected,
          );
          if (value && !Array.isArray(value) && typeof value === 'object') expectations.push(value);
        } catch {
          /* Nonliteral assertions remain in the original genuine browser test. */
        }
      }
      ts.forEachChild(node, collect);
    }
    collect(sourceCase.body);
    let artifactOracles;
    const authority = `${source}: ${engineId} actual fixed independent browser assertions and original input`;
    if (engineId === 'stopwatch')
      artifactOracles = [{ kind: 'json-fields', expected: expectations[0], authority }];
    if (engineId === 'countdown-timer')
      artifactOracles = expectations
        .slice(0, 2)
        .map((expected) => ({ kind: 'json-fields', expected, authority }));
    if (engineId === 'wedding-seating-chart-builder')
      artifactOracles = [
        { kind: 'json-fields', expected: expectations[0], authority },
        {
          kind: 'text-exact',
          expected:
            '"guestId","guest","tableId","table"\r\n"guest1","Alex","table1","Friends"\r\n"guest2","Alex","","Unassigned"',
          authority: `${authority}; independent fixed guest/reference records and reviewed RFC4180 quoted CSV header/order/unassigned contract`,
        },
      ];
    if (engineId === 'gamepad-tester')
      artifactOracles = [
        { kind: 'json-fields', expected: { devices: [expectations[0]] }, authority },
      ];
    if (engineId === 'touchscreen-dead-zone-tester')
      artifactOracles = [
        { kind: 'json-fields', expected: expectations[0], authority },
        { kind: 'json-fields', expected: expectations[0], authority, equivalentArtifactIndex: 0 },
      ];
    if (engineId === 'mp3-to-midi')
      artifactOracles = [
        { kind: 'pitch-original-melody', authority },
        { kind: 'midi-original-melody', authority },
      ];
    const inputPins = inputPath ? [await pin(inputPath)] : [];
    if (engineId === 'mp3-to-midi')
      inputPins.push(await pin('packages/core/test/fixtures/catalog-files/mp3-provenance.md'));
    fixtures.push({
      key: `browser-fixed-${engineId}`,
      engineId,
      surface: 'web',
      qualificationKind: 'genuine browser fixed independent control',
      sourceCaseBinding: {
        sourcePin,
        exactCaseBody: sourceCase.node.getText(ast),
        exactCaseBodySha256: sha(sourceCase.node.getText(ast)),
      },
      authorityPins: [sourcePin, ...inputPins],
      originalInputPins: inputPins,
      artifactOracles,
      scope:
        'Fixed genuine browser workflow only; hardware controls are exposed-API software tests. Other states/mobile/package/current integrated SOURCE and physical devices remain pending.',
    });
  }
  return fixtures;
}
export async function checkFixtureArtifacts(root, artifacts, authority) {
  if (!Array.isArray(artifacts) || artifacts.length !== authority.artifactOracles.length)
    fail('Complete emitted artifact list differs from independent fixture authority.');
  for (const [index, artifact] of artifacts.entries()) {
    const oracle = authority.artifactOracles[index];
    await checkArtifact(root, artifact, oracle);
    if (oracle.equivalentArtifactIndex !== undefined) {
      if (
        !Number.isSafeInteger(oracle.equivalentArtifactIndex) ||
        oracle.equivalentArtifactIndex < 0 ||
        oracle.equivalentArtifactIndex >= index
      )
        fail('Invalid artifact equivalence control.');
      assert.deepEqual(
        await verifyPin(root, artifact),
        await verifyPin(root, artifacts[oracle.equivalentArtifactIndex]),
        'Full sealed-session bytes changed.',
      );
    }
  }
}
export async function protectedNameModuleFixtures(root, oracles) {
  const source = 'packages/core/test/utilities-names.test.ts';
  const moduleSource = 'packages/core/src/utilities/names.ts';
  const bytes = await readOwned(root, source);
  const moduleBytes = await readOwned(root, moduleSource);
  const sourcePin = { path: source, bytes: bytes.length, sha256: sha(bytes) };
  const modulePin = { path: moduleSource, bytes: moduleBytes.length, sha256: sha(moduleBytes) };
  const ts = createRequire(import.meta.url)('typescript');
  const ast = ts.createSourceFile(source, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  const moduleAst = ts.createSourceFile(
    moduleSource,
    moduleBytes.toString('utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  if (ast.parseDiagnostics.length || moduleAst.parseDiagnostics.length)
    fail('Invalid names source syntax.');
  const actualImport = ast.statements.find(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === '../src/utilities/names.js',
  );
  if (
    !actualImport?.importClause?.namedBindings ||
    !ts.isNamedImports(actualImport.importClause.namedBindings) ||
    !actualImport.importClause.namedBindings.elements.some(
      (item) => item.name.text === 'nameTools' && !item.propertyName,
    )
  )
    fail('Original names property case must import the actual nameTools export.');
  const namesDeclaration = moduleAst.statements
    .flatMap((statement) =>
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)
        ? [...statement.declarationList.declarations]
        : [],
    )
    .find(
      (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === 'nameTools',
    );
  if (
    !namesDeclaration?.initializer ||
    !ts.isArrayLiteralExpression(namesDeclaration.initializer) ||
    namesDeclaration.initializer.elements.length !== 4
  )
    fail('Actual names public export must be its four literal module definitions.');
  const generator = moduleAst.statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === 'generator',
  );
  let defaultExpression;
  function walk(node, visit) {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  }
  walk(generator, (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'defaults'
    )
      defaultExpression = node.initializer.getText(moduleAst);
  });
  if (defaultExpression !== "{ count: 12, ...(!character ? { topic: '' } : {}), ...defaults }")
    fail('Actual names default projection changed; refusing inferred defaults.');
  const sourceCaseIndex = 50;
  const sourceCase = oracles.sourceCaseCatalog[sourceCaseIndex];
  if (
    sourceCase?.source !== source ||
    sourceCase.sourceSha256 !== sourcePin.sha256 ||
    !bytes.toString('utf8').includes(sourceCase.exactCaseBody)
  )
    fail('Original public names source case is stale.');
  const caseAst = ts.createSourceFile(
    'names-public-case.ts',
    sourceCase.exactCaseBody + ';',
    ts.ScriptTarget.Latest,
    true,
  );
  const caseCall = caseAst.statements[0]?.expression;
  if (caseAst.parseDiagnostics.length || !caseCall || !ts.isCallExpression(caseCall))
    fail('Malformed original public names case.');
  const callback = caseCall.arguments[1];
  if (!callback || !ts.isArrowFunction(callback)) fail('Original public names callback missing.');
  const loop = callback.body.statements?.find(
    (statement) =>
      ts.isForOfStatement(statement) &&
      ts.isIdentifier(statement.expression) &&
      statement.expression.text === 'nameTools',
  );
  if (
    !loop ||
    !ts.isVariableDeclarationList(loop.initializer) ||
    loop.initializer.declarations.length !== 1 ||
    loop.initializer.declarations[0].name.getText(caseAst) !== 'tool'
  )
    fail('Public names control must iterate actual imported modules.');
  const requiredExpressions = [
    "tool.run([], tool.defaults, { signal: new AbortController().signal, executionId: 'names-test', cache: new Map(), onProgress: () => {} })",
    'JSON.parse(await blobs[0]!.text())',
    'expect(result.ideas).toHaveLength(12)',
    'expect(new Set(result.ideas.map(row => row.name)).size).toBe(12)',
    "expect(result.notice).toContain('not been checked')",
  ];
  const actualExpressions = new Set();
  walk(loop.statement, (node) => {
    if (ts.isCallExpression(node)) actualExpressions.add(node.getText(caseAst));
  });
  for (const expression of requiredExpressions)
    if (!actualExpressions.has(expression))
      fail('Actual public names property assertion/run changed.');
  function literal(node) {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isObjectLiteralExpression(node))
      return Object.fromEntries(
        node.properties.map((property) => {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name))
            fail('Nonliteral names default.');
          return [property.name.text, literal(property.initializer)];
        }),
      );
    fail('Unsupported names literal default.');
  }
  return namesDeclaration.initializer.elements.map((node) => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== 'generator' ||
      node.arguments.length !== 4 ||
      !ts.isStringLiteral(node.arguments[0])
    )
      fail('Public names IDs must come from literal actual generator calls.');
    const engineId = node.arguments[0].text;
    const params = {
      count: 12,
      ...(engineId === 'dnd-name-generator' ? {} : { topic: '' }),
      ...literal(node.arguments[2]),
    };
    return {
      key: `protected-public-names-${engineId}`,
      engineId,
      params,
      inputs: [],
      usesPinnedDefaults: true,
      qualificationKind: 'supplemental original public names property control',
      sourceCaseBinding: {
        sourceCaseIndex,
        sourcePin,
        modulePin,
        exactCaseBodySha256: sha(sourceCase.exactCaseBody),
        actualImportExpression: actualImport.getText(ast),
        actualModuleDefinitionExpression: node.getText(moduleAst),
        publicRunAndAssertions: requiredExpressions,
      },
      supplementalSourceCaseCoverage: {
        sourceCaseIndex,
        role: 'Actual imported nameTools public-module loop; original helper pool selections are retained separately.',
      },
      authorityPins: [sourcePin, modulePin],
      artifactOracles: [
        {
          kind: 'names-original-public-properties',
          count: 12,
          distinctNames: 12,
          noticeIncludes: 'not been checked',
          authority:
            'Original case50 actual public-module random outputs: independent count, uniqueness and availability notice; no fixed name strings or RNG override.',
        },
      ],
      coveredBranches: ['canonical-known-answer'],
    };
  });
}
export async function protectedPlanningCaseCandidates(root, oracles, engine) {
  const source = 'packages/core/test/utilities-planning.test.ts';
  const bytes = await readOwned(root, source);
  const sourcePin = { path: source, bytes: bytes.length, sha256: sha(bytes) };
  const ts = createRequire(import.meta.url)('typescript');
  const whole = ts.createSourceFile(source, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  const nearDefinition = whole.statements
    .flatMap((statement) =>
      ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
    )
    .find((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === 'near');
  if (
    !nearDefinition ||
    !nearDefinition.initializer ||
    nearDefinition.initializer.getText(whole) !==
      '(actual: unknown, expected: number) => expect(actual).toBeCloseTo(expected, 8)'
  )
    fail('Protected planning near helper precision changed.');
  const candidates = [];
  function unwrap(node) {
    while (
      node &&
      (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node))
    )
      node = node.expression;
    return node;
  }
  function literal(node) {
    node = unwrap(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand)
    )
      return -Number(node.operand.text);
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
    if (ts.isObjectLiteralExpression(node))
      return Object.fromEntries(
        node.properties.map((property) => {
          if (
            !ts.isPropertyAssignment(property) ||
            !(ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ||
            ['__proto__', 'constructor', 'prototype'].includes(property.name.text)
          )
            throw new Error('Nonliteral planning property.');
          return [property.name.text, literal(property.initializer)];
        }),
      );
    throw new Error('Planning expected values must be independent literal data.');
  }
  for (const sourceCaseIndex of engine.oracle.selectedSourceCaseIndexes) {
    const sourceCase = oracles.sourceCaseCatalog[sourceCaseIndex];
    if (sourceCase.source !== source) continue;
    if (
      sourceCase.sourceSha256 !== sourcePin.sha256 ||
      !bytes.toString('utf8').includes(sourceCase.exactCaseBody)
    )
      fail('Protected planning source case is stale.');
    const ast = ts.createSourceFile(
      'planning-case.ts',
      sourceCase.exactCaseBody + ';',
      ts.ScriptTarget.Latest,
      true,
    );
    if (
      ast.parseDiagnostics.length ||
      ast.statements.length !== 1 ||
      !ts.isExpressionStatement(ast.statements[0])
    )
      fail('Malformed protected planning case.');
    const call = ast.statements[0].expression;
    if (
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      call.expression.text !== 'it'
    )
      continue;
    const callback = call.arguments[1];
    if (!callback || !ts.isArrowFunction(callback)) continue;
    const declarations = new Map();
    function walk(node, visit) {
      if (
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node)
      )
        return;
      visit(node);
      ts.forEachChild(node, (child) => walk(child, visit));
    }
    walk(callback.body, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        declarations.set(
          node.name.text,
          declarations.has(node.name.text) ? null : node.initializer,
        );
    });
    function producer(node, seen = new Set()) {
      node = unwrap(node);
      if (ts.isIdentifier(node) && declarations.get(node.text) && !seen.has(node.text)) {
        const next = new Set(seen);
        next.add(node.text);
        return producer(declarations.get(node.text), next);
      }
      return ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'run'
        ? node
        : undefined;
    }
    walk(callback.body, (node) => {
      let run, expected, absoluteTolerance;
      try {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'near' &&
          node.arguments.length === 2
        ) {
          const field = unwrap(node.arguments[0]);
          if (!ts.isPropertyAccessExpression(field)) return;
          run = producer(field.expression);
          const value = literal(node.arguments[1]);
          if (typeof value !== 'number') return;
          expected = { [field.name.text]: value };
          absoluteTolerance = 5e-9;
        } else if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ['toMatchObject', 'toEqual', 'toBe'].includes(node.expression.name.text) &&
          node.arguments.length === 1
        ) {
          const expectCall = node.expression.expression;
          if (
            !ts.isCallExpression(expectCall) ||
            !ts.isIdentifier(expectCall.expression) ||
            expectCall.expression.text !== 'expect' ||
            expectCall.arguments.length !== 1
          )
            return;
          const subject = unwrap(expectCall.arguments[0]);
          if (ts.isPropertyAccessExpression(subject)) {
            run = producer(subject.expression);
            expected = { [subject.name.text]: literal(node.arguments[0]) };
          } else {
            run = producer(subject);
            expected = literal(node.arguments[0]);
          }
        }
        if (
          !run ||
          run.arguments.length < 1 ||
          run.arguments.length > 2 ||
          literal(run.arguments[0]) !== engine.id
        )
          return;
        const params = run.arguments[1] ? literal(run.arguments[1]) : {};
        if (
          !expected ||
          typeof expected !== 'object' ||
          !Object.keys(expected).length ||
          !params ||
          Array.isArray(params) ||
          typeof params !== 'object'
        )
          return;
        candidates.push({
          params,
          oracle: {
            kind: 'json-fields',
            expected,
            ...(absoluteTolerance === undefined ? {} : { absoluteTolerance }),
          },
          binding: {
            sourceCaseIndex,
            sourcePin,
            exactCaseBodySha256: sha(sourceCase.exactCaseBody),
            assertionExpression: node.getText(ast),
            producerExpression: run.getText(ast),
          },
        });
      } catch {
        /* Nonliteral and helper-only controls remain protected but are not executable fixture candidates. */
      }
    });
  }
  return candidates;
}
export async function protectedTextCaseCandidates(root, oracles, engine) {
  const families = {
    'word-counter': [
      'packages/core/test/tools/word-counter/word-counter-extension.test.ts',
      'countWordText',
    ],
    'json-formatter': [
      'packages/core/test/tools/json-formatter/json-formatter-extension.test.ts',
      'formatJsonText',
    ],
    'code-beautifier': ['packages/core/test/utilities/code-beautifier.test.ts', 'beautifyCode'],
    'number-base-converter': [
      'packages/core/test/tools/number-base-converter/extensions.test.ts',
      'run',
    ],
    'json-path': ['packages/core/test/tools/json-path/json-path.test.ts', 'run'],
  };
  const family = families[engine.id];
  if (!family) fail('No protected text case family exists for this engine.');
  const sourceBytes = await readOwned(root, family[0]);
  const sourcePin = { path: family[0], bytes: sourceBytes.length, sha256: sha(sourceBytes) };
  const ts = createRequire(import.meta.url)('typescript');
  const candidates = [];
  function unwrapped(node) {
    while (
      node &&
      (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isAwaitExpression(node))
    )
      node = node.expression;
    return node;
  }
  function literal(node, env) {
    node = unwrapped(node);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (node.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isIdentifier(node) && Object.hasOwn(env, node.text)) return env[node.text];
    if (ts.isArrayLiteralExpression(node))
      return node.elements.map((element) => literal(element, env));
    if (ts.isObjectLiteralExpression(node)) {
      const out = {};
      for (const property of node.properties) {
        if (ts.isShorthandPropertyAssignment(property))
          out[property.name.text] = literal(property.name, env);
        else if (
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))
        ) {
          if (['__proto__', 'constructor', 'prototype'].includes(property.name.text))
            throw new Error('Non-data key');
          out[property.name.text] = literal(property.initializer, env);
        } else throw new Error('Nonliteral property');
      }
      return out;
    }
    throw new Error('Not a protected literal expression.');
  }
  for (const index of engine.oracle.selectedSourceCaseIndexes) {
    const sourceCase = oracles.sourceCaseCatalog[index];
    if (sourceCase.source !== family[0]) continue;
    if (
      sourceCase.sourceSha256 !== sourcePin.sha256 ||
      !sourceBytes.toString('utf8').includes(sourceCase.exactCaseBody)
    )
      fail('Protected source case changed; refusing stale text fixture authority.');
    const ast = ts.createSourceFile(
      'protected-case.ts',
      sourceCase.exactCaseBody + ';',
      ts.ScriptTarget.Latest,
      true,
    );
    if (
      ast.parseDiagnostics.length ||
      ast.statements.length !== 1 ||
      !ts.isExpressionStatement(ast.statements[0])
    )
      fail('Malformed protected case.');
    const caseCall = ast.statements[0].expression;
    if (!ts.isCallExpression(caseCall)) fail('Protected case is not an actual test call.');
    const callback = caseCall.arguments[1];
    if (!callback || !ts.isArrowFunction(callback)) continue;
    const declarations = new Map();
    function collectDeclarations(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        declarations.set(node.name.text, node.initializer);
      ts.forEachChild(node, collectDeclarations);
    }
    collectDeclarations(callback.body);
    let tuples = [null];
    if (ts.isCallExpression(caseCall.expression)) {
      const inner = caseCall.expression;
      if (!ts.isPropertyAccessExpression(inner.expression) || inner.expression.name.text !== 'each')
        continue;
      tuples = literal(inner.arguments[0], {});
    }
    for (const [tupleIndex, tuple] of tuples.entries()) {
      const env = {};
      if (tuple)
        callback.parameters.forEach((parameter, at) => {
          if (ts.isIdentifier(parameter.name)) env[parameter.name.text] = tuple[at];
        });
      function findProducer(node, seen = new Set()) {
        node = unwrapped(node);
        if (ts.isIdentifier(node) && declarations.has(node.text) && !seen.has(node.text)) {
          const next = new Set(seen);
          next.add(node.text);
          return findProducer(declarations.get(node.text), next);
        }
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === family[1]
        )
          return node;
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          if (node.expression.name.text === 'text' && node.arguments.length === 0)
            return findProducer(node.expression.expression, seen);
          if (
            ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === 'JSON' &&
            node.expression.name.text === 'parse' &&
            node.arguments.length === 1
          )
            return findProducer(node.arguments[0], seen);
        }
        return undefined;
      }
      function visitAssertion(node) {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ['toBe', 'toEqual', 'toMatchObject'].includes(node.expression.name.text)
        ) {
          const expectCall = node.expression.expression;
          if (
            ts.isCallExpression(expectCall) &&
            ts.isIdentifier(expectCall.expression) &&
            expectCall.expression.text === 'expect' &&
            expectCall.arguments.length === 1 &&
            node.arguments.length === 1
          ) {
            const producer = findProducer(expectCall.arguments[0]);
            if (producer) {
              let derived;
              try {
                const value = literal(producer.arguments[0], env);
                let text = value,
                  params = producer.arguments[1] ? literal(producer.arguments[1], env) : {};
                if (engine.id === 'code-beautifier') params = { language: params };
                if (engine.id === 'json-path') {
                  text = JSON.stringify(value);
                  params = {
                    expression: params,
                    limit: producer.arguments[2] ? literal(producer.arguments[2], env) : 0,
                  };
                }
                if (
                  engine.id === 'number-base-converter' &&
                  params.conversionKind === 'utf8-bytes' &&
                  !Object.hasOwn(params, 'direction')
                )
                  params = { ...params, direction: 'encode' };
                const expected = literal(node.arguments[0], env);
                if (typeof text !== 'string') throw new Error('Input is not literal text.');
                derived = {
                  text,
                  params,
                  oracle: {
                    kind: typeof expected === 'string' ? 'text-exact' : 'json-fields',
                    expected,
                  },
                };
                if (engine.id === 'number-base-converter' && params.conversionKind !== 'utf8-bytes')
                  derived.oracle = { kind: 'json-fields', expected: JSON.parse(expected) };
              } catch {
                /* Nonliteral/state/refusal assertions are not canonical fixture candidates. */
              }
              if (derived)
                candidates.push({
                  ...derived,
                  binding: {
                    sourceCaseIndex: index,
                    sourcePin,
                    exactCaseBodySha256: sha(sourceCase.exactCaseBody),
                    assertionExpression: node.getText(ast),
                    producerExpression: producer.getText(ast),
                    tupleIndex: tuple ? tupleIndex : null,
                  },
                });
            }
          }
        }
        ts.forEachChild(node, visitAssertion);
      }
      visitAssertion(callback.body);
    }
  }
  return candidates;
}
async function validateVerifiedEngine(root, engine, gates, oracles, tool) {
  const verification = engine.verification;
  if (!verification || !Array.isArray(verification.cases) || !verification.cases.length)
    fail(`Verified ${engine.id} has no full artifact cases.`);
  if (
    !Array.isArray(verification.coveredBranches) ||
    !verification.coveredBranches.length ||
    !Array.isArray(verification.requiredBranches) ||
    !verification.requiredBranches.length
  )
    fail('Explicit full branch coverage is required.');
  assert.deepEqual(
    [...verification.coveredBranches].sort(),
    requiredBranchKeys(tool, engine),
    'Partial branch coverage cannot verify a row.',
  );
  assert.deepEqual(
    [...verification.requiredBranches].sort(),
    requiredBranchKeys(tool, engine),
    'Self-declared branch list cannot replace actual schema/case/surface authority.',
  );
  const acceptance = gates.currentIntegratedSourceGate.acceptance;
  if (
    gates.currentIntegratedSourceGate.status !== 'accepted' ||
    !acceptance ||
    !Array.isArray(acceptance.engineIds) ||
    !acceptance.engineIds.includes(engine.id)
  )
    fail(`Current integrated SOURCE gate missing for ${engine.id}`);
  const scopePins = new Map((acceptance.sourcePins ?? []).map((item) => [item.path, item.sha256]));
  for (const item of engine.sourceBinding.pins)
    if (scopePins.get(item.path) !== item.sha256)
      fail(`Current integrated SOURCE scope missing/stale: ${item.path}`);
  await verifyPin(root, acceptance.receipt, { nonempty: true });
  const keys = new Set();
  const digest = sourceBindingDigest(engine.sourceBinding);
  for (const item of verification.cases) {
    if (keys.has(item.caseKey) || typeof item.caseKey !== 'string' || !item.caseKey)
      fail('Duplicate/missing artifact case key.');
    keys.add(item.caseKey);
    const producer = await validateCommandReceipt(
      root,
      item.producerReceipt,
      'producer',
      engine.id,
      digest,
    );
    const checker = await validateCommandReceipt(
      root,
      item.checkerReceipt,
      'checker',
      engine.id,
      digest,
    );
    if (checker.producerOwner !== producer.owner)
      fail('Independent checker receipt must bind actual producer owner.');
    assert.deepEqual(
      item.artifacts,
      producer.artifactPins,
      'Complete actual emitted output list must match the producer receipt.',
    );
    if (producer.caseKey !== item.caseKey)
      fail('Artifact case must match the actual native producer.');
    if (!engine.surfaces.includes(item.surface))
      fail('Artifact surface is outside module contract.');
    if (!Array.isArray(item.artifacts) || !item.artifacts.length)
      fail('Every scalar/file case requires complete artifacts.');
    const authority = oracles.executableFixtures?.find(
      (fixture) => fixture.key === item.oracleKey && fixture.engineId === engine.id,
    );
    if (!authority)
      fail('Named independently executable oracle is absent; no historical weak fallback.');
    await boundFixtureOracle(root, authority, oracles, engine);
    if (item.artifacts.length !== authority.artifactOracles.length)
      fail('Every emitted output needs an independent artifact oracle.');
    await checkFixtureArtifacts(root, item.artifacts, authority);
  }
  requireNonemptyCanonicalCase(verification.cases);
}
export async function loadCatalogDocuments(root) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(CATALOG_FILES).map(async ([key, file]) => [
        key,
        JSON.parse(await readOwned(root, file)),
      ]),
    ),
  );
}
export async function checkArtifactRun({ root, directory, owner }) {
  if (
    !/^docs\/catalog-artifacts\/[a-zA-Z0-9-]{1,100}$/.test(directory) ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(owner)
  )
    fail('An owned artifact run and explicit independent checker owner are required.');
  const documents = await loadCatalogDocuments(root);
  const entries = await fs.readdir(confinedPath(root, directory), { withFileTypes: true });
  const receiptPaths = entries
    .filter((entry) => entry.isFile() && /^producer-.+\.json$/.test(entry.name))
    .map((entry) => `${directory}/${entry.name}`);
  for (const entry of entries.filter((item) => item.isDirectory())) {
    const relative = `${directory}/${entry.name}/producer-receipt.json`;
    try {
      await fs.access(confinedPath(root, relative));
      receiptPaths.push(relative);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!receiptPaths.length) fail('No complete actual producer receipts in this artifact run.');
  const checked = [];
  const startedAt = new Date().toISOString();
  for (const relative of receiptPaths.sort()) {
    const producerBytes = await readOwned(root, relative);
    const producerPin = { path: relative, bytes: producerBytes.length, sha256: sha(producerBytes) };
    const producer = JSON.parse(producerBytes);
    if (producer.owner === owner) fail('Producer and independent checker ownership must differ.');
    const engine = documents.mapping.rows
      .flatMap((row) => row.engines)
      .find((item) => item.id === producer.engineId);
    if (!engine) fail('Producer names no actual current catalog engine.');
    for (const pin of engine.sourceBinding.pins) await verifyPin(root, pin);
    await validateCommandReceipt(
      root,
      producerPin,
      'producer',
      engine.id,
      sourceBindingDigest(engine.sourceBinding),
    );
    const manifest = JSON.parse(await verifyPin(root, producer.manifest, { nonempty: true }));
    const key = producer.oracleKey ?? manifest.oracleKey;
    const authority = documents.oracles.executableFixtures.find(
      (item) => item.key === key && item.engineId === engine.id,
    );
    if (!authority) fail('Producer lacks its named exact independent fixture.');
    await boundFixtureOracle(root, authority, documents.oracles, engine);
    if (authority.surface === 'web') {
      assert.deepEqual(
        manifest.artifacts
          .filter((item) => item.engineId === engine.id)
          .map((item) => item.artifact),
        producer.artifactPins,
      );
      assert(manifest.completedCases.includes(engine.id));
      await verifyPin(root, producer.productionBuildManifest, { nonempty: true });
      if (engine.id === 'mp3-to-midi') {
        assert.equal(manifest.observedMidi.sampleRate, 48000);
        assert(
          manifest.observedMidi.workers.some((url) =>
            new URL(url).pathname.includes('file-worker'),
          ),
        );
      }
    } else {
      assert.equal(manifest.caseKey, producer.caseKey);
      assert.equal(manifest.engineId, engine.id);
      assert.deepEqual(manifest.params, authority.params);
      assert.deepEqual(manifest.inputs, authority.inputs);
      assert.deepEqual(manifest.artifacts, producer.artifactPins);
      await verifyPin(root, manifest.builtEntry, { nonempty: true });
    }
    await checkFixtureArtifacts(root, producer.artifactPins, authority);
    checked.push({
      engineId: engine.id,
      caseKey: producer.caseKey,
      oracleKey: key,
      producerOwner: producer.owner,
      producerReceipt: producerPin,
      artifactPins: producer.artifactPins,
      sourceBindingDigest: sourceBindingDigest(engine.sourceBinding),
    });
  }
  const outputDirectory = `${directory}/checker-${owner}`;
  await fs.mkdir(confinedPath(root, outputDirectory), { recursive: false });
  const logPath = `${outputDirectory}/checker-native.log`;
  await fs.writeFile(
    confinedPath(root, logPath),
    JSON.stringify(
      { checked, actualIndependentExpectations: true, rowPromotion: 'pending' },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  const logBytes = await readOwned(root, logPath),
    scriptBytes = await readOwned(root, 'tools/check-catalog-evidence.mjs');
  const command = [
    process.execPath,
    'tools/check-catalog-evidence.mjs',
    '--check-artifact-run',
    directory,
    '--checker-owner',
    owner,
  ];
  const finishedAt = new Date().toISOString();
  const receipts = [];
  for (const [index, item] of checked.entries()) {
    const receipt = {
      ...item,
      role: 'checker',
      owner,
      command,
      cwd: '.',
      exitCode: 0,
      caseCount: 1,
      startedAt,
      finishedAt,
      log: { path: logPath, bytes: logBytes.length, sha256: sha(logBytes) },
      commandSourcePins: [
        {
          path: 'tools/check-catalog-evidence.mjs',
          bytes: scriptBytes.length,
          sha256: sha(scriptBytes),
        },
      ],
      scope:
        'Independent complete fixed artifact/source-case checks only; all branches/current integrated SOURCE/package/mobile/physical acceptance remain required. No row promotion.',
    };
    const receiptPath = `${outputDirectory}/case-${index + 1}.json`;
    const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
    await fs.writeFile(confinedPath(root, receiptPath), bytes, { flag: 'wx' });
    receipts.push({ path: receiptPath, bytes: bytes.length, sha256: sha(bytes) });
  }
  return { checkedCases: checked.length, checkerOwner: owner, receipts, rowPromotion: 'pending' };
}
export async function validateCatalogEvidence({
  root,
  mapping,
  oracles,
  gates,
  registry,
  requireVerified = false,
}) {
  if (mapping?.schemaVersion !== 1 || oracles?.schemaVersion !== 1 || gates?.schemaVersion !== 1)
    fail('Unsupported catalog evidence schema.');
  if (!Array.isArray(mapping.rows) || mapping.rows.length !== 193)
    fail('Exactly193 original rows required.');
  if (
    !Array.isArray(oracles.sourceCaseCatalog) ||
    oracles.sourceCaseCatalog.length !== 902 ||
    !Array.isArray(oracles.declaredFixtureCatalog) ||
    oracles.declaredFixtureCatalog.length !== 81
  )
    fail('Immutable902 cases/81 tuples required.');
  if (!registry) {
    const core = await import(
      pathToFileURL(path.join(root, 'packages/core/dist/node/index.js')).href
    );
    registry = core.createDefaultRegistry();
  }
  const canonical = registry.toolsById;
  const historical = JSON.parse(await readOwned(root, 'docs/CATALOG-COVERAGE.json'));
  if (!Array.isArray(historical.tools) || historical.tools.length !== 193)
    fail('Original193 historical classification authority missing.');
  const gateIds = new Set(gates.historicalScopedRecords.map((item) => item.id ?? item.gateId));
  gateIds.add('integration-final-SOURCE');
  const numbers = new Set(),
    slugs = new Set(),
    pinCache = new Map();
  let verifiedRows = 0,
    engineReferences = 0;
  for (const row of mapping.rows) {
    if (
      !Number.isSafeInteger(row.rowNumber) ||
      row.rowNumber < 1 ||
      row.rowNumber > 193 ||
      numbers.has(row.rowNumber) ||
      slugs.has(row.slug)
    )
      fail('Duplicate/invalid original row identity.');
    numbers.add(row.rowNumber);
    slugs.add(row.slug);
    const original = historical.tools[row.rowNumber - 1];
    if (
      original.sourceSlug !== row.slug ||
      original.sourceCategory !== row.category ||
      original.classification !== row.classification
    )
      fail('Original row classification/identity differs from protected history.');
    if (!['existing-equivalent', 'extension', 'new-task'].includes(row.classification))
      fail('Invalid original classification.');
    if (!['pending', 'verified'].includes(row.status)) fail('Invalid row status.');
    assert.deepEqual(
      row.engineIds,
      row.engines.map((item) => item.id),
      'Canonical engine IDs disagree.',
    );
    if (
      !Array.isArray(row.wyreupIds) ||
      new Set(row.wyreupIds).size !== row.wyreupIds.length ||
      row.wyreupIds.some((id) => !canonical.has(id) || !row.engineIds.includes(id))
    )
      fail('Canonical public IDs must name actual reached engines.');
    if (row.engines.length && !row.wyreupIds.length)
      fail('Populated row requires its canonical public ID.');
    if (
      !row.engines.length &&
      (row.rowNumber !== 111 || !row.unresolved || row.status !== 'pending')
    )
      fail('Only unresolved DWG may omit a real engine.');
    const ownIds = new Set();
    for (const engine of row.engines) {
      engineReferences++;
      if (!canonical.has(engine.id) || ownIds.has(engine.id))
        fail(`Unknown/duplicate canonical engine ${engine.id}`);
      ownIds.add(engine.id);
      const tool = canonical.get(engine.id);
      assert.deepEqual(
        [...engine.surfaces].sort(),
        [...(tool.surfaces ?? ['web', 'cli', 'mcp'])].sort(),
        'Actual module surface mismatch.',
      );
      if (!['pending', 'verified'].includes(engine.status)) fail('Invalid engine status.');
      const selection = engine.oracle.selectedSourceCaseIndexes;
      if (
        !Array.isArray(selection) ||
        new Set(selection).size !== selection.length ||
        selection.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= 902)
      )
        fail('Invalid current oracle selection.');
      assert.deepEqual(
        engine.oracle.qualification.currentSourceCaseIndexes,
        selection,
        'Oracle qualification must mirror selected cases.',
      );
      if (selection.includes(367) && engine.id !== 'markdown-to-html')
        fail('Markdown-only367 selection has unrelated engine provenance.');
      if (
        (row.rowNumber === 165 || row.rowNumber === 166) &&
        selection.some((index) => index === 45 || index === 46)
      )
        fail('Seating-only timer selection is invalid.');
      if (!engine.oracle.qualification.specification && !row.unresolved)
        fail('Named independent oracle specification required.');
      const expectedGates = [
        ...new Set([
          ...(engine.sourceGateBindings.ownerBindings ?? []).map((item) => item.gateId),
          'integration-final-SOURCE',
        ]),
      ];
      assert.deepEqual(
        [...engine.requiredGateIds].sort(),
        expectedGates.sort(),
        'Actual source gate resolver mismatch.',
      );
      if (engine.requiredGateIds.some((id) => !gateIds.has(id)))
        fail('Unknown actual source gate receipt.');
      if (
        !engine.sourceBinding ||
        !/^[a-f0-9]{40}$/.test(engine.sourceBinding.baseSha) ||
        !engine.sourceBinding.pins?.length
      )
        fail('Current nonself source binding required.');
      const paths = new Set();
      for (const item of engine.sourceBinding.pins) {
        if (
          paths.has(item.path) ||
          item.path.startsWith('docs/CATALOG-INTEGRATION-') ||
          item.path.startsWith('docs/catalog-artifacts/')
        )
          fail('Duplicate/self-referencing source binding.');
        paths.add(item.path);
        const key = JSON.stringify(item);
        if (!pinCache.has(key)) pinCache.set(key, verifyPin(root, item));
        await pinCache.get(key);
      }
      if (engine.status === 'verified')
        await validateVerifiedEngine(root, engine, gates, oracles, tool);
    }
    if (row.status === 'verified') {
      if (!row.engines.length || row.engines.some((engine) => engine.status !== 'verified'))
        fail('Row cannot verify incomplete engines.');
      verifiedRows++;
    }
  }
  if (engineReferences !== 196) fail('Original196 engine references must remain.');
  if (requireVerified && verifiedRows !== 193)
    fail(`${193 - verifiedRows} pending/unresolved rows; catalog release evidence incomplete.`);
  return {
    rows: 193,
    engineReferences,
    verifiedRows,
    pendingRows: 193 - verifiedRows,
    scope: requireVerified
      ? 'full verified release evidence'
      : 'structure/current pins only; pending is not acceptance',
  };
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = path.resolve(new URL('../', import.meta.url).pathname);
  try {
    if (process.argv.includes('--check-artifact-run')) {
      const at = process.argv.indexOf('--check-artifact-run'),
        ownerAt = process.argv.indexOf('--checker-owner');
      if (process.argv.length !== 6 || at !== 2 || ownerAt !== 4)
        fail('Use exact --check-artifact-run DIR --checker-owner OWNER.');
      console.log(
        JSON.stringify(
          await checkArtifactRun({
            root,
            directory: process.argv[at + 1],
            owner: process.argv[ownerAt + 1],
          }),
        ),
      );
    } else {
      const documents = await loadCatalogDocuments(root);
      console.log(
        JSON.stringify(
          await validateCatalogEvidence({
            root,
            ...documents,
            requireVerified: process.argv.includes('--require-verified'),
          }),
        ),
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
