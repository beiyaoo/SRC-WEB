'use strict';
const fs=require('fs');
const path=require('path');
const root=path.resolve(__dirname,'..');
const output=path.join(root,'public/vendor/skin3d');
fs.mkdirSync(output,{recursive:true});
require('esbuild').buildSync({
  entryPoints:[path.join(root,'node_modules/skin3d/dist/index.js')],
  outfile:path.join(output,'skin3d.js'),bundle:true,format:'esm',platform:'browser',target:'es2020',minify:true,
  legalComments:'eof',banner:{js:'/* skin3d 0.2.0 + Three.js + skinview-utils. See accompanying MIT licenses. */'}
});
for(const [name,target] of [['skin3d','LICENSE'],['three','LICENSE-THREE'],['skinview-utils','LICENSE-SKINVIEW-UTILS']]) {
  fs.copyFileSync(path.join(root,'node_modules',name,'LICENSE'),path.join(output,target));
}
console.log('已生成本站 skin3d 浏览器组件及许可证。');
