import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';

const root = path.resolve(import.meta.dirname, '..');
try {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: path.join(root, '.env') },
    'data-dir': { type: 'string', default: path.join(root, 'data') },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8787' },
    'trust-proxy': { type: 'boolean', default: false },
  } });
  const envFile = path.resolve(values.config);
  const dataDir = path.resolve(values['data-dir']);
  if (!/^\d+$/.test(values.port) || Number(values.port) < 1 || Number(values.port) > 65535) throw new Error('Port must be between 1 and 65535.');
  if (!['127.0.0.1', '0.0.0.0', '::1'].includes(values.host)) throw new Error('Host must be 127.0.0.1, 0.0.0.0 or ::1.');
  if (values['trust-proxy'] && values.host === '0.0.0.0') throw new Error('Use a loopback host when trusting the local reverse proxy.');
  const dataFile = path.join(dataDir, 'leaderboard.json').replaceAll('\\', '/');
  if (/[\r\n"'`$]/.test(dataFile)) throw new Error('Data path contains unsupported characters.');
  if (fs.existsSync(envFile)) throw new Error(`Configuration already exists: ${envFile}. Edit it manually; keys were not changed.`);
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const content = [
    '# Generated on this server. Keep this file private.',
    `SRC_HOST=${values.host}`,
    `SRC_PORT=${values.port}`,
    `SRC_DATA_FILE="${dataFile}"`,
    `SRC_API_KEY=${randomBytes(32).toString('hex')}`,
    `SRC_ADMIN_KEY=${randomBytes(32).toString('hex')}`,
    'SRC_DISABLE_AUTH=false',
    `SRC_TRUST_PROXY=${values['trust-proxy']}`,
    'SRC_SEED=empty',
    'SRC_VERBOSE=false',
    '',
  ].join('\n');
  fs.writeFileSync(envFile, content, { flag: 'wx', mode: 0o600 });
  console.log(`Created configuration: ${envFile}`);
  console.log(`Data directory: ${dataDir}`);
  console.log('New independent admin and ingest keys are stored in the configuration. Existing league files were not modified.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
