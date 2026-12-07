import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const output = path.join(root, 'shared/public/vendor/magic-ui');
const compiler = process.env.SRC_ESBUILD || path.join(root, 'runtime', process.platform === 'win32' ? 'esbuild.exe' : 'esbuild');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'src-magic-ui-'));
const bundle = path.join(temporary, 'effects.js');
const metafile = path.join(temporary, 'inputs.json');

try {
  execFileSync(compiler, [
    'effects.jsx', '--bundle', '--minify', '--format=esm', '--jsx=automatic',
    '--platform=browser', '--target=es2020', '--define:process.env.NODE_ENV="production"',
    '--legal-comments=eof', '--banner:js=/* Magic UI Border Beam, adapted for SRC. See LICENSES.txt. */',
    '--outfile=' + bundle, '--metafile=' + metafile,
  ], { cwd: import.meta.dirname, stdio: 'inherit', windowsHide: true });

  const packages = new Set();
  const { inputs } = JSON.parse(fs.readFileSync(metafile, 'utf8'));
  for (const input of Object.keys(inputs)) {
    const directories = input.split('/');
    const index = directories.lastIndexOf('node_modules');
    if (index === -1) continue;
    const scoped = directories[index + 1].startsWith('@');
    packages.add(path.resolve(import.meta.dirname, ...directories.slice(0, index + (scoped ? 3 : 2))));
  }

  const licenses = [...packages].map(directory => {
    const { name, version } = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const filename = fs.readdirSync(directory).find(file => /^licen[cs]e(?:[.][a-z]+)?$/i.test(file));
    if (!filename) throw Error('Missing bundled dependency license: ' + name);
    const license = path.join(directory, filename);
    return { name, text: `${name} ${version}\n\n${fs.readFileSync(license, 'utf8').trim()}` };
  });
  licenses.push({ name: 'Magic UI', text: 'Magic UI Border Beam\nhttps://magicui.design/docs/components/border-beam\n\n' + fs.readFileSync(path.join(import.meta.dirname, 'LICENSE'), 'utf8').trim() });
  licenses.sort((first, second) => first.name.localeCompare(second.name, 'en'));
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'effects.js'), fs.readFileSync(bundle));
  fs.writeFileSync(path.join(output, 'LICENSES.txt'), licenses.map(item => item.text).join('\n\n------------------------------------------------------------\n\n') + '\n');
} finally {
  for (const file of [bundle, metafile]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(temporary);
}
