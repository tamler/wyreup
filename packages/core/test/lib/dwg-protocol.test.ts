import { describe, expect, it } from 'vitest';
import {
  copyDwgInput,
  encodeBridgeOptions,
  validateStageAResult,
  validateRequest,
  DWG_INPUT_LIMIT,
  DWG_UNSUPPORTED_MESSAGE,
} from '../../src/lib/dwg/protocol.js';

describe('DWG Stage A boundary protocol', () => {
  it('copies input before worker ownership, including the exact maximum', () => {
    const input = new Uint8Array(DWG_INPUT_LIMIT);
    input[0] = 65;
    const copy = copyDwgInput(input);
    input[0] = 0;
    expect(copy[0]).toBe(65);
    expect(copy.buffer).not.toBe(input.buffer);
    expect(() => copyDwgInput(new Uint8Array())).toThrow();
    expect(() => copyDwgInput(new Uint8Array(DWG_INPUT_LIMIT + 1))).toThrow();
    expect(() => copyDwgInput(new Uint8Array(new SharedArrayBuffer(6)))).toThrow();
  });

  it('encodes only typed model/layout objects without property coercion', () => {
    expect(new TextDecoder().decode(encodeBridgeOptions({ schema: 1, space: 'model' }))).toBe(
      '{"schema":1,"space":"model"}',
    );
    expect(() =>
      encodeBridgeOptions({ schema: 1, space: 'layout', layoutName: '😀'.repeat(128) }),
    ).not.toThrow();
    for (const value of [
      null,
      [],
      { schema: 1, space: ['model'] },
      { schema: 1, space: 'model', layoutName: null },
      { schema: 1, space: 'layout' },
      { schema: 1, space: 'layout', layoutName: '' },
      { schema: 1, space: 'layout', layoutName: '😀'.repeat(129) },
      { schema: 1, space: 'model', extra: true },
      Object.create({ schema: 1, space: 'model' }) as unknown,
    ])
      expect(() => encodeBridgeOptions(value)).toThrow();
    let touched = false;
    const accessor = {
      schema: 1,
      get space() {
        touched = true;
        return 'model';
      },
    };
    expect(() => encodeBridgeOptions(accessor)).toThrow();
    expect(touched).toBe(false);
  });

  it('accepts only the fixed unsupported envelope without input echoes or successful scenes', () => {
    const result = {
      schema: 1,
      ok: false,
      error: { code: 'unsupported-version', message: DWG_UNSUPPORTED_MESSAGE },
    };
    expect(validateStageAResult(result)).toEqual(result);
    for (const value of [
      { ...result, ok: true },
      { ...result, scene: {} },
      { ...result, error: { code: 'unsupported-version', message: 'file contents' } },
      { ...result, error: { ...result.error, detail: 'private input' } },
    ])
      expect(() => validateStageAResult(value)).toThrow();
  });

  it('owns request bytes and rejects wrong fields and unbounded options', () => {
    const request = {
      schema: 1,
      id: '00000000-0000-4000-8000-000000000000',
      input: new TextEncoder().encode('AC1015'),
      options: encodeBridgeOptions({ schema: 1, space: 'model' }),
    };
    const copy = validateRequest(request);
    expect(copy.input).toEqual(request.input);
    expect(copy.input.buffer).not.toBe(request.input.buffer);
    expect(copy.options.buffer).not.toBe(request.options.buffer);
    for (const value of [
      { ...request, id: 'wrong' },
      { ...request, options: new Uint8Array(2049) },
      { ...request, input: [] },
      { ...request, extra: true },
    ])
      expect(() => validateRequest(value)).toThrow();
  });
});
