import sharp from 'sharp';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Builds the two runtime texture tiers from the archival originals in assets/textures:
// base/ (all devices, loaded during boot) and hd/ (desktop only, swapped in near a body).
export const TIERS={
  base:{width:1024,wide:{'milky-way.jpg':2048},quality:78,skip:[]},
  hd:{width:2048,wide:{},quality:86,skip:['milky-way.jpg']}
};
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.join(root,'assets/textures');

async function encode(file,tier){
  const input=path.join(source,file),meta=await sharp(input).metadata(),width=Math.min(meta.width,tier.wide[file]||tier.width);
  let pipeline=sharp(input).resize({width,withoutEnlargement:true});
  pipeline=file.endsWith('.png')?pipeline.png({compressionLevel:9,palette:false}):pipeline.jpeg({quality:tier.quality,mozjpeg:true});
  const buffer=await pipeline.toBuffer();
  // An original that is already small enough is kept byte-for-byte when re-encoding would only grow it.
  if(width===meta.width){const original=await fs.readFile(input);if(original.length<=buffer.length)return original;}
  return buffer;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const files=(await fs.readdir(source)).filter(f=>/\.(jpg|png)$/i.test(f)).sort();
  for(const [name,tier] of Object.entries(TIERS)){
    const out=path.join(root,'assets',name);await fs.rm(out,{recursive:true,force:true});await fs.mkdir(out,{recursive:true});let bytes=0;
    for(const file of files.filter(f=>!tier.skip.includes(f))){const buffer=await encode(file,tier);await fs.writeFile(path.join(out,file),buffer);bytes+=buffer.length;}
    console.log(`${name}/ textures prepared: ${(bytes/1024/1024).toFixed(2)} MB.`);
  }
}
