import * as THREE from 'three';

// Loading helpers shared by the scenes: byte progress, yields that keep running in background tabs,
// image decoding off the main thread and at most one GPU texture upload per frame.

const waiting=[];let channel=null;
// A message-channel task is not throttled like timers in hidden tabs and lets input and painting run in between.
export function yieldTask(){
  if(typeof MessageChannel!=='function')return new Promise(resolve=>setTimeout(resolve,0));
  if(!channel){channel=new MessageChannel();channel.port1.onmessage=()=>waiting.shift()?.();}
  return new Promise(resolve=>{waiting.push(resolve);channel.port2.postMessage(0);});
}
// Hidden tabs never paint, so waiting for a frame there would stall loading.
export function nextFrame(){
  if(document.hidden)return yieldTask();
  return new Promise(resolve=>{let done=false;const finish=()=>{if(!done){done=true;resolve();}};requestAnimationFrame(finish);setTimeout(finish,100);});
}

// Streams a file and reports the bytes received so far; aborts when nothing arrives for `stall` ms.
export async function fetchBytes(url,{onProgress,stall=15000}={}){
  const controller=new AbortController();let timer=0;const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),stall);};arm();
  try{
    const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const encoded=response.headers.get('content-encoding'),length=encoded&&encoded!=='identity'?0:Number(response.headers.get('content-length'))||0;
    if(!response.body?.getReader){const bytes=new Uint8Array(await response.arrayBuffer());onProgress?.(bytes.length,length);return bytes;}
    const reader=response.body.getReader(),chunks=[];let received=0;
    for(;;){const {done,value}=await reader.read();if(done)break;chunks.push(value);received+=value.length;arm();onProgress?.(received,length);}
    if(chunks.length===1)return chunks[0];
    const bytes=new Uint8Array(received);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
  }finally{clearTimeout(timer);}
}
export async function fetchJSON(url,options){return JSON.parse(new TextDecoder().decode(await fetchBytes(url,options)));}

// createImageBitmap decodes off the main thread; Safari before 17 and Firefox before 98 mishandle its options.
const legacyImages=(()=>{
  if(typeof createImageBitmap!=='function')return true;const agent=navigator.userAgent;
  const safari=/^((?!chrome|android).)*safari/i.test(agent)&&Number(agent.match(/Version\/(\d+)/)?.[1]||0)<17;
  const firefox=/firefox/i.test(agent)&&Number(agent.match(/Firefox\/(\d+)/)?.[1]||0)<98;
  return safari||firefox;
})();
export async function decodeTexture(bytes,{type='image/jpeg',data=false}={}){
  const blob=new Blob([bytes],{type});let texture;
  if(!legacyImages){
    try{const bitmap=await createImageBitmap(blob,{imageOrientation:'flipY',premultiplyAlpha:'none',colorSpaceConversion:data?'none':'default'});texture=new THREE.Texture(bitmap);texture.flipY=false;}catch{}
  }
  if(!texture){const url=URL.createObjectURL(blob);try{const image=new Image();image.decoding='async';image.src=url;await image.decode();texture=new THREE.Texture(image);}finally{URL.revokeObjectURL(url);}}
  texture.colorSpace=data?THREE.NoColorSpace:THREE.SRGBColorSpace;texture.needsUpdate=true;return texture;
}

// One texture reaches the GPU per frame so a burst of arrivals never freezes the picture.
export class UploadQueue{
  constructor(renderer){this.renderer=renderer;this.items=[];this.running=false;}
  upload(texture){return new Promise(resolve=>{this.items.push({texture,resolve});this.run();});}
  async run(){
    if(this.running)return;this.running=true;
    while(this.items.length){
      const {texture,resolve}=this.items.shift();
      try{this.renderer.initTexture(texture);if(typeof ImageBitmap!=='undefined'&&texture.image instanceof ImageBitmap)texture.image.close();}catch{}
      resolve(texture);await nextFrame();
    }
    this.running=false;
  }
}

// The thin bar at the top of the page: on-demand downloads after entry, and boot work left after an early entry.
class Activity{
  constructor(){this.jobs=new Set();this.boot=null;this.element=null;this.hideTimer=0;this.frame=0;}
  attach(element){this.element=element;this.render();}
  start(){const job={fraction:0};this.jobs.add(job);this.schedule();return {progress:value=>{job.fraction=Math.max(job.fraction,Math.min(1,value));this.schedule();},end:()=>{this.jobs.delete(job);this.schedule();}};}
  track(promise){const job=this.start();return Promise.resolve(promise).finally(job.end);}
  setBoot(percent){this.boot=percent>=100?null:percent/100;this.schedule();}
  schedule(){if(!this.frame)this.frame=requestAnimationFrame(()=>{this.frame=0;this.render();});}
  render(){
    const element=this.element;if(!element)return;const fractions=[...this.jobs].map(job=>job.fraction);if(this.boot!==null)fractions.push(this.boot);
    if(!fractions.length){if(!element.hidden&&!this.hideTimer){element.firstElementChild.style.width='100%';element.classList.add('done');this.hideTimer=setTimeout(()=>{element.hidden=true;element.classList.remove('done');element.firstElementChild.style.width='0';this.hideTimer=0;},450);}return;}
    clearTimeout(this.hideTimer);this.hideTimer=0;element.classList.remove('done');element.hidden=false;
    const value=Math.max(.08,fractions.reduce((sum,f)=>sum+f,0)/fractions.length);element.firstElementChild.style.width=`${(value*100).toFixed(1)}%`;element.setAttribute('aria-valuenow',Math.round(value*100));
  }
}
export const activity=new Activity();
