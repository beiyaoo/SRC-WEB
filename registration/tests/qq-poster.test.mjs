import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {renderRosterPoster} from '../lib/qq-poster.mjs';

const ids=['red','orange','yellow','green','cyan','blue','purple','pink'];
const roster=(count=4,size=4)=>({teams:ids.slice(0,count).map((id,team)=>({id,players:Array.from({length:size},(_,slot)=>({name:`Player_${team}_${slot}`}))}))});
function decode(png) {
  assert.deepEqual(png.subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
  const data=[];let header;
  for(let offset=8;offset<png.length;) {
    const length=png.readUInt32BE(offset),type=png.toString('ascii',offset+4,offset+8),content=png.subarray(offset+8,offset+8+length);
    // Check every CRC as a real image decoder would, independently of the encoder.
    let crc=0xffffffff;
    for(const byte of png.subarray(offset+4,offset+8+length)) {
      crc^=byte;
      for(let bit=0;bit<8;bit++)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;
    }
    assert.equal(png.readUInt32BE(offset+8+length),(crc^0xffffffff)>>>0,`${type} CRC`);
    if(type==='IHDR')header=content;
    if(type==='IDAT')data.push(content);
    offset+=length+12;
    if(type==='IEND'){assert.equal(offset,png.length);break;}
  }
  assert.equal(header[8],8);assert.equal(header[9],2);
  const width=header.readUInt32BE(0),height=header.readUInt32BE(4),pixels=inflateSync(Buffer.concat(data)),stride=width*3+1;
  assert.equal(pixels.length,stride*height);
  for(let row=0;row<height;row++)assert.equal(pixels[row*stride],0,'None scanline filter');
  return {width,height,pixels,pixel(x,y){return [...pixels.subarray(y*stride+1+x*3,y*stride+4+x*3)];}};
}

test('all supported team counts and sizes produce valid bounded RGB PNGs',()=>{
  for(const count of [1,4,8])for(const size of [3,4]) {
    const png=renderRosterPoster({...roster(count,size),eventId:'league-2026'}),image=decode(png);
    assert.equal(image.width,1200);assert.ok(image.height>=600&&image.height<2000);
    assert.ok(png.length>1000&&png.length<500000,'compact enough for group image upload');
    const x=count===1?338:64;
    assert.deepEqual(image.pixel(x+12,234),[255,109,124],'red team accent is visible');
    assert.deepEqual(image.pixel(x+78,360),[234,242,252],'first player name is painted');
    if(count===8)assert.deepEqual(image.pixel(624,1374),[245,158,217],'last team card retains its distinct color');
  }
});

test('the exact player-name case and all legal characters affect the painted image',()=>{
  const original=roster(1),lower=structuredClone(original),upper=structuredClone(original);
  lower.teams[0].players[0].name='abcdefghijklmnop';
  upper.teams[0].players[0].name='ABCDEFGHIJKLMNOP';
  const lowerPng=renderRosterPoster(lower),upperPng=renderRosterPoster(upper);
  assert.notDeepEqual(lowerPng,upperPng);
  assert.deepEqual(lowerPng,renderRosterPoster(lower),'same roster renders deterministically');
  const digits=structuredClone(original);digits.teams[0].players[0].name='0123456789_AbCdE';
  assert.notDeepEqual(lowerPng,renderRosterPoster(digits));
});

test('ASCII event titles are rendered and Chinese titles fall back to the supplied event ID',()=>{
  const input=roster(1);
  assert.notDeepEqual(renderRosterPoster({...input,roundTitle:'Season 11'}),renderRosterPoster({...input,roundTitle:'Season 12'}));
  assert.deepEqual(renderRosterPoster({...input,roundTitle:'第十一届',eventId:'round-11'}),renderRosterPoster({...input,eventId:'round-11'}));
});

test('reject malformed, oversized, duplicate or unsupported team and player data',()=>{
  for(const input of [undefined,null,[],{}, {teams:[]},roster(2),{teams:Array(9).fill(roster(1).teams[0])}])assert.throws(()=>renderRosterPoster(input),TypeError);
  const malformed=[];
  for(const id of ['', 'white', '__proto__', 'RED', null, [], ['red'], {toString:()=> 'red'}]){const value=roster(1);value.teams[0].id=id;malformed.push(value);}
  for(const size of [0,1,2,5,100]){const value=roster(1);value.teams[0].players=Array.from({length:size},(_,i)=>({name:'Member_'+i}));malformed.push(value);}
  for(const name of ['', 'Ab', 'a'.repeat(17), '<@user>', 'bad-name', '玩家', 'line\nfeed', null, {}]){const value=roster(1);value.teams[0].players[0].name=name;malformed.push(value);}
  const duplicateTeam=roster(4);duplicateTeam.teams[1].id='red';malformed.push(duplicateTeam);
  const duplicatePlayer=roster(4);duplicatePlayer.teams[1].players[0].name='PLAYER_0_0';malformed.push(duplicatePlayer);
  for(const key of ['roundTitle','eventId'])for(const value of [null,{},'x'.repeat(121),'bad\ntitle'])malformed.push({...roster(1),[key]:value});
  for(const value of malformed)assert.throws(()=>renderRosterPoster(value),TypeError);
});
