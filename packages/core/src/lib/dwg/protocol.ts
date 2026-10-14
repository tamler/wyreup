export const DWG_INPUT_LIMIT = 4 * 1024 * 1024;
export const DWG_OPTIONS_LIMIT = 2048;
export const DWG_RESULT_LIMIT = 8 * 1024 * 1024;
export const DWG_MEMORY_PAGES = 4096;
export const DWG_DEADLINE_MS = 30000;

export type BridgeOptions =
  { schema: 1; space: 'model' } | { schema: 1; space: 'layout'; layoutName: string };
export interface DwgStageAResult {
  schema: 1;
  ok: false;
  error: { code: 'unsupported-version'; message: string };
}
export interface DwgRequest {
  schema: 1;
  id: string;
  input: Uint8Array;
  options: Uint8Array;
}
export const DWG_UNSUPPORTED_MESSAGE =
  'Strict integrity coverage is not established for this DWG version.';

function dataRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid DWG protocol record.');
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new Error('Invalid DWG protocol record.');
  if (
    Reflect.ownKeys(value).some(
      (key) =>
        typeof key !== 'string' ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'),
    )
  )
    throw new Error('Invalid DWG protocol record.');
  return value as Record<string, unknown>;
}

export function encodeBridgeOptions(value: unknown): Uint8Array<ArrayBuffer> {
  const record = dataRecord(value);
  const keys = Object.keys(record).sort().join(',');
  if (
    record.schema !== 1 ||
    typeof record.space !== 'string' ||
    !['model', 'layout'].includes(record.space)
  )
    throw new Error('Invalid DWG options.');
  if (record.space === 'model' && keys !== 'schema,space') throw new Error('Invalid DWG options.');
  if (
    record.space === 'layout' &&
    (keys !== 'layoutName,schema,space' ||
      typeof record.layoutName !== 'string' ||
      record.layoutName.length === 0 ||
      [...record.layoutName].length > 128)
  )
    throw new Error('Invalid DWG options.');
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  if (bytes.length < 1 || bytes.length > DWG_OPTIONS_LIMIT) throw new Error('Invalid DWG options.');
  return bytes;
}

export function copyDwgInput(input: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    !(input instanceof Uint8Array) ||
    !(input.buffer instanceof ArrayBuffer) ||
    input.length < 1 ||
    input.length > DWG_INPUT_LIMIT
  )
    throw new Error('DWG input must contain 1 byte to 4 MiB.');
  return new Uint8Array(input);
}

export function validateStageAResult(value: unknown): DwgStageAResult {
  const result = dataRecord(value);
  const error = dataRecord(result.error);
  if (
    Object.keys(result).sort().join(',') !== 'error,ok,schema' ||
    result.schema !== 1 ||
    result.ok !== false ||
    Object.keys(error).sort().join(',') !== 'code,message' ||
    error.code !== 'unsupported-version' ||
    error.message !== DWG_UNSUPPORTED_MESSAGE
  )
    throw new Error('Invalid DWG result envelope.');
  return {
    schema: 1,
    ok: false,
    error: { code: 'unsupported-version', message: DWG_UNSUPPORTED_MESSAGE },
  };
}

export function validateRequest(value: unknown): DwgRequest {
  const request = dataRecord(value);
  if (
    Object.keys(request).sort().join(',') !== 'id,input,options,schema' ||
    request.schema !== 1 ||
    typeof request.id !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(request.id) ||
    !(request.options instanceof Uint8Array) ||
    !(request.options.buffer instanceof ArrayBuffer) ||
    request.options.length < 1 ||
    request.options.length > DWG_OPTIONS_LIMIT
  )
    throw new Error('Invalid DWG worker request.');
  return {
    schema: 1,
    id: request.id,
    input: copyDwgInput(request.input as Uint8Array),
    options: new Uint8Array(request.options),
  };
}

const signatures: Record<string, { params: number[]; results: number[] }> = {
  dwg_begin: { params: [0x7f, 0x7f], results: [0x7f] },
  dwg_input_ptr: { params: [], results: [0x7f] },
  dwg_options_ptr: { params: [], results: [0x7f] },
  dwg_decode: { params: [], results: [0x7f] },
  dwg_result_ptr: { params: [], results: [0x7f] },
  dwg_result_len: { params: [], results: [0x7f] },
  dwg_reset: { params: [], results: [] },
};

/** Inspect actual memory limits and exported function types, not compiler flags alone. */
export function inspectDwgWasm(bytes: Uint8Array): {
  module: WebAssembly.Module;
  initialPages: number;
  maximumPages: number;
} {
  if (bytes.length > DWG_RESULT_LIMIT) throw new Error('DWG WASM asset exceeds its size limit.');
  const module = new WebAssembly.Module(new Uint8Array(bytes));
  if (WebAssembly.Module.imports(module).length !== 0)
    throw new Error('DWG WASM must have no imports.');
  const exports = WebAssembly.Module.exports(module);
  if (
    exports
      .filter((item) => item.kind === 'function')
      .map((item) => item.name)
      .sort()
      .join(',') !== Object.keys(signatures).sort().join(',') ||
    exports
      .filter((item) => item.kind === 'memory')
      .map((item) => item.name)
      .join(',') !== 'memory' ||
    exports.some(
      (item) =>
        item.kind !== 'function' &&
        item.kind !== 'memory' &&
        !(item.kind === 'global' && ['__data_end', '__heap_base'].includes(item.name)),
    )
  )
    throw new Error('Unexpected DWG WASM export.');
  let offset = 8,
    initialPages = 0,
    maximumPages = 0,
    memories = 0;
  const types: { params: number[]; results: number[] }[] = [],
    functions: number[] = [];
  const publicFunctions: { name: string; index: number }[] = [];
  function byte() {
    if (offset >= bytes.length) throw new Error('Truncated DWG WASM metadata.');
    return bytes[offset++]!;
  }
  function uint() {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const next = byte();
      if (shift === 28 && next & 0xf0) throw new Error('Invalid DWG WASM integer.');
      value += (next & 127) * 2 ** shift;
      if (!(next & 128)) return value;
    }
    throw new Error('Invalid DWG WASM integer.');
  }
  function vector() {
    const length = uint();
    if (length > bytes.length - offset) throw new Error('Truncated DWG WASM vector.');
    return Array.from({ length }, byte);
  }
  while (offset < bytes.length) {
    const section = byte(),
      length = uint(),
      end = offset + length;
    if (end > bytes.length) throw new Error('Truncated DWG WASM section.');
    if (section === 1) {
      const count = uint();
      if (count > end - offset) throw new Error('Invalid DWG WASM type count.');
      for (let index = 0; index < count; index++) {
        if (byte() !== 0x60) throw new Error('Unsupported DWG WASM type.');
        types.push({ params: vector(), results: vector() });
      }
    } else if (section === 3) {
      const count = uint();
      if (count > end - offset) throw new Error('Invalid DWG WASM function count.');
      for (let index = 0; index < count; index++) functions.push(uint());
    } else if (section === 5) {
      memories = uint();
      if (memories !== 1 || uint() !== 1)
        throw new Error('DWG WASM requires one unshared bounded memory.');
      initialPages = uint();
      maximumPages = uint();
    } else if (section === 7) {
      const count = uint();
      if (count > end - offset) throw new Error('Invalid DWG WASM export count.');
      for (let index = 0; index < count; index++) {
        const name = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(vector()));
        const kind = byte(),
          target = uint();
        if (kind === 0) publicFunctions.push({ name, index: target });
      }
    }
    if (offset > end) throw new Error('Invalid DWG WASM section boundary.');
    offset = end;
  }
  if (
    memories !== 1 ||
    initialPages < 1 ||
    initialPages > DWG_MEMORY_PAGES ||
    maximumPages !== DWG_MEMORY_PAGES
  )
    throw new Error('DWG WASM memory maximum is not 256 MiB.');
  for (const item of publicFunctions) {
    const actual = types[functions[item.index]!],
      expected = signatures[item.name];
    if (
      !actual ||
      !expected ||
      actual.params.join(',') !== expected.params.join(',') ||
      actual.results.join(',') !== expected.results.join(',')
    )
      throw new Error('Invalid DWG WASM ABI signature.');
  }
  return { module, initialPages, maximumPages };
}

interface Abi {
  memory: WebAssembly.Memory;
  dwg_begin(input: number, options: number): number;
  dwg_input_ptr(): number;
  dwg_options_ptr(): number;
  dwg_decode(): number;
  dwg_result_ptr(): number;
  dwg_result_len(): number;
  dwg_reset(): void;
}

export function invokeDwgAbi(
  module: WebAssembly.Module,
  input: Uint8Array,
  options: Uint8Array,
): DwgStageAResult {
  const instance = new WebAssembly.Instance(module, {});
  const abi = instance.exports as unknown as Abi;
  function slot(pointer: number, length: number) {
    if (
      !Number.isSafeInteger(pointer) ||
      pointer <= 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      pointer + length > abi.memory.buffer.byteLength
    )
      throw new Error('Invalid DWG owned memory slot.');
    return new Uint8Array(abi.memory.buffer, pointer, length);
  }
  try {
    if (abi.dwg_begin(input.length, options.length) !== 0)
      throw new Error('DWG input slot rejected.');
    slot(abi.dwg_input_ptr(), input.length).set(input);
    slot(abi.dwg_options_ptr(), options.length).set(options);
    const status = abi.dwg_decode();
    if (status !== 0)
      throw new Error(
        status === 3
          ? 'Invalid DWG options.'
          : status === 4
            ? 'Invalid DWG signature.'
            : 'DWG runtime or budget failure.',
      );
    const length = abi.dwg_result_len();
    if (length > DWG_RESULT_LIMIT) throw new Error('DWG result exceeds 8 MiB.');
    const copied = new Uint8Array(slot(abi.dwg_result_ptr(), length));
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(copied));
    return validateStageAResult(value);
  } finally {
    abi.dwg_reset();
  }
}
