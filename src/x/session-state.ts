import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

export type SessionState = 'unknown' | 'locked' | 'inactive' | 'display-off' | 'active';
export type SessionObserver = (emit: (state: SessionState) => void) => () => void;

// The native helper exits with its parent. Fail closed if it is unavailable,
// and retry independently of the public feed's normal refresh cycle.
export const watchMacSession: SessionObserver = emit => {
  const binary = fileURLToPath(new URL('../session-state', import.meta.url));
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  let stopChild: (() => void) | undefined;
  function start() {
    const child = spawn(binary, [], { stdio: ['ignore', 'pipe', 'ignore'] });
    stopChild = () => child.kill();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (stopped) return;
      switch (line) {
        case 'active': case 'locked': case 'inactive': case 'display-off':
          emit(line);
          break;
        default: emit('unknown');
      }
    });
    child.on('error', () => { if (!stopped) emit('unknown'); });
    child.once('close', () => {
      if (stopped) return;
      emit('unknown');
      console.warn('[voidfeed] Session monitor unavailable. X API paused until detection recovers.');
      retry = setTimeout(start, 30_000);
      retry.unref();
    });
  }
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
    stopChild?.();
  };
};
