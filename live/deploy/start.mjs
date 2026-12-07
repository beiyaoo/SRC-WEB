import fs from 'node:fs';
import path from 'node:path';
import { loadEnvFile } from 'node:process';

 
const root = path.resolve(import.meta.dirname, '..');
try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24 or newer is required.');
  process.chdir(root);
  const envFile = process.env.SRC_ENV_FILE ? path.resolve(process.env.SRC_ENV_FILE) : path.join(root, '.env');
  if (fs.existsSync(envFile)) loadEnvFile(envFile);
  else if (process.env.SRC_ENV_FILE) throw new Error(`Configuration file not found: ${envFile}`);
  for (const key of ['SRC_API_KEY', 'SRC_ADMIN_KEY']) {
    const value = process.env[key] || '';
    if (value.length < 32 || /replace-with|change-me|src-dev-key/i.test(value)) throw new Error(`${key} needs a private key of at least 32 characters. Run node deploy/setup.mjs first.`);
  }
  if (process.env.SRC_API_KEY === process.env.SRC_ADMIN_KEY) throw new Error('Use different admin and ingest keys.');
  if (/^(1|true|yes|on)$/i.test(process.env.SRC_DISABLE_AUTH || '')) throw new Error('Authentication must remain enabled in the server deployment.');
  process.env.SRC_HOST ||= '127.0.0.1';
  process.env.SRC_SEED ||= 'empty';
  const port = process.env.SRC_PORT || process.env.PORT || '8787';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('SRC_PORT must be between 1 and 65535.');
  if (/^(1|true|yes|on)$/i.test(process.env.SRC_TRUST_PROXY || '') && !['127.0.0.1', '::1'].includes(process.env.SRC_HOST)) throw new Error('Trust the proxy only while listening on a loopback address.');
  await import('../server/server.js');
} catch (error) {
  console.error(`[deploy] ${error.message}`);
  process.exitCode = 1;
}
