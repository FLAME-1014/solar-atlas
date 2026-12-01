import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import {PLANETS,MOONS,SMALL_BODIES,MISSIONS} from '../src/data.js';
import {bootTasks,BOOT_GROUPS,CPU_SHARE,MOBILE_ASTEROIDS,ASTEROID_RECORD} from '../src/boot-plan.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
await build({entryPoints:[path.join(root,'src/app.js')],outfile:path.join(root,'assets/app.bundle.js'),bundle:true,format:'iife',target:'es2018',supported:{'optional-chain':false,'nullish-coalescing':false,'class-field':false,'class-static-field':false,'class-static-blocks':false},minify:true,legalComments:'eof',alias:{three:path.join(root,'assets/vendor/three.module.js'),'three/addons/controls/OrbitControls.js':path.join(root,'assets/vendor/OrbitControls.js')},logLevel:'warning'});
console.log('Built browser bundle without import-map dependency.');
await fs.mkdir(path.join(root,'assets'),{recursive:true});await createRequire(path.join(root,'package.json'))('sharp')(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="116" fill="#050708"/><circle cx="256" cy="256" r="97" fill="#edbd82"/><ellipse cx="256" cy="256" rx="220" ry="112" transform="rotate(-28 256 256)" fill="none" stroke="#9d805e" stroke-width="8"/><circle cx="450" cy="165" r="22" fill="#e6e1d6"/></svg>')).resize(512,512).png().toFile(path.join(root,'assets/app-icon.png'));
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>太阳系图谱 · 文字资料版</title><style>body{margin:0;background:#080d12;color:#ddd8cd;font:14px/1.9 system-ui,sans-serif}main{max-width:760px;margin:auto;padding:24px}h1{font-weight:300;color:#efc38c}h2{border-top:1px solid #aa92683b;padding-top:24px;font-weight:400}a{color:#edbd82}input{width:100%;padding:12px;background:#15202a;color:#eee;border:1px solid #7894a344;border-radius:8px;box-sizing:border-box}details{padding:12px;border-bottom:1px solid #7894a326;scroll-margin-top:24px}summary{min-height:36px;cursor:pointer}small{color:#9aafa9}p{color:#aebbb3}</style><main><a href="./?lite=1">进入兼容图谱 ↗</a>　<a href="./">重试三维版本 ↗</a><h1>太阳系图谱</h1><p>文字资料版无需三维模块、WebGL 或大贴图，可查阅 ${MISSIONS.length} 项任务和 ${PLANETS.length+MOONS.length+SMALL_BODIES.length} 个天体。</p><label for="filter">搜索天体、任务或年份</label><input id="filter" placeholder="例如：旅行者、木星、2024"><h2>太阳、行星与卫星</h2>${[...PLANETS,...MOONS,...SMALL_BODIES].map(p=>`<details id="${escape(p.id)}" data-search="${escape(p.name+' '+p.en)}"><summary>${escape(p.name)} <small>${escape(p.en)}</small></summary><p>${escape(p.description)}</p><img src="./assets/base/${escape(p.textureName||p.id)}.jpg" width="180" height="180" loading="lazy" alt="${escape(p.name)}"><p>半径 ${escape(p.radius)} km · ${escape(p.subtitle)}</p><a href="${escape(p.source)}">官方资料 ↗</a></details>`).join('')}<h2>航天任务</h2>${MISSIONS.map(m=>`<details data-search="${escape(m.name+' '+m.en+' '+m.year)}"><summary>${m.year} · ${escape(m.name)} <small>${escape(m.en)}</small></summary><p>${escape(m.description)}</p><p>发射：${m.launched} · 运营方：${escape(m.operator)}<br>状态资料日期：${m.snapshot} · ${escape(m.status)}</p><a href="${escape(m.source)}">官方任务资料 ↗</a></details>`).join('')}<script>document.getElementById('filter').oninput=function(){var q=this.value.toLowerCase();var items=document.querySelectorAll('[data-search]');for(var i=0;i<items.length;i++)items[i].hidden=items[i].getAttribute('data-search').toLowerCase().indexOf(q)<0;};var anchor=location.hash.slice(1);var item=anchor&&document.getElementById(anchor);if(item){item.open=true;requestAnimationFrame(function(){item.scrollIntoView({block:'start'});});}</script></main></html>`;
await fs.writeFile(path.join(root,'lite.html'),html);

// Phones download only the first orbits of the catalogue; the archive still reports the full count.
const asteroids=await fs.readFile(path.join(root,'assets/catalog/asteroids.bin'));
await fs.writeFile(path.join(root,'assets/catalog/asteroids-mobile.bin'),asteroids.subarray(0,MOBILE_ASTEROIDS*ASTEROID_RECORD));
// Boot progress is weighted by the real size of every file the default view needs; the service worker precaches the same files.
// Rows: [task id, group, weight, bytes, label, file under assets/ or null].
const profiles={};
for(const profile of ['desktop','mobile','lite']){
  const tasks=await Promise.all(bootTasks(profile).map(async([id,group,file,label])=>[id,group,file?(await fs.stat(path.join(root,'assets',file))).size:0,label,file]));
  const bytes=tasks.reduce((sum,task)=>sum+task[2],0);
  profiles[profile]=tasks.map(([id,group,size,label,file])=>[id,group,size||Math.round(bytes*CPU_SHARE[id]),size,label,file]);
}
await fs.writeFile(path.join(root,'assets/boot-plan.json'),JSON.stringify({groups:BOOT_GROUPS,profiles}));
