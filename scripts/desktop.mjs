import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../dist/config.js';

if (process.platform !== 'darwin') throw new Error('Native desktop requires macOS. Use npm start for the browser.');
const { config } = loadConfig();
const { host, port } = config.server;
if (host !== '127.0.0.1') throw new Error('Use server.host: 127.0.0.1 for the native desktop.');
const root = fileURLToPath(new URL('../', import.meta.url));
const attach = process.argv.includes('--attach');
const service = attach ? null : spawn(process.execPath, ['dist/cli.js','start'], {cwd:root, stdio:['ignore','inherit','inherit','ipc']});
let desktop;
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of [desktop, service]) {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 3000).unref();
    }
  }
}
function openDesktop() {
  if (stopping || desktop) return;
  desktop = spawn('dist/Voidfeed.app/Contents/MacOS/Voidfeed',
    process.argv.includes('--wallpaper') ? ['--wallpaper'] : [], {
      cwd:root, stdio:'inherit',
      env: { ...process.env, VOIDFEED_PORT:String(port), VOIDFEED_DISPLAY:String(config.display.screen ?? 1) },
    });
  desktop.on('error', err => { console.error(err.message); stop(1); });
  desktop.on('exit', code => stop(code ?? 0));
}
if (service) {
  service.on('message', msg => { if (msg === 'listening') openDesktop(); });
  service.on('error', err => { console.error(err.message); stop(1); });
  service.on('exit', code => stop(code ?? 1));
} else {
  const health = await fetch('http://127.0.0.1:' + port + '/api/health', {signal:AbortSignal.timeout(3000)}).then(r => r.json());
  if (!health.ok || !health.x) throw new Error('Please start the local Voidfeed service first.');
  openDesktop();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
