import * as THREE from 'three';
import {fetchBytes,yieldTask,activity} from './loader.js';

// Stars are drawn larger and brighter the lower their magnitude; points under a pixel fade instead of shrinking.
export const starSize=mag=>Math.min(3.8,2.6*10**(-.08*mag));
export const starBrightness=mag=>Math.max(.22,Math.min(1.25,1.25-.09*(mag+1.5)));
export function starGeometry(positions,colors,sizes){
  const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));geometry.setAttribute('starColor',new THREE.BufferAttribute(colors,3));geometry.setAttribute('size',new THREE.BufferAttribute(sizes,1));return geometry;
}
export function starMaterial(scale,opacity=1){
  return new THREE.ShaderMaterial({
    uniforms:{scale,opacity:{value:opacity}},
    vertexShader:`#include <common>
attribute vec3 starColor;attribute float size;uniform float scale;varying vec3 vColor;varying float vAlpha;
#include <logdepthbuf_pars_vertex>
void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);float s=size*scale;gl_PointSize=max(s,1.);vAlpha=min(1.,s);vColor=starColor;
#include <logdepthbuf_vertex>
}`,
    fragmentShader:`uniform float opacity;varying vec3 vColor;varying float vAlpha;
#include <logdepthbuf_pars_fragment>
void main(){float d=length(gl_PointCoord-.5);if(d>.5)discard;gl_FragColor=vec4(vColor,smoothstep(.5,.2,d)*vAlpha*opacity);
#include <logdepthbuf_fragment>
}`,
    transparent:true,depthWrite:false
  });
}

// Faint stars stream in by sky cell for the part of the sky in view; each tile fades in as it arrives.
export class StarTiles{
  constructor(scene,index){
    this.scene=scene;this.index=index;this.root=new THREE.Group();scene.skyRoot.add(this.root);this.tiles=new Map();this.inflight=0;this.last=0;this.resident=0;this.baseCount=scene.catalogStars;this.queue=[];
    this.centres=Array.from({length:96},(_,cell)=>{const face=Math.floor(cell/16),u=((cell%4+.5)/4)*2-1,v=((Math.floor(cell%16/4)+.5)/4)*2-1;return new THREE.Vector3(...(face===0?[1,v,u]:face===1?[-1,v,u]:face===2?[u,1,v]:face===3?[u,-1,v]:face===4?[u,v,1]:[u,v,-1])).normalize();});
  }
  async load(key,layer,cell){
    this.inflight++;this.tiles.set(key,{pending:true,last:performance.now(),layer,cell});const job=activity.start();
    try{
      const bytes=await fetchBytes(`./assets/stars/${key}.bin`,{onProgress:(received,length)=>{if(length)job.progress(received/length);}}),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),count=bytes.byteLength/8;
      const positions=new Float32Array(count*3),colors=new Float32Array(count*3),sizes=new Float32Array(count),color=new THREE.Color(),{mag0,magSpan,bprp0,bprpSpan}=this.index;
      for(let i=0;i<count;i++){
        if(i&&i%40000===0)await yieldTask();
        positions[i*3]=view.getInt16(i*8,true)/32767*1850;positions[i*3+1]=view.getInt16(i*8+2,true)/32767*1850;positions[i*3+2]=view.getInt16(i*8+4,true)/32767*1850;
        const mag=mag0+view.getUint8(i*8+6)/255*magSpan,bp=bprp0+view.getUint8(i*8+7)/255*bprpSpan;color.set(bp>1.5?0xf1c69b:bp<.25?0xc3d6f8:0xe6e0cc).multiplyScalar(starBrightness(mag));colors.set([color.r,color.g,color.b],i*3);sizes[i]=starSize(mag);
      }
      if(this.disposed)return;
      const points=new THREE.Points(starGeometry(positions,colors,sizes),starMaterial(this.scene.pointScale,0));points.frustumCulled=false;this.root.add(points);
      this.tiles.set(key,{points,layer,cell,count,last:performance.now(),born:performance.now()});this.resident+=count;
    }catch{this.tiles.delete(key);}finally{this.inflight--;job.end();this.pump();}
  }
  pump(){if(this.scene.mode!=='deep')return;for(const [key,layer,cell] of this.queue){if(this.inflight>=4)break;if(!this.tiles.has(key))this.load(key,layer,cell);}}
  update(){
    this.root.visible=this.scene.mode==='deep';if(!this.root.visible)return;const now=performance.now();
    for(const tile of this.tiles.values())if(tile.born){const opacity=Math.min(1,(now-tile.born)/700);tile.points.material.uniforms.opacity.value=opacity;if(opacity>=1)tile.born=0;}
    if(now-this.last<450)return;this.last=now;
    const camera=this.scene.camera,direction=camera.getWorldDirection(new THREE.Vector3()),fov=camera.fov,maxLayer=fov>55?1:fov>25?2:3;
    // A cell is wanted when any part of it can be on screen: half the view diagonal plus the cell's own radius.
    const diagonal=Math.atan(Math.tan(fov*Math.PI/360)*Math.hypot(1,camera.aspect)),limit=Math.cos(Math.min(Math.PI,diagonal+.36));
    const inView=this.centres.map((c,cell)=>({cell,score:c.dot(direction)})).filter(v=>v.score>limit).sort((a,b)=>b.score-a.score);
    this.queue=[['l0',0,-1]];for(let l=1;l<=maxLayer;l++)for(const {cell} of inView)this.queue.push([`l${l}-${cell}`,l,cell]);
    this.pump();
    for(const tile of this.tiles.values()){if(!tile.points)continue;tile.points.visible=tile.layer===0||tile.layer<=maxLayer&&this.centres[tile.cell].dot(direction)>limit;if(tile.points.visible)tile.last=now;}
    const cap=this.scene.mobile?450000:1500000;if(this.resident>cap){for(const [key,tile] of [...this.tiles.entries()].filter(([,t])=>t.points&&t.layer>0&&!t.points.visible).sort((a,b)=>a[1].last-b[1].last)){this.root.remove(tile.points);tile.points.geometry.dispose();tile.points.material.dispose();this.resident-=tile.count;this.tiles.delete(key);if(this.resident<=cap)break;}}
    this.scene.catalogStars=this.baseCount+this.resident;
  }
}
