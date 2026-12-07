import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const cache = path.join(root, '.runtime/license-upstream-cache');
const runtime = path.join(root, 'runtime');
fs.mkdirSync(cache, { recursive: true });
const hash = (data, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(data).digest(encoding);
const legalName = name => /^(?:LICENSE|LICENCE|NOTICE|AUTHORS|CONTRIBUTORS|COPYING|COPYRIGHT|PATENTS|OFL)(?:[-._]|$)/i.test(name) && !/\.json$/i.test(name);
const escapeModule = text => text.replace(/[A-Z]/g, letter => '!' + letter.toLowerCase());

async function download(url, file) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  let error;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(90000), headers: { 'User-Agent': 'SRC-license-collector' } });
      if (!response.ok) throw Error(`${response.status} ${url}`);
      const data = Buffer.from(await response.arrayBuffer());
      fs.writeFileSync(file + '.tmp', data);
      fs.renameSync(file + '.tmp', file);
      return data;
    } catch (failure) { error = failure; }
  }
  throw error;
}

function zipEntries(zip) {
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65557) && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw Error('Invalid ZIP directory');
  const count = zip.readUInt16LE(end + 10), entries = [];
  let offset = zip.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw Error('Invalid ZIP entry');
    const method = zip.readUInt16LE(offset + 10), size = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28), extra = zip.readUInt16LE(offset + 30), comment = zip.readUInt16LE(offset + 32);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const local = zip.readUInt32LE(offset + 42);
    const dataOffset = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (!name.endsWith('/')) entries.push({ name, read() {
      const compressed = zip.subarray(dataOffset, dataOffset + size);
      if (method === 0) return compressed;
      if (method === 8) return inflateRawSync(compressed);
      throw Error('Unsupported ZIP compression');
    } });
    offset += 46 + nameLength + extra + comment;
  }
  return entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

async function collectModule(module) {
  const escaped = `${escapeModule(module.name)}/@v/${escapeModule(module.version)}`;
  const source = `https://proxy.golang.org/${escaped}.zip`;
  const mirror = `https://goproxy.cn/${escaped}.zip`;
  const archive = await download(mirror, path.join(cache, hash(source) + '.zip'));
  const entries = zipEntries(archive), sum = createHash('sha256'), notices = [];
  const prefix = `${module.name}@${module.version}/`;
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) throw Error(`Unexpected module path: ${entry.name}`);
    const data = entry.read();
    sum.update(`${hash(data)}  ${entry.name}\n`);
    const relative = entry.name.slice(prefix.length);
    if (legalName(path.posix.basename(relative))) notices.push({ path: relative, sha256: hash(data), text: data.toString('utf8') });
  }
  const integrity = 'h1:' + sum.digest('base64');
  if (module.integrity && integrity !== module.integrity) throw Error(`Checksum mismatch: ${module.name}@${module.version}`);
  if (!notices.length) throw Error(`No license found: ${module.name}@${module.version}`);
  return { ...module, integrity, integrityVerified: !!module.integrity, source, downloadSource: mirror, notices };
}

async function collectGo(version) {
  const tag = 'go' + version;
  const treeURL = `https://api.github.com/repos/golang/go/git/trees/${tag}?recursive=1`;
  const tree = JSON.parse(await download(treeURL, path.join(cache, tag + '-tree.json')));
  if (!Array.isArray(tree.tree) || tree.truncated) throw Error(`Incomplete Go source tree: ${tag}`);
  const files = tree.tree.filter(entry => entry.type === 'blob' && legalName(path.posix.basename(entry.path)));
  const notices = [];
  for (const file of files) {
    const url = `https://api.github.com/repos/golang/go/git/blobs/${file.sha}`;
    const blob = JSON.parse(await download(url, path.join(cache, file.sha + '.json')));
    if (blob.encoding !== 'base64') throw Error(`Invalid Go license blob: ${file.path}`);
    const data = Buffer.from(blob.content, 'base64');
    if (hash(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]), 'sha1') !== file.sha) throw Error(`Go blob checksum mismatch: ${file.path}`);
    notices.push({ path: file.path, sha256: hash(data), text: data.toString('utf8') });
  }
  return { name: 'Go', version, source: `https://github.com/golang/go/tree/${tag}`, notices };
}

function render(title, components) {
  return `${title}\n\nOriginal upstream license, copyright, patent and attribution texts are reproduced below.\nSome modules contain notices for optional or test code; these are retained conservatively.\nSource archives are linked for each module, including any applicable source availability obligations.\nThe bundled tool binaries have not been modified by this project.\n\n` + components.map(component => {
    const heading = `${component.name}@${component.version}`;
    return `${'='.repeat(78)}\n${heading}\nSource: ${component.source}\n${component.integrity ? `Go module checksum: ${component.integrity}\n` : ''}\n` + component.notices.map(notice => `--- ${notice.path} ---\n${notice.text}${notice.text.endsWith('\n') ? '' : '\n'}`).join('\n');
  }).join('\n');
}

const caddyInfo = execFileSync(path.join(runtime, 'caddy.exe'), ['build-info'], { encoding: 'utf8', windowsHide: true });
const caddyVersion = execFileSync(path.join(runtime, 'caddy.exe'), ['version'], { encoding: 'utf8', windowsHide: true }).trim().split(/\s+/)[0].replace(/^v/, '');
const caddyGo = caddyInfo.match(/^go\s+go([\d.]+)/m)?.[1];
const caddyModules = [...caddyInfo.matchAll(/^\s*dep\s+(\S+)\s+(\S+)\s+(h1:\S+)/gm)].map(match => ({ name: match[1], version: match[2], integrity: match[3] }));
if (!caddyGo || !caddyModules.length || /vcs\.modified=true/.test(caddyInfo)) throw Error('Cannot establish unmodified Caddy build');
const esbuildVersion = execFileSync(path.join(runtime, 'esbuild.exe'), ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
const esbuildGoVersions = [...new Set(fs.readFileSync(path.join(runtime, 'esbuild.exe')).toString('latin1').match(/go1\.\d+\.\d+/g))];
if (esbuildGoVersions.length !== 1) throw Error('Cannot establish esbuild Go version');
const esbuildModURL = `https://api.github.com/repos/evanw/esbuild/contents/go.mod?ref=v${esbuildVersion}`;
const esbuildMod = JSON.parse(await download(esbuildModURL, path.join(cache, 'esbuild-' + esbuildVersion + '-go.mod.json')));
const goMod = Buffer.from(esbuildMod.content, 'base64').toString('utf8');
const esbuildSumURL = `https://api.github.com/repos/evanw/esbuild/contents/go.sum?ref=v${esbuildVersion}`;
const esbuildSum = JSON.parse(await download(esbuildSumURL, path.join(cache, 'esbuild-' + esbuildVersion + '-go.sum.json')));
const goSum = Buffer.from(esbuildSum.content, 'base64').toString('utf8');
const esbuildRequires = [...goMod.matchAll(/^require\s+(\S+)\s+(v\S+)/gm)].map(match => {
  const line = goSum.split('\n').find(line => line.startsWith(`${match[1]} ${match[2]} `));
  if (!line) throw Error('Missing esbuild dependency checksum');
  return { name: match[1], version: match[2], integrity: line.split(' ')[2] };
});
if (!esbuildRequires.length || /^require\s*\(/m.test(goMod)) throw Error('Review esbuild dependency declarations before collection');
const modules = [...caddyModules, ...esbuildRequires], results = new Map(), failures = [];
let cursor = 0, done = 0;
await Promise.all(Array.from({ length: 3 }, async () => {
  while (cursor < modules.length) {
    const module = modules[cursor++], key = `${module.name}@${module.version}`;
    try { results.set(key, await collectModule(module)); }
    catch (error) { failures.push({ ...module, error: error.message }); }
    done++;
    if (done % 10 === 0 || done === modules.length) console.log(`License archives checked: ${done}/${modules.length}`);
  }
}));
if (failures.length) {
  fs.writeFileSync(path.join(cache, 'failures.json'), JSON.stringify(failures, null, 2) + '\n');
  throw Error(`${failures.length} modules require further review; see .runtime/license-upstream-cache/failures.json`);
}
const goCaddy = await collectGo(caddyGo);
const goEsbuild = await collectGo(esbuildGoVersions[0].slice(2));
const caddyComponents = [goCaddy, ...caddyModules.map(module => results.get(`${module.name}@${module.version}`))];
const esbuildComponents = [goEsbuild, ...esbuildRequires.map(module => results.get(`${module.name}@${module.version}`))];
fs.writeFileSync(path.join(runtime, 'Caddy-THIRD-PARTY-NOTICES.txt'), render(`Caddy ${caddyVersion} — third-party notices`, caddyComponents));
fs.writeFileSync(path.join(runtime, 'esbuild-THIRD-PARTY-NOTICES.txt'), render(`esbuild ${esbuildVersion} — third-party notices`, esbuildComponents));
const summarize = component => ({ ...component, notices: component.notices.map(({ text, ...notice }) => notice) });
const nodeVersion = execFileSync(path.join(runtime, 'node.exe'), ['--version'], { encoding:'utf8',windowsHide:true }).trim().replace(/^v/,'');
const manifest = { collectedAt: new Date().toISOString(), node: { version:nodeVersion, source:`https://nodejs.org/dist/v${nodeVersion}/`, binarySha256:hash(fs.readFileSync(path.join(runtime,'node.exe'))), notices:[{path:'LICENSE',sha256:hash(fs.readFileSync(path.join(runtime,'LICENSE')))}] }, caddy: { version: caddyVersion, goVersion: caddyGo, binarySha256: hash(fs.readFileSync(path.join(runtime, 'caddy.exe'))), components: caddyComponents.map(summarize) }, esbuild: { version: esbuildVersion, goVersion: goEsbuild.version, dependencyEvidence: esbuildModURL, binarySha256: hash(fs.readFileSync(path.join(runtime, 'esbuild.exe'))), components: esbuildComponents.map(summarize) } };
fs.writeFileSync(path.join(runtime, 'THIRD-PARTY-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ caddyVersion, caddyDependencies: caddyModules.length, esbuildVersion, esbuildDependencies: esbuildRequires.length, goVersions: [caddyGo, goEsbuild.version], licenseFiles: [...caddyComponents, ...esbuildComponents].reduce((count, component) => count + component.notices.length, 0) }));
