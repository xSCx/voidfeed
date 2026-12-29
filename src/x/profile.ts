import {
  lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { XAuthStatus } from './types.js';

export const defaultProfile = join(homedir(), '.voidfeed', 'x-profile');
const marker = '.voidfeed-x-profile';

function checkPath(path: string): void {
  if (path === homedir() || path === dirname(path)
      || /\/Library\/(?:Keychains|Application Support\/(?:Google\/Chrome[^/]*|Chromium|BraveSoftware|Microsoft Edge[^/]*|Arc))(?:\/|$)/i.test(path)) {
    throw new Error('Use a dedicated X profile and state path');
  }
}

export function localPath(path: string): string {
  if (!path.trim()) throw new Error('Empty X session path');
  const absolute = resolve(path.replace(/^~(?=\/|$)/, homedir()));
  checkPath(absolute);
  // Canonicalize existing parent aliases for the process-wide lock (e.g. /tmp on macOS).
  function canonicalParent(dir: string): string {
    if (lstatSync(dir, { throwIfNoEntry: false })) return realpathSync(dir);
    return join(canonicalParent(dirname(dir)), basename(dir));
  }
  const result = join(canonicalParent(dirname(absolute)), basename(absolute));
  checkPath(result);
  return result;
}

export function hasProfile(dir: string): boolean {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) throw new Error('X profile must be a dedicated directory, not a symlink');
  return lstatSync(join(dir, marker), { throwIfNoEntry: false })?.isFile() === true;
}

export function prepareProfile(path: string): string {
  const dir = localPath(path);
  if (!hasProfile(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (readdirSync(dir).length) throw new Error('Refusing to use an unrelated directory as an X profile');
    writeFileSync(join(dir, marker), '', { flag: 'wx', mode: 0o600 });
  }
  return dir;
}

type SavedState = Pick<XAuthStatus, 'loggedIn' | 'handle' | 'displayName' | 'updatedAt' | 'lastError'>;

export function readState(file: string, profileDir: string): SavedState | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isFile() && stat.size <= 16384) {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data?.profileDir === profileDir && typeof data.loggedIn === 'boolean' && data.voidfeedX === 1) {
      const { loggedIn, handle, displayName, updatedAt, lastError } = data;
      return { loggedIn, handle, displayName, updatedAt, lastError };
    }
  }
  throw new Error('Refusing to use an unrelated X state file');
}

export function saveState(file: string, profileDir: string, state: SavedState): void {
  readState(file, profileDir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ voidfeedX: 1, profileDir, ...state }), { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function removeSession(dir: string, file: string): void {
  const owned = hasProfile(dir);
  if (!owned && lstatSync(dir, { throwIfNoEntry: false })) {
    throw new Error('Refusing to delete an unrelated X profile');
  }
  const state = readState(file, dir);
  if (owned) rmSync(dir, { recursive: true, force: true });
  if (state) rmSync(file, { force: true });
}
