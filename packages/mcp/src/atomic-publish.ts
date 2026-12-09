// Atomic, symlink-safe output publishing — single source of truth.
// Used by both server.ts (chain branch, in-process escape hatch) and
// worker.ts (default per-call worker path). Implementation per [spec §#4]:
// tmp+rename for allow_overwrite=true; tmp+link for the exclusive-create
// case; lstat-reject for any symlink target regardless of mode.

import { constants } from 'node:fs';
import { link, lstat, rename, unlink, writeFile, mkdir, realpath, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkDirectoryProtection } from './path-security.js';

interface AtomicPublishHooks {
  /** Test-only synchronization point for exercising a post-validation swap. */
  afterParentValidation?: () => Promise<void>;
}

async function parentMatches(
  targetParent: string,
  expected: { dev: number; ino: number },
): Promise<boolean> {
  try {
    const current = await lstat(targetParent);
    if (!current.isDirectory() || current.isSymbolicLink()) return false;
    if (current.dev !== expected.dev || current.ino !== expected.ino) return false;
    return (await realpath(targetParent)) === targetParent;
  } catch {
    return false;
  }
}

/** Create a missing parent chain only below an already protected directory. */
async function ensureProtectedParent(targetParent: string): Promise<string | null> {
  const missing: string[] = [];
  let existing = targetParent;

  for (;;) {
    try {
      const current = await lstat(existing);
      if (!current.isDirectory() || current.isSymbolicLink()) {
        return `Directory is not a real directory: ${existing}`;
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      missing.unshift(existing);
      const parent = dirname(existing);
      if (parent === existing) return `No existing output ancestor for ${targetParent}`;
      existing = parent;
    }
  }

  for (const directory of [existing, ...missing]) {
    if (directory !== existing) {
      const parent = dirname(directory);
      const parentHandle = await open(
        parent,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      const parentStat = await parentHandle.stat();
      const expectedParent = { dev: parentStat.dev, ino: parentStat.ino };
      try {
        if (!(await parentMatches(parent, expectedParent))) {
          return `Directory changed while creating ${directory}`;
        }
        try {
          await mkdir(directory, { mode: 0o700 });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
        if (!(await parentMatches(parent, expectedParent))) {
          return `Directory changed while creating ${directory}`;
        }
      } finally {
        await parentHandle.close();
      }
    }

    let canonical: string;
    try {
      canonical = await realpath(directory);
    } catch (err) {
      return `Could not validate output directory ${directory}: ${
        err instanceof Error ? err.message : String(err)
      }`;
    }
    if (canonical !== directory) return `Directory is symbolic or changed: ${directory}`;
    const protection = await checkDirectoryProtection(directory);
    if (protection.error) return protection.error;
  }

  return null;
}

export async function atomicPublish(
  target: string,
  bytes: Uint8Array,
  allowOverwrite: boolean,
  hooks: AtomicPublishHooks = {},
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return 'Output publication cancelled.';
  const targetParent = dirname(target);
  const parentError = await ensureProtectedParent(targetParent);
  if (parentError) return `Refusing unsafe output directory: ${parentError}`;
  const canonicalParent = await realpath(targetParent);
  if (canonicalParent !== targetParent) {
    return `Refusing to publish through a changed or symbolic parent: ${targetParent}`;
  }
  // Keep the validated directory open and compare its device/inode with the
  // pathname before every pathname-based operation. The permission-chain
  // check above prevents a different OS identity from winning the remaining
  // check/use gap; this handle guard also catches accidental and same-identity
  // swaps at each boundary.
  const parentHandle = await open(
    targetParent,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const parentStat = await parentHandle.stat();
  const expectedParent = { dev: parentStat.dev, ino: parentStat.ino };
  const parentChangedError = `Refusing to publish through a changed or symbolic parent: ${targetParent}`;

  try {
    await hooks.afterParentValidation?.();
    if (signal?.aborted) return 'Output publication cancelled.';
    if (!(await parentMatches(targetParent, expectedParent))) return parentChangedError;

    try {
      const s = await lstat(target);
      if (s.isSymbolicLink()) return `Refusing to write to symlink: ${target}`;
      if (!allowOverwrite && (s.isFile() || s.isDirectory())) {
        return `Target exists and allow_overwrite is false: ${target}`;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    const tmp = `${target}.tmp.${process.pid}-${randomUUID().slice(0, 8)}`;
    try {
      if (!(await parentMatches(targetParent, expectedParent))) return parentChangedError;
      if (signal?.aborted) return 'Output publication cancelled.';
      await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 });
      if (!(await parentMatches(targetParent, expectedParent))) {
        await unlink(tmp).catch(() => {});
        return parentChangedError;
      }

      if (signal?.aborted) {
        await unlink(tmp).catch(() => {});
        return 'Output publication cancelled.';
      }
      if (allowOverwrite) {
        await rename(tmp, target);
      } else {
        await link(tmp, target);
        await unlink(tmp);
      }

      if (!(await parentMatches(targetParent, expectedParent))) {
        return parentChangedError;
      }
      return null;
    } catch (err) {
      await unlink(tmp).catch(() => {});
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return `Target exists and allow_overwrite is false: ${target}`;
      return `Could not publish ${target}: ${err instanceof Error ? err.message : String(err)}`;
    }
  } finally {
    await parentHandle.close();
  }
}
