import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LlmConfig } from '../types.js';
import { resolveBinary } from '../usage/common.js';

// Use the signed-in CLI. No API key, shell interpolation, source checkout or shared conversation.
export async function runAgy(prompt: string, config: LlmConfig, onText?: (delta: string) => void): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'voidfeed-screen-'));
  const args = [
    '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--model', config.model, '--effort', config.effort ?? 'low', '--print-timeout', '90s',
    '--sandbox', '--disable-slash-commands',
    '--settings', JSON.stringify({ toolPermission: 'strict', agentMode: '', allowNonWorkspaceAccess: false }),
  ];
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(HOME|PATH|USER|LOGNAME|TMPDIR|LANG|LC_ALL|SHELL|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/i.test(name)));
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(resolveBinary('agy', config.agyPath), args, {
        cwd, env, timeout: 105_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
      }, (err, stdout) => {
        if (err) return reject(new Error('agy invocation failed'));
        try {
          for (const line of stdout.trim().split('\n').reverse()) {
            const event = JSON.parse(line);
            if (event.event !== 'result') continue;
            const result = event.result;
            if (result?.status !== 'SUCCESS' || typeof result.response !== 'string') break;
            resolve(result.response.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
            return;
          }
        } catch { /* Do not log raw CLI output or post text. */ }
        reject(new Error('Invalid agy result'));
      });
      if (onText && child.stdout) {
        // Only forward model answer deltas. Never expose tool or reasoning events.
        const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
        lines.on('line', line => {
          try {
            const event = JSON.parse(line);
            const step = event.step_update;
            if (event.event === 'step_update' && step?.step_type === 'agent_response' &&
                typeof step.text_delta === 'string' && step.text_delta) onText(step.text_delta);
          } catch { /* The final result below remains authoritative. */ }
        });
      }
      child.stdin?.on('error', () => reject(new Error('agy input failed')));
      child.stdin?.end(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n');
    });
  } finally {
    await rmdir(cwd).catch(() => {});
  }
}
