import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {syncShared} from '../tools/sync-shared.mjs';

 
export function syncHeaderAssets(root = path.resolve(import.meta.dirname, '..')) {
  return syncShared(root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  syncHeaderAssets();
  console.log('已按 shared/manifest.json 同步共享组件。');
}
