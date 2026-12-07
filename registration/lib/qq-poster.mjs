import {deflateSync} from 'node:zlib';

// A small built-in pixel font keeps automated announcements identical on Windows,
// Linux and Docker without a browser, native renderer, external font or network I/O.
const FONT = {
  A:['01110','10001','10001','11111','10001','10001','10001'],
  B:['11110','10001','10001','11110','10001','10001','11110'],
  C:['01111','10000','10000','10000','10000','10000','01111'],
  D:['11110','10001','10001','10001','10001','10001','11110'],
  E:['11111','10000','10000','11110','10000','10000','11111'],
  F:['11111','10000','10000','11110','10000','10000','10000'],
  G:['01111','10000','10000','10111','10001','10001','01111'],
  H:['10001','10001','10001','11111','10001','10001','10001'],
  I:['11111','00100','00100','00100','00100','00100','11111'],
  J:['00111','00010','00010','00010','10010','10010','01100'],
  K:['10001','10010','10100','11000','10100','10010','10001'],
  L:['10000','10000','10000','10000','10000','10000','11111'],
  M:['10001','11011','10101','10101','10001','10001','10001'],
  N:['10001','11001','10101','10011','10001','10001','10001'],
  O:['01110','10001','10001','10001','10001','10001','01110'],
  P:['11110','10001','10001','11110','10000','10000','10000'],
  Q:['01110','10001','10001','10001','10101','10010','01101'],
  R:['11110','10001','10001','11110','10100','10010','10001'],
  S:['01111','10000','10000','01110','00001','00001','11110'],
  T:['11111','00100','00100','00100','00100','00100','00100'],
  U:['10001','10001','10001','10001','10001','10001','01110'],
  V:['10001','10001','10001','10001','10001','01010','00100'],
  W:['10001','10001','10001','10101','10101','10101','01010'],
  X:['10001','10001','01010','00100','01010','10001','10001'],
  Y:['10001','10001','01010','00100','00100','00100','00100'],
  Z:['11111','00001','00010','00100','01000','10000','11111'],
  a:['00000','00000','01110','00001','01111','10001','01111'],
  b:['10000','10000','10110','11001','10001','10001','11110'],
  c:['00000','00000','01111','10000','10000','10000','01111'],
  d:['00001','00001','01101','10011','10001','10001','01111'],
  e:['00000','00000','01110','10001','11111','10000','01111'],
  f:['00110','01001','01000','11100','01000','01000','01000'],
  g:['00000','01111','10001','10001','01111','00001','01110'],
  h:['10000','10000','10110','11001','10001','10001','10001'],
  i:['00100','00000','01100','00100','00100','00100','01110'],
  j:['00010','00000','00110','00010','00010','10010','01100'],
  k:['10000','10000','10001','10010','11100','10010','10001'],
  l:['01100','00100','00100','00100','00100','00100','01110'],
  m:['00000','00000','11010','10101','10101','10101','10101'],
  n:['00000','00000','10110','11001','10001','10001','10001'],
  o:['00000','00000','01110','10001','10001','10001','01110'],
  p:['00000','11110','10001','10001','11110','10000','10000'],
  q:['00000','01111','10001','10001','01111','00001','00001'],
  r:['00000','00000','10110','11001','10000','10000','10000'],
  s:['00000','00000','01111','10000','01110','00001','11110'],
  t:['01000','01000','11100','01000','01000','01001','00110'],
  u:['00000','00000','10001','10001','10001','10011','01101'],
  v:['00000','00000','10001','10001','10001','01010','00100'],
  w:['00000','00000','10001','10001','10101','10101','01010'],
  x:['00000','00000','10001','01010','00100','01010','10001'],
  y:['00000','10001','10001','10001','01111','00001','01110'],
  z:['00000','00000','11111','00010','00100','01000','11111'],
  0:['01110','10001','10011','10101','11001','10001','01110'],
  1:['00100','01100','00100','00100','00100','00100','01110'],
  2:['01110','10001','00001','00010','00100','01000','11111'],
  3:['11110','00001','00001','01110','00001','00001','11110'],
  4:['00010','00110','01010','10010','11111','00010','00010'],
  5:['11111','10000','10000','11110','00001','00001','11110'],
  6:['01110','10000','10000','11110','10001','10001','01110'],
  7:['11111','00001','00010','00100','01000','01000','01000'],
  8:['01110','10001','10001','01110','10001','10001','01110'],
  9:['01110','10001','10001','01111','00001','00001','01110'],
  ' ':['00000','00000','00000','00000','00000','00000','00000'],
  _:['00000','00000','00000','00000','00000','00000','11111'],
  '-':['00000','00000','00000','11111','00000','00000','00000'],
  '.':['00000','00000','00000','00000','00000','00110','00110'],
  ':':['00000','00110','00110','00000','00110','00110','00000'],
  '/':['00001','00001','00010','00100','01000','10000','10000'],
  '#':['01010','01010','11111','01010','11111','01010','01010'],
  '+':['00000','00100','00100','11111','00100','00100','00000'],
  '(' :['00010','00100','01000','01000','01000','00100','00010'],
  ')' :['01000','00100','00010','00010','00010','00100','01000'],
  '?':['01110','10001','00001','00010','00100','00000','00100'],
};

const COLORS = {
  red:[255,109,124], orange:[255,175,97], yellow:[247,218,109], green:[126,224,156],
  cyan:[106,222,225], blue:[126,178,255], purple:[190,153,255], pink:[245,158,217],
};
const INK = [234,242,252], MUTED = [130,151,178], BRAND = [126,239,198];
const CRC_TABLE = Uint32Array.from({length:256}, (_, index) => {
  let value=index;
  for(let bit=0;bit<8;bit++)value=value&1?0xedb88320^(value>>>1):value>>>1;
  return value>>>0;
});
function chunk(type, bytes) {
  const label=Buffer.from(type,'ascii'), output=Buffer.alloc(bytes.length+12);
  output.writeUInt32BE(bytes.length,0);label.copy(output,4);bytes.copy(output,8);
  let crc=0xffffffff;
  for(const byte of output.subarray(4,bytes.length+8))crc=CRC_TABLE[(crc^byte)&255]^(crc>>>8);
  output.writeUInt32BE((crc^0xffffffff)>>>0,bytes.length+8);
  return output;
}

function validate(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||!Array.isArray(input.teams)||![1,4,8].includes(input.teams.length))throw new TypeError('分队海报须包含 1、4 或 8 支队伍');
  const teamIds=new Set(), names=new Set();
  for(const team of input.teams) {
    if(!team||typeof team!=='object'||Array.isArray(team)||typeof team.id!=='string'||!Object.hasOwn(COLORS,team.id)||teamIds.has(team.id))throw new TypeError('分队海报包含无效或重复的队伍');
    teamIds.add(team.id);
    if(!Array.isArray(team.players)||![3,4].includes(team.players.length))throw new TypeError('分队海报每队须包含 3 或 4 位玩家');
    for(const player of team.players) {
      if(!player||typeof player!=='object'||Array.isArray(player)||typeof player.name!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(player.name)||names.has(player.name.toLowerCase()))throw new TypeError('分队海报包含无效或重复的玩家 ID');
      names.add(player.name.toLowerCase());
    }
  }
  for(const key of ['eventId','roundTitle'])if(input[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>120||/[\u0000-\u001f\u007f]/.test(input[key])))throw new TypeError('分队海报届次信息无效');
}

/** Render supplied, authorized roster data only. Publication checks belong to the caller. */
export function renderRosterPoster(input) {
  validate(input);
  const {teams}=input, width=1200, columns=teams.length===1?1:2, rows=Math.ceil(teams.length/columns);
  const top=232, cardWidth=524, cardHeight=356, gap=24, height=top+rows*cardHeight+(rows-1)*gap+88;
  const stride=width*3+1, pixels=Buffer.alloc(stride*height);
  function rect(x,y,w,h,color) {
    const startX=Math.max(0,Math.floor(x)),endX=Math.min(width,Math.ceil(x+w));
    const startY=Math.max(0,Math.floor(y)),endY=Math.min(height,Math.ceil(y+h));
    for(let row=startY;row<endY;row++) {
      let offset=row*stride+1+startX*3;
      for(let col=startX;col<endX;col++){pixels[offset++]=color[0];pixels[offset++]=color[1];pixels[offset++]=color[2];}
    }
  }
  const textWidth=(value,scale)=>(value.length*6-1)*scale;
  function text(value,x,y,scale,color) {
    for(const char of value) {
      const glyph=FONT[char]||FONT['?'];
      for(let row=0;row<7;row++)for(let col=0;col<5;col++)if(glyph[row][col]==='1')rect(x+col*scale,y+row*scale,scale,scale,color);
      x+=6*scale;
    }
  }
  const right=(value,x,y,scale,color)=>text(value,x-textWidth(value,scale),y,scale,color);
  rect(0,0,width,height,[8,14,25]);
  for(let x=0;x<width;x+=48)rect(x,0,1,height,[13,22,37]);
  for(let y=0;y<height;y+=48)rect(0,y,width,1,[13,22,37]);
  rect(0,0,width,8,BRAND);
  // Pixel emblem and a restrained, high-contrast header.
  rect(64,51,34,34,BRAND);rect(72,59,18,18,[8,14,25]);rect(86,73,12,12,BRAND);
  text('SRC',116,48,6,BRAND);
  right('OFFICIAL TEAM ANNOUNCEMENT',1136,61,2,MUTED);
  text('TEAM ROSTER',64,112,8,INK);
  const count=String(teams.length).padStart(2,'0');
  right(count+' TEAMS',1136,127,3,BRAND);
  const title=input.roundTitle&&/^[\x20-\x7e]+$/.test(input.roundTitle)?input.roundTitle:input.eventId||'';
  const subtitle=title?('EVENT / '+title).slice(0,66):'SRC LEAGUE / TEAM ANNOUNCEMENT';
  text(subtitle,64,187,2,MUTED);rect(64,215,1072,1,[42,57,76]);

  teams.forEach((team,index)=>{
    const x=columns===1?(width-cardWidth)/2:64+(index%2)*(cardWidth+gap), y=top+Math.floor(index/columns)*(cardHeight+gap);
    const accent=COLORS[team.id];
    rect(x+6,y+8,cardWidth,cardHeight,[5,9,16]);rect(x,y,cardWidth,cardHeight,[42,57,76]);
    rect(x+1,y+1,cardWidth-2,cardHeight-2,[17,27,43]);rect(x,y,cardWidth,5,accent);
    text(team.id.toUpperCase(),x+24,y+29,5,accent);
    right(String(team.players.length).padStart(2,'0')+' PLAYERS',x+cardWidth-24,y+39,2,MUTED);
    text('SRC / TEAM '+String(index+1).padStart(2,'0'),x+24,y+76,2,MUTED);
    rect(x+24,y+104,cardWidth-48,1,[42,57,76]);
    team.players.forEach((player,slot)=>{
      const memberY=y+128+slot*52;
      rect(x+24,memberY-2,34,32,accent.map(value=>Math.round(value*0.18+15)));
      text(String(slot+1).padStart(2,'0'),x+30,memberY+7,2,accent);
      text(player.name,x+78,memberY,4,INK);
    });
    rect(x+24,y+cardHeight-20,cardWidth-48,1,[30,44,62]);
  });
  const footer=height-44, total=teams.reduce((sum,team)=>sum+team.players.length,0);
  rect(64,footer,10,10,BRAND);text('SRC LEAGUE',88,footer-2,2,MUTED);
  right(count+' TEAMS / '+String(total).padStart(2,'0')+' PLAYERS',1136,footer-2,2,MUTED);

  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);
  header[8]=8;header[9]=2; // 8-bit RGB; every scanline uses the PNG None filter.
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
