 
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Font, Glyph, Path} from '../node_modules/three/examples/jsm/libs/opentype.module.js';

 
const shapes = {
  '0':['11111','11111','11011','11011','11011','11011','11111','11111'],
  '1':['01110','11110','11110','00110','00110','00110','11111','11111'],
  '2':['11111','11111','00011','11111','11111','11000','11111','11111'],
  '3':['11111','11111','00011','01111','01111','00011','11111','11111'],
  '4':['11011','11011','11011','11011','11111','11111','00011','00011'],
  '5':['11111','11111','11000','11111','11111','00011','11111','11111'],
  '6':['11111','11111','11000','11111','11011','11011','11111','11111'],
  '7':['11111','11111','00011','00011','00110','00110','00110','00110'],
  '8':['11111','11011','11011','11111','11111','11011','11011','11111'],
  '9':['11111','11111','11011','11011','11111','00011','11111','11111'],
  ':':['000','011','011','000','000','011','011','000'],
  '-':['00000','00000','00000','11111','11111','00000','00000','00000'],
};
function outline(rows) {
  const path=new Path();
  rows.forEach((row,y)=>{
    for(let x=0;x<row.length;x++) {
      if(row[x]!=='1')continue;
      const start=x;while(row[x+1]==='1')x++;
      const left=30+start*100,right=30+(x+1)*100,bottom=(7-y)*100;
      path.moveTo(left,bottom);path.lineTo(right,bottom);path.lineTo(right,bottom+100);path.lineTo(left,bottom+100);path.close();
    }
  });
  return path;
}
const glyphs=[new Glyph({name:'.notdef',advanceWidth:600,path:new Path()})];
for(const [character,rows] of Object.entries(shapes))glyphs.push(new Glyph({name:character===':'?'colon':character==='-'?'hyphen':'digit'+character,unicode:character.charCodeAt(0),advanceWidth:character===':'?360:600,path:outline(rows)}));
const font=new Font({familyName:'SRC Block Numerals',styleName:'Black',unitsPerEm:1000,ascender:850,descender:-150,glyphs});
font.tables.os2.usWeightClass=900;
const directory=new URL('../public/assets/fonts/',import.meta.url);fs.mkdirSync(directory,{recursive:true});
const destination=new URL('src-block-numerals.otf',directory);
fs.writeFileSync(destination,Buffer.from(font.toArrayBuffer()));
console.log('Generated '+fileURLToPath(destination));
