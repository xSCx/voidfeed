import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveBinary } from '../usage/common.js';

const run = promisify(execFile);
const launcher = fileURLToPath(new URL('../../scripts/ghostty-agy.sh', import.meta.url));

// Never type into an existing terminal. Pass the prompt as data, separate from
// both the AppleScript source and Ghostty's command string.
const newTab = `
use framework "AppKit"
use scripting additions
on run argv
  set workspace to current application's NSWorkspace's sharedWorkspace()
  set previousApp to workspace's frontmostApplication()
  set promptText to (current application's NSProcessInfo's processInfo()'s environment()'s objectForKey:"VOIDFEED_PROMPT") as text
  set bundleID to "com.mitchellh.ghostty"
  if not (application "Ghostty" is running) then
    do shell script "/usr/bin/open -g -b com.mitchellh.ghostty --args --initial-window=false"
  end if
  repeat 100 times
    set ghost to (current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:bundleID)'s firstObject()
    if ghost is not missing value and (ghost's isFinishedLaunching() as boolean) then exit repeat
    delay 0.05
  end repeat
  set keepHidden to (ghost's isHidden() as boolean)
  set wasActive to (ghost's isActive() as boolean)
  tell application "Ghostty"
    set cfg to new surface configuration
    set initial working directory of cfg to item 1 of argv
    set command of cfg to "/bin/zsh -f " & quoted form of (item 2 of argv)
    set environment variables of cfg to {"VOIDFEED_PROMPT=" & promptText, "VOIDFEED_AGY=" & (item 3 of argv), "VOIDFEED_READY=" & (item 4 of argv)}
    if (count of windows) is 0 then
      set keepHidden to true
      new window with configuration cfg
    else
      new tab in front window with configuration cfg
    end if
  end tell
  -- Ghostty may activate asynchronously when AppKit selects the tab.
  if keepHidden or not wasActive then
    ghost's hide()
    repeat 12 times
      delay 0.015
      if (ghost's isActive() as boolean) then ghost's hide()
    end repeat
    if (ghost's isActive() as boolean) then
      ghost's hide()
      previousApp's activateWithOptions:0
    end if
  end if
end run`;

// Serialize only the creation of tabs. Two submissions on a cold start must
// not both see an empty window list. The conversations run independently.
let launching = Promise.resolve();
export function openGhostty(prompt: string, configured?: string): Promise<void> {
  const result = launching.then(() => launch(prompt, configured));
  launching = result.catch(() => {});
  return result;
}

async function launch(prompt: string, configured?: string): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('unsupported');
  const cwd = path.join(os.homedir(), '.voidfeed', 'ask');
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'voidfeed-ask-'));
  const ready = path.join(dir, 'started');
  try {
    await run('/usr/bin/osascript', ['-e', newTab, cwd, launcher, resolveBinary('agy', configured), ready], {
      env: { HOME: os.homedir(), VOIDFEED_PROMPT: prompt }, timeout: 60000,
    });
    // The window can exist before its shell has started.
    for (let i = 0; i < 80; i++) {
      if (await access(ready).then(() => true, () => false)) return;
      await delay(100);
    }
    throw new Error('timeout');
  } catch (error) {
    if (error instanceof Error && error.message.includes('(-1743)')) throw new Error('permission');
    throw error;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
