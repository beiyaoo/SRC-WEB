'use strict';

const fs=require('fs/promises');
const path=require('path');
const crypto=require('crypto');
const MAX_IMAGE_BYTES=8*1024*1024;
const IMAGE_TYPES={png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif'};
const failure=(statusCode,message)=>Object.assign(new Error(message),{statusCode});

function imageType(bytes) {
  if(bytes.length>=45 && bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' &&
    bytes.toString('ascii',12,16)==='IHDR' && bytes.readUInt32BE(16)>0 && bytes.readUInt32BE(20)>0 &&
    bytes.subarray(-12).toString('hex')==='0000000049454e44ae426082')return 'png';
  if(bytes.length>=4 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 &&
    bytes[bytes.length-2]===255 && bytes[bytes.length-1]===217)return 'jpg';
  if(bytes.length>=30 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP' &&
    bytes.readUInt32LE(4)+8===bytes.length && ['VP8 ','VP8L','VP8X'].includes(bytes.toString('ascii',12,16)))return 'webp';
  if(bytes.length>=14 && ['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6)) &&
    bytes.readUInt16LE(6)>0 && bytes.readUInt16LE(8)>0 && bytes[bytes.length-1]===59)return 'gif';
  throw failure(400,'请选择有效的 PNG、JPG、WebP 或 GIF 图片');
}

function createMedia(directory) {
  async function upload(input) {
    if(!input || typeof input.base64!=='string' || !Object.values(IMAGE_TYPES).includes(input.mime))
      throw failure(400,'仅支持 PNG、JPG、WebP 或 GIF 图片');
    const encoded=input.base64;
    if(encoded.length>Math.ceil(MAX_IMAGE_BYTES/3)*4)throw failure(413,'图片不能超过 8 MB');
    if(!encoded || encoded.length%4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw failure(400,'图片数据格式不正确');
    const bytes=Buffer.from(encoded,'base64');
    if(bytes.length>MAX_IMAGE_BYTES)throw failure(413,'图片不能超过 8 MB');
    if(bytes.toString('base64')!==encoded)throw failure(400,'图片数据格式不正确');
    const ext=imageType(bytes);
    if(IMAGE_TYPES[ext]!==input.mime)throw failure(400,'图片格式与文件类型不一致');
    const name=crypto.createHash('sha256').update(bytes).digest('hex')+'.'+ext;
    await fs.mkdir(directory,{recursive:true});
    try{await fs.writeFile(path.join(directory,name),bytes,{flag:'wx'});}
    catch(error){if(error.code!=='EEXIST')throw error;}
    return {url:'/api/media/'+name,bytes:bytes.length};
  }
  async function serve(req,res,pathname) {
    if(!pathname.startsWith('/api/media/'))return false;
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});res.end();return true;}
    const match=/^\/api\/media\/([a-f0-9]{64})\.(png|jpg|webp|gif)$/.exec(pathname);
    if(!match){res.writeHead(404);res.end();return true;}
    let bytes;
    try{bytes=await fs.readFile(path.join(directory,match[1]+'.'+match[2]));}
    catch(error){if(error.code!=='ENOENT')throw error;res.writeHead(404);res.end();return true;}
    const etag='"'+match[1]+'"';
    const headers={'Content-Type':IMAGE_TYPES[match[2]],'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=31536000, immutable',ETag:etag};
    if(req.headers['if-none-match']===etag){res.writeHead(304,headers);res.end();return true;}
    res.writeHead(200,{...headers,'Content-Length':bytes.length});res.end(req.method==='HEAD'?undefined:bytes);return true;
  }
  return {upload,serve};
}
module.exports={createMedia,MAX_IMAGE_BYTES};
