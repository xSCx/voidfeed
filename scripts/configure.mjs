import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { stringify } from 'yaml';

function configure() {
  const options = Object.fromEntries(['agent','usage','screen','port','lang','mode','ask','model','binary','base-url']
    .map(key => [key, {type:'string'}]));
  const { values:v } = parseArgs({ options: { ...options, music:{type:'boolean'}, x:{type:'boolean'}, write:{type:'boolean'} } });
  const one = (key, choices) => {
    const value = v[key] ?? choices[0];
    if (!choices.includes(value)) throw new Error('Choose --' + key + ' from ' + choices.join(', '));
    return value;
  };
  const agent = one('agent', ['off','codex','claude','agy','openai-compatible','command']);
  const ask = one('ask', ['copy','inline','ghostty-agy']);
  const mode = one('mode', ['board','spotlight','stream']);
  const lang = one('lang', ['original','zh','bilingual']);
  const ids = v.usage && v.usage !== 'off' ? v.usage.split(',') : [];
  if (ids.some(id => !['agy','claude','codex'].includes(id))) throw new Error('Use --usage codex,claude,agy or off');
  const screen = Number(v.screen ?? 1), port = Number(v.port ?? 4173);
  if (!Number.isSafeInteger(screen) || screen < 1) throw new Error('Invalid --screen');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid --port');
  if (v.x && port !== 4173) throw new Error('The Chrome extension requires port 4173');
  if (ask === 'inline' && agent === 'off') throw new Error('Inline answers require --agent');
  if (['openai-compatible','agy'].includes(agent) && !v.model) throw new Error('Choose --model');
  if (agent === 'command' && !v.binary) throw new Error('Choose a trusted --binary');
  if (v['base-url']) {
    const url = new URL(v['base-url']);
    if (agent !== 'openai-compatible' || url.username || url.password || url.search || url.hash ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) {
      throw new Error('Choose a credential-free HTTPS or loopback API base URL');
    }
  }
  const config = {
    server:{host:'127.0.0.1',port},
    display:{screen,mode,lang}, ask,
    llm: agent === 'off' ? {enabled:false} : {
      enabled:true, provider:agent, model:v.model, binaryPath:v.binary, baseUrl:v['base-url'],
    },
    usage:{ enabled:ids.length > 0, ...Object.fromEntries(ids.map(id => [id,{enabled:true}])) },
    music:{enabled:!!v.music},
    x:{enabled:!!v.x,mode:'extension'},
  };
  const yaml = stringify(config);
  if (!v.write) return console.log(yaml);
  const dir = join(homedir(), '.voidfeed');
  const target = join(dir, 'config.yaml');
  if (['voidfeed.yaml','voidfeed.yml',target].some(p => existsSync(p))) throw new Error('Existing config found. No changes made.');
  mkdirSync(dir,{recursive:true,mode:0o700});
  writeFileSync(target, yaml, {flag:'wx',mode:0o600});
  console.log('Created ~/.voidfeed/config.yaml');
}
try { configure(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
