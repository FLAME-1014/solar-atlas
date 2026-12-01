import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { PLANETS, MOON, MOONS, MISSIONS, orbitalPosition, EPOCH, OCEAN_CURRENTS } from '../src/data.js';
import { ASTEROID_COUNT, ASTEROID_RECORD, MOBILE_ASTEROIDS } from '../src/boot-plan.js';
import { TIERS } from './optimize-textures.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=file=>fs.readFile(path.join(root,file),'utf8');
const list=async directory=>(await fs.readdir(path.join(root,directory))).filter(file=>/\.m?js$/.test(file)).map(file=>path.posix.join(directory,file));

// Every script in the repository parses.
const scripts=[...(await list('.')),...(await list('src')),...(await list('scripts'))];
for(const file of scripts){
  const result=spawnSync(process.execPath,['--check',path.join(root,file)],{encoding:'utf8'});assert.equal(result.status,0,`${file}: ${result.stderr}`);
}
const all=[...PLANETS,...MOONS,...MISSIONS];assert.equal(new Set(all.map(p=>p.id)).size,all.length,'IDs must be unique');
for(const p of PLANETS.filter(p=>p.a)){
  for(const factor of [0,.125,.5,.9,1]){
    const xyz=orbitalPosition(p,EPOCH+p.period*86400000*factor);assert(xyz.every(Number.isFinite));const r=Math.hypot(...xyz);assert(r>=p.a*(1-p.e)-1e-8&&r<=p.a*(1+p.e)+1e-8,`${p.id}: distance bounds`);
  }
  const start=orbitalPosition(p,EPOCH),end=orbitalPosition(p,EPOCH+p.period*86400000);assert(Math.hypot(...start.map((v,i)=>v-end[i]))<1e-7,`${p.id}: closed orbit`);
}
for(const mission of MISSIONS){assert(PLANETS.some(p=>p.id===mission.body)||mission.body==='moon');assert(mission.year>=1957);assert(mission.milestones.length);}
for(const current of OCEAN_CURRENTS)for(const [lon,lat] of current.points){assert(Math.abs(lon)<=180&&Math.abs(lat)<=90);}
for(const name of [...PLANETS.map(p=>p.id),'moon','earth-night','earth-clouds','milky-way'])assert((await fs.stat(path.join(root,`assets/textures/${name}.jpg`))).size>100);

// Both texture tiers hold every archival original within their width (npm run assets:textures rebuilds them).
const originals=(await fs.readdir(path.join(root,'assets/textures'))).filter(file=>/\.(jpg|png)$/.test(file));
for(const [tier,rule] of Object.entries(TIERS))for(const file of originals.filter(file=>!rule.skip.includes(file))){
  const target=path.join(root,'assets',tier,file);const meta=await sharp(target).metadata().catch(()=>null);
  assert(meta,`assets/${tier}/${file} is missing: run npm run assets:textures`);assert(meta.width<=(rule.wide[file]||rule.width),`assets/${tier}/${file} is ${meta.width} px wide; the ${tier} tier allows ${rule.wide[file]||rule.width} px`);
}

// The boot table names every file of the default view; its download stays within budget (scripts and catalogues travel compressed).
const plan=JSON.parse(await read('assets/boot-plan.json'));const budget={desktop:4.5,mobile:3.1,lite:1};
for(const [profile,rows] of Object.entries(plan.profiles)){
  let bytes=0;for(const [id,,weight,size,label,file] of rows){assert(weight>0&&label,`${profile}/${id}: weight and label`);if(!file)continue;const data=await fs.readFile(path.join(root,'assets',file));assert.equal(size,data.length,`${profile}/${id}: size table is stale, run npm run build`);bytes+=/\.(js|json)$/.test(file)?zlib.gzipSync(data).length:data.length;}
  assert(bytes<=budget[profile]*1048576,`${profile} boot download is ${(bytes/1048576).toFixed(2)} MB; the budget is ${budget[profile]} MB`);
}
const catalog=JSON.parse(await read('assets/catalog/constellations.json'));assert.equal(catalog.figures.length,88);assert(catalog.stars.length>1000);
for(const figure of catalog.figures)for(const art of figure.art||[])assert((await fs.stat(path.join(root,'assets/constellations',art.file))).size>100);
const starIndex=JSON.parse(await read('assets/catalog/stars-index.json'));for(let layer=0;layer<starIndex.layers.length;layer++){const record=starIndex.layers[layer];for(let cell=0;cell<record.counts.length;cell++){if(record.counts[cell])assert.equal((await fs.stat(path.join(root,'assets/stars',layer===0?'l0.bin':`l${layer}-${cell}.bin`))).size,record.counts[cell]*8);}}
// Phones read the first orbits of the same catalogue, byte for byte.
const asteroids=await fs.readFile(path.join(root,'assets/catalog/asteroids.bin')),mobileAsteroids=await fs.readFile(path.join(root,'assets/catalog/asteroids-mobile.bin'));
assert.equal(asteroids.length/ASTEROID_RECORD,ASTEROID_COUNT);assert.equal(mobileAsteroids.length,MOBILE_ASTEROIDS*ASTEROID_RECORD);assert(mobileAsteroids.equals(asteroids.subarray(0,mobileAsteroids.length)),'asteroids-mobile.bin must be the start of asteroids.bin: run npm run build');
const weather=JSON.parse(await read('assets/catalog/weather-grid.json'));assert.equal((await fs.stat(path.join(root,'assets/catalog/weather-grid.bin'))).size,weather.width*weather.height*12);
const html=await read('index.html');const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(new Set(ids).size,ids.length,'HTML IDs must be unique');
// Every element a script looks up by id exists in the page or in markup the scripts write.
const sourceFiles=['bootstrap.js',...(await list('src'))],sources=await Promise.all(sourceFiles.map(read));
const known=new Set([...ids,...sources.flatMap(source=>[...source.matchAll(/\bid=\\?["']([A-Za-z][\w-]*)\\?["']/g)].map(m=>m[1]))]);
const used=new Set();
for(const source of sources)for(const [,call,,selector] of source.matchAll(/(\$\$?|querySelector(?:All)?|closest|getElementById)\(\s*(['"`])([^'"`]*?)\2/g)){
  if(selector.includes('${'))continue;if(call==='getElementById')used.add(selector);else for(const [,id] of selector.matchAll(/#([A-Za-z][\w-]*)/g))used.add(id);
}
const missingIds=[...used].filter(id=>!known.has(id));assert.deepEqual(missingIds,[],`Scripts look up elements that do not exist: ${missingIds.join(', ')}`);
// Text sizes: nothing below 9 px in the stylesheet or in styles written inline (verify.mjs and verify-mobile.mjs hold visible Chinese text to 11 px);
// text drawn on the compatibility canvas is Chinese, so at least 11 px.
const styles=await read('styles.css'),fontSize=/\bfont(?:-size)?:[^;}"'`]*?(\d+(?:\.\d+)?)px/g;
const tiny=[...styles.matchAll(/([^{}]*)\{([^{}]*)\}/g)].flatMap(([,selector,body])=>[...body.matchAll(fontSize)].filter(m=>Number(m[1])<9).map(m=>`styles.css ${selector.trim()} ${m[1]}px`));
for(const [file,source] of [['index.html',html],...sourceFiles.map((file,i)=>[file,sources[i]])])for(const m of source.matchAll(fontSize))if(Number(m[1])<9)tiny.push(`${file} ${m[0]}`);
assert.deepEqual(tiny,[],'Raise these font sizes to at least 9 px (Chinese text at least 11 px)');
const canvasFonts=sources.flatMap(source=>[...source.matchAll(/\.font=['"`](\d+)px/g)].map(m=>Number(m[1])));assert(canvasFonts.every(size=>size>=11),'Canvas text must be at least 11 px');
assert((JSON.parse(await read('manifest.webmanifest')).icons||[]).length>0,'PWA install icon must exist');assert((await fs.stat(path.join(root,'assets/app-icon.png'))).size>1000);
console.log(`PASS · ${scripts.length} scripts parse, ${PLANETS.length+MOONS.length} worlds, ${MISSIONS.length} missions, orbital invariants, texture tiers, boot size table and budgets, star tiles, real asteroid and weather grids, 88 constellations, element ids and text sizes`);
