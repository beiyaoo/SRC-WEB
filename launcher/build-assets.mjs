import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {brotliCompressSync,gzipSync,constants as compression} from 'node:zlib';
import {syncShared} from '../tools/sync-shared.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const root = path.resolve(import.meta.dirname, '..');
const compiler = process.env.SRC_ESBUILD || path.join(root, 'runtime', process.platform === 'win32' ? 'esbuild.exe' : 'esbuild');
const signature = 'esbuild-0.28.2-minify-mobile-v3';
function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name.startsWith('.')) return [];
    if(entry.isSymbolicLink())throw Error('前端源目录不能包含符号链接');
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : /\.(m?js|css)$/.test(entry.name) ? [file] : [];
  });
}
export function buildAssets(projectRoot = root) {
  if(fs.existsSync(path.join(projectRoot,'shared/manifest.json')))syncShared(projectRoot);
  const results = [];
  let verifiedCompiler = false;
  for (const [site, helper] of [['main', 'lib'], ['live', 'server'], ['registration', 'lib']]) {
    const publicDir = path.join(projectRoot, site, 'public');
    const outDir = path.join(projectRoot, site, '.protected-assets');
    if(fs.existsSync(outDir)&&fs.lstatSync(outDir).isSymbolicLink())throw Error('构建目录不能是符号链接');
    fs.mkdirSync(outDir, { recursive: true });
    const helperFile = path.join(projectRoot, site, helper, 'web-protection.cjs');
    const helperSource = fs.readFileSync(path.join(projectRoot, 'launcher/web-protection.cjs'));
    if (!fs.existsSync(helperFile) || !helperSource.equals(fs.readFileSync(helperFile))) fs.writeFileSync(helperFile, helperSource);
    const manifestFile = path.join(outDir, 'manifest.json');
    let previous; try { previous = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch {}
    const files = {};
    let before = 0, after = 0, compiled = 0, compressedBytes = 0, removed = 0;
    for (const source of walk(publicDir)) {
      const relative = path.relative(publicDir, source).replaceAll('\\', '/');
      const input = fs.readFileSync(source), sourceHash = digest(input);
      const output = path.join(outDir, relative), saved = previous?.files?.[relative];
      let data;
      if (previous?.signature === signature && saved?.sourceHash === sourceHash && fs.existsSync(output)) {
        data = fs.readFileSync(output); if (digest(data) !== saved.outputHash) data = null;
      }
      if (!data) {
        if (!verifiedCompiler) {
          if (execFileSync(compiler, ['--version'], { encoding: 'utf8', windowsHide: true }).trim() !== '0.28.2') throw Error('前端构建需要 esbuild 0.28.2');
          verifiedCompiler = true;
        }
        const css = source.endsWith('.css');
         
        const module = !css && /(^|[;\n])\s*(?:import\s|export\s)/m.test(input.toString());
        const args = ['--loader=' + (css ? 'css' : 'js'), '--minify', '--legal-comments=eof', '--charset=utf8'];
        if (css) args.push('--target=chrome90,firefox90,safari15,ios15', '--supported:nesting=false');
        else args.push('--target=es2022');
        if (module) args.push('--format=esm');
        data = execFileSync(compiler, args, { input, maxBuffer: 16 * 1024 * 1024, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output + '.tmp', data); fs.renameSync(output + '.tmp', output); compiled++;
      }
      const variants={};
      if(data.length>=1024)for(const [encoding,suffix,encode] of [['br','.br',value=>brotliCompressSync(value,{params:{[compression.BROTLI_PARAM_QUALITY]:5,[compression.BROTLI_PARAM_MODE]:compression.BROTLI_MODE_TEXT}})],['gzip','.gz',value=>gzipSync(value,{level:6})]]){
        const variantFile=output+suffix,prior=saved?.compressed?.[encoding];let bytes;
        if(previous?.signature===signature&&saved?.outputHash===digest(data)&&prior&&fs.existsSync(variantFile)){const cached=fs.readFileSync(variantFile);if(digest(cached)===prior.hash)bytes=cached;}
        bytes ||= encode(data);
        if(bytes.length>=data.length)continue;
        if(!fs.existsSync(variantFile)||!bytes.equals(fs.readFileSync(variantFile))){fs.writeFileSync(variantFile+'.tmp',bytes);fs.renameSync(variantFile+'.tmp',variantFile);}
        variants[encoding]={hash:digest(bytes),size:bytes.length};
      }
      for(const [encoding,suffix]of[['br','.br'],['gzip','.gz']])if(!variants[encoding]&&fs.existsSync(output+suffix)&&fs.lstatSync(output+suffix).isFile()&&!fs.lstatSync(output+suffix).isSymbolicLink()){fs.unlinkSync(output+suffix);removed++;}
      files[relative] = { sourceHash, outputHash: digest(data), ...(Object.keys(variants).length?{compressed:variants}:{}) };
      compressedBytes += variants.br?.size || data.length;
      before += input.length; after += data.length;
    }
    // Only remove formerly recorded generated outputs. Never sweep source or data directories.
    for(const relative of Object.keys(previous?.files||{})){
      if(Object.hasOwn(files,relative)||! /\.(?:m?js|css)$/.test(relative)||relative.includes('\\')||relative.split('/').some(part=>!part||part.startsWith('.')))continue;
      const old=path.resolve(outDir,relative);
      if(!old.startsWith(path.resolve(outDir)+path.sep))continue;
      let safe=true,current=outDir;
      for(const part of relative.split('/').slice(0,-1)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())safe=false;}
      if(!safe)continue;
      for(const file of [old,old+'.br',old+'.gz'])if(fs.existsSync(file)&&fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink()){fs.unlinkSync(file);removed++;}
    }
    const manifest = JSON.stringify({ signature, files }, null, 2) + '\n';
    if (!fs.existsSync(manifestFile) || fs.readFileSync(manifestFile, 'utf8') !== manifest) {
      fs.writeFileSync(manifestFile + '.tmp', manifest); fs.renameSync(manifestFile + '.tmp', manifestFile);
    }
    results.push({ site, files: Object.keys(files).length, compiled, before, after, brotliBytes:compressedBytes, removed });
  }
  return results;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log(JSON.stringify(buildAssets(), null, 2));
