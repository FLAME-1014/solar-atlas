import {PLANETS,MOONS} from './data.js';

// Everything the default view needs before the boot screen may read 100 %.
// build-app.mjs turns these lists into assets/boot-plan.json with real file sizes;
// bootstrap.js weighs progress with it and the scenes report each task by id.
export const BOOT_TEXTURES=['saturn-ring','saturn','sun',...PLANETS.map(p=>p.id).filter(id=>id!=='saturn'&&id!=='sun'),'moon','earth-night','earth-clouds',...MOONS.filter(p=>p.texture&&p.id!=='moon').map(p=>p.id)];
export const COMPAT_TEXTURES=['earth','sun','moon','saturn-uv','saturn-ring'];
export const ASTEROID_COUNT=160129;
export const MOBILE_ASTEROIDS=55000;
export const ASTEROID_RECORD=13;
export const BOOT_GROUPS=[['program','程序与轨道'],['textures','天体贴图'],['catalogs','星表与画面']];
// CPU-only steps carry no bytes; they are weighted as a share of the profile's download size.
export const CPU_SHARE={build:.06,warmup:.04};
export const textureFile=name=>`${name}.${name==='saturn-ring'?'png':'jpg'}`;

// [task id, group, file under assets/ (null for CPU steps), label shown while it loads]
export function bootTasks(profile){
  const bundle=['bundle','program','app.bundle.js','程序文件'];
  const texture=name=>[`tex:${name}`,'textures',`base/${textureFile(name)}`,'天体贴图'];
  if(profile==='lite')return [bundle,['build','program',null,'兼容场景'],...COMPAT_TEXTURES.map(texture),['constellations','catalogs','catalog/constellations.json','星座与亮星']];
  return [bundle,['build','program',null,'轨道与天体'],...BOOT_TEXTURES.map(texture),
    ['milky-way','catalogs','base/milky-way.jpg','银河背景'],
    ['constellations','catalogs','catalog/constellations.json','星座与亮星'],
    ['dso','catalogs','catalog/dso.json','深空目录'],
    ['asteroids','catalogs',`catalog/${profile==='mobile'?'asteroids-mobile':'asteroids'}.bin`,'小行星轨道'],
    ['warmup','catalogs',null,'准备画面']];
}
