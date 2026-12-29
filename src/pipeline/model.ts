import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LlmConfig } from '../types.js';
import { resolveBinary } from '../usage/common.js';
import { postJson } from '../utils/http.js';
import { runAgy } from './agy.js';

export function isCli(llm: LlmConfig): boolean {
  return !!llm.provider && ['agy', 'codex', 'claude', 'command'].includes(llm.provider);
}

// All CLI inputs go over stdin, never into a shell or the process list.
async function runCommand(prompt: string, llm: LlmConfig): Promise<string> {
  const model = llm.model ? ['--model', llm.model] : [];
  let args: string[];
  switch (llm.provider) {
    case 'codex':
      args = ['exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config',
        '--sandbox', 'read-only', '--web-search', 'disabled', '--no-read-memories',
        '--no-subagents', ...model, '-'];
      break;
    case 'claude':
      args = ['--print', '--output-format', 'text', '--tools', '', '--strict-mcp-config',
        '--disable-slash-commands', '--no-session-persistence', ...model];
      break;
    case 'command':
      if (!llm.binaryPath) throw new Error('Set llm.binaryPath');
      args = llm.args ?? [];
      break;
    default: throw new Error('Unsupported CLI');
  }
  const bin = resolveBinary(llm.provider, llm.binaryPath);
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'voidfeed-agent-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(HOME|PATH|USER|LOGNAME|TMPDIR|LANG|LC_ALL|SHELL|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|CODEX_HOME|CLAUDE_CONFIG_DIR)$/i.test(key)));
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(bin, args, {
        cwd, env, timeout: 105000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
      }, (err, stdout) => {
        if (err || !stdout.trim()) return reject(new Error('Agent unavailable or empty response'));
        resolve(stdout.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
      });
      child.stdin?.on('error', () => child.kill());
      child.stdin?.end(prompt + '\n');
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function generateJson(llm: LlmConfig, system: string, data: string,
  temperature = 0.2, onText?: (delta: string) => void): Promise<string> {
  if (!llm.enabled) throw new Error('AI disabled');
  const prompt = system + '\n' + data;
  if (llm.provider === 'agy') return runAgy(prompt, llm, onText);
  if (isCli(llm)) return runCommand(prompt, llm);
  const key = process.env[llm.apiKeyEnv];
  if (!key) throw new Error('Missing AI credentials');
  const result = await postJson<{ choices?: {message?: {content?: string}}[] }>(
    llm.baseUrl.replace(/\/$/, '') + '/chat/completions',
    { model: llm.model, temperature, response_format: {type:'json_object'},
      messages: [{role:'system', content:system}, {role:'user', content:data}] },
    { headers: { Authorization: 'Bearer ' + key }, timeoutMs: 45000, redirect: 'error' }
  );
  return result.choices?.[0]?.message?.content ?? '';
}
