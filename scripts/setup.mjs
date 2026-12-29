// Dependency-free preflight. Never execute an agent or read its credentials or logs.
import { accessSync, constants, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, delimiter } from 'node:path';
import net from 'node:net';

function installed(name) {
  return [join(homedir(), '.local/bin'), ...(process.env.PATH || '').split(delimiter)].filter(Boolean).some(dir => {
    try { accessSync(join(dir, name), constants.X_OK); return true; } catch { return false; }
  });
}

const isMac = process.platform === 'darwin';
const [major, minor] = process.versions.node.split('.').map(Number);
const agents = ['codex', 'claude', 'agy'].filter(installed);
const config = ['voidfeed.yaml', 'voidfeed.yml', '~/.voidfeed/config.yaml']
  .find(p => existsSync(p.replace(/^~/, homedir())));
const portFree = await new Promise(resolve => {
  const server = net.createServer();
  server.on('error', () => resolve(false));
  server.listen(4173, '127.0.0.1', () => server.close(() => resolve(true)));
});
let displays = [];
let swift = false;
if (isMac) {
  try {
    execFileSync('/usr/bin/xcode-select', ['-p'], {stdio:'ignore'});
    const source = `
      import AppKit
      for (index, screen) in NSScreen.screens.enumerated() {
        let size = screen.visibleFrame.size
        print(index + 1, Int(size.width), Int(size.height))
      }
    `;
    const lines = execFileSync('/usr/bin/swift', ['-e', source], {encoding:'utf8', timeout:30000, stdio:['ignore','pipe','ignore']});
    swift = true;
    displays = lines.trim().split('\n').filter(Boolean).map(line => {
      const [index, width, height] = line.split(' ').map(Number);
      return {index, width, height};
    });
  } catch { /* A browser preview is still available. */ }
}
const report = {
  platform: process.platform, arch: process.arch, node: process.versions.node,
  nodeReady: major > 22 || (major === 22 && minor >= 12),
  swift, displays, agents, config: config || null, port4173Free: portFree,
  choices: {
    surface: ['desktop', 'browser', 'Plash'], model: ['off', ...agents, 'openai-compatible', 'command'],
    usage: ['off', 'codex', 'claude', 'agy'], personalX: ['off', 'extension'], login: ['off', 'server', 'desktop'],
  },
};
console.log(JSON.stringify(report, null, 2));
if (!process.argv.includes('--json')) {
  console.log('No settings changed. Pick a display, feed language, model, usage providers, X sync and login behavior.');
  console.log('See AGENTS.md for guided setup. For public feeds only, start with npm ci and npm run desktop.');
}
