import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/openpgp-v5.json';
import { pgpDecrypt } from '../../src/tools/pgp-decrypt/index.js';
import { pgpEncrypt } from '../../src/tools/pgp-encrypt/index.js';
import { pgpSign } from '../../src/tools/pgp-sign/index.js';
import { pgpVerify } from '../../src/tools/pgp-verify/index.js';
import type { ToolRunContext } from '../../src/types.js';

const context = (): ToolRunContext => ({ onProgress: () => {}, signal: new AbortController().signal,
  cache: new Map(), executionId: 'pgp-compatibility' });
const plaintext = () => new File([fixture.plaintext], 'message.txt');
const protectedKey = { privateKey: fixture.privateKey, passphrase: fixture.passphrase };
const binary = (value: string) => Uint8Array.from(Buffer.from(value, 'base64'));
async function outputs(work: Promise<Blob | Blob[]>): Promise<Blob[]> {
  const result = await work;
  if (!Array.isArray(result)) throw new Error('PGP tool must return an output array');
  return result;
}

describe('PGP standard v5 interoperability', () => {
  it('uses native secure crypto and Web Streams', () => {
    expect(globalThis.crypto.subtle).toBeDefined();
    expect(globalThis.ReadableStream).toBeDefined();
  });
  for (const armor of [true, false]) {
    it(`decrypts the static v5 ${armor ? 'armored' : 'binary'} ciphertext`, async () => {
      const input = new File([armor ? fixture.encryptedArmored : binary(fixture.encryptedBinary)], 'legacy.pgp');
      const [result] = await outputs(pgpDecrypt.run([input], protectedKey, context()));
      expect(await result!.text()).toBe(fixture.plaintext);
    });
    it(`verifies the static v5 ${armor ? 'armored' : 'binary'} detached signature`, async () => {
      const signature = new File([armor ? fixture.signatureArmored : binary(fixture.signatureBinary)], 'legacy.sig');
      const [result] = await outputs(pgpVerify.run([plaintext(), signature], { publicKey: fixture.publicKey }, context()));
      expect(JSON.parse(await result!.text())).toMatchObject({ verified: true });
    });
    it(`roundtrips protected legacy keys in ${armor ? 'armored' : 'binary'} format`, async () => {
      const [encrypted] = await outputs(pgpEncrypt.run([plaintext()], { publicKey: fixture.publicKey, armor }, context()));
      if (armor) expect(await encrypted!.text()).toMatch(/\n=[A-Za-z0-9+/]{4}\r?\n-----END PGP MESSAGE/);
      const [decrypted] = await outputs(pgpDecrypt.run([new File([encrypted!], 'new.pgp')], protectedKey, context()));
      expect(await decrypted!.text()).toBe(fixture.plaintext);
      const [signed] = await outputs(pgpSign.run([plaintext()], { ...protectedKey, armor }, context()));
      const [verified] = await outputs(pgpVerify.run([plaintext(), new File([signed!], 'new.sig')], { publicKey: fixture.publicKey }, context()));
      expect(JSON.parse(await verified!.text())).toMatchObject({ verified: true });
    });
  }
  it('rejects the wrong passphrase', async () => {
    await expect(pgpDecrypt.run([new File([fixture.encryptedArmored], 'legacy.asc')],
      { ...protectedKey, passphrase: 'wrong' }, context())).rejects.toThrow();
    await expect(pgpSign.run([plaintext()], { ...protectedKey, passphrase: 'wrong' }, context())).rejects.toThrow();
  });
  it('rejects tampered encrypted data', async () => {
    const damaged = binary(fixture.encryptedBinary);
    damaged[damaged.length - 5] = damaged[damaged.length - 5]! ^ 1;
    await expect(pgpDecrypt.run([new File([damaged], 'damaged.pgp')], protectedKey, context())).rejects.toThrow();
  });
  it('rejects a tampered detached signature', async () => {
    const damaged = binary(fixture.signatureBinary);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    const [result] = await outputs(pgpVerify.run([plaintext(), new File([damaged], 'damaged.sig')], { publicKey: fixture.publicKey }, context()));
    expect(JSON.parse(await result!.text())).toMatchObject({ verified: false });
  });
});
