import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLANETS, MOON, MOONS, SMALL_BODIES, MISSIONS, CONSTELLATIONS, DEEP_OBJECTS, OCEAN_CURRENTS, AU, DEG, orbitalPosition } from './data.js';
import {SceneExtras} from './scene-extras.js';
import {starGeometry,starMaterial,starSize,starBrightness} from './star-tiles.js';
import {BOOT_TEXTURES,textureFile} from './boot-plan.js';
import {yieldTask,nextFrame,fetchBytes,decodeTexture,UploadQueue,activity} from './loader.js';

const V = (x=0,y=0,z=0) => new THREE.Vector3(x,y,z);
// Page furniture that scene labels must not cover; read every few hundred milliseconds, never per label.
const LABEL_BLOCKERS='.breadcrumbs,#mode-nav,.explorer-header .tools,#timeline,#view-caption,.zoom-controls,#planet-rail,#quote,#panel,#archive,#deep-status,#deep-directory';
const DEEP_LABEL_LIMIT={desktop:30,mobile:14};
// A body whose disc is wider than this on screen gets its high-resolution texture (desktop only).
const DETAIL_RADIUS=160;
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const astro = (ra,dec,r=1800) => V(Math.cos(dec*DEG)*Math.cos(ra*DEG)*r,Math.sin(dec*DEG)*r,Math.cos(dec*DEG)*Math.sin(ra*DEG)*r);
export const geoPoint = (lon,lat,r=8.04) => V(Math.cos(lat*DEG)*Math.cos(lon*DEG)*r,Math.sin(lat*DEG)*r,-Math.cos(lat*DEG)*Math.sin(lon*DEG)*r);

function seeded(seed=42) { return () => { seed=(seed*1664525+1013904223)>>>0; return seed/4294967296; }; }
function line(points,color=0x8d8069,opacity=.3) {
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color,transparent:true,opacity,depthWrite:false}));
}
function circle(radius,y=0,n=180) { return Array.from({length:n+1},(_,i)=>V(Math.cos(i/n*Math.PI*2)*radius,y,Math.sin(i/n*Math.PI*2)*radius)); }
function glowTexture() {
  const canvas=document.createElement('canvas');canvas.width=128;canvas.height=128;
  const c=canvas.getContext('2d');const gradient=c.createRadialGradient(64,64,0,64,64,64);
  gradient.addColorStop(0,'rgba(255,239,202,1)');gradient.addColorStop(.16,'rgba(255,210,125,.85)');gradient.addColorStop(.35,'rgba(255,173,65,.25)');gradient.addColorStop(1,'rgba(255,153,42,0)');
  c.fillStyle=gradient;c.fillRect(0,0,128,128);return new THREE.CanvasTexture(canvas);
}
function saturnRingPreview() {
  const canvas=document.createElement('canvas');canvas.width=256;canvas.height=1;const ctx=canvas.getContext('2d'),gradient=ctx.createLinearGradient(0,0,256,0);
  for(const [stop,color] of [[0,'#8b755000'],[.12,'#9d896658'],[.29,'#cdbb90aa'],[.33,'#c7b184db'],[.63,'#dbc69ade'],[.66,'#80694e4d'],[.73,'#b8a178bc'],[.96,'#9e8864ad'],[1,'#9e886444']])gradient.addColorStop(stop,color);
  ctx.fillStyle=gradient;ctx.fillRect(0,0,256,1);const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return texture;
}
function atmosphere(radius,color=0x65badd) {
  return new THREE.Mesh(new THREE.SphereGeometry(radius,40,24),new THREE.ShaderMaterial({
    uniforms:{color:{value:new THREE.Color(color)}},vertexShader:'varying vec3 n; varying vec3 v; void main(){ vec4 p=modelViewMatrix*vec4(position,1.); n=normalize(normalMatrix*normal);v=normalize(-p.xyz);gl_Position=projectionMatrix*p;}',
    fragmentShader:'uniform vec3 color; varying vec3 n; varying vec3 v; void main(){float a=pow(1.-max(0.,dot(n,v)),3.);gl_FragColor=vec4(color,a*.38);}',transparent:true,side:THREE.FrontSide,depthWrite:false,blending:THREE.AdditiveBlending
  }));
}
// Every mission marker is one point of a single draw: a small diamond of fixed screen size.
// state 0 hidden · 1 faint (nothing selected) · 2 bright (its body selected) · 3 hovered
function markerMaterial(scale) {
  return new THREE.ShaderMaterial({
    uniforms:{scale},
    vertexShader:`#include <common>
attribute float state;uniform float scale;varying float vState;
#include <logdepthbuf_pars_vertex>
void main(){vState=state;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_PointSize=(state<.5?0.:state<1.5?6.:state<2.5?10.:14.)*scale;if(state<.5)gl_Position=vec4(2.,2.,2.,1.);
#include <logdepthbuf_vertex>
}`,
    fragmentShader:`varying float vState;
#include <logdepthbuf_pars_fragment>
void main(){vec2 p=abs(gl_PointCoord-.5);float d=p.x+p.y;if(d>.5)discard;float edge=smoothstep(.5,.4,d);float core=1.-smoothstep(.2,.28,d);float alpha=vState<1.5?.55:1.;vec3 color=mix(vec3(.83,.66,.43),vec3(1.,.93,.78),vState>2.5?1.:core*.7);gl_FragColor=vec4(color,alpha*edge);
#include <logdepthbuf_fragment>
}`,
    transparent:true,depthWrite:false
  });
}
function overlaps(a,b){return a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;}

export class AtlasScene {
  constructor(container,labels,callbacks={}) {
    this.container=container;this.labelsElement=labels;this.callbacks=callbacks;
    this.mobile=window.solarBoot?window.solarBoot.mobile:matchMedia('(max-width: 760px)').matches||Boolean(navigator.deviceMemory&&navigator.deviceMemory<=4);this.reducedMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;this.disposed=false;
    this.mode='atlas';this.landing=true;this.date=Date.now();this.selected=null;
    this.settings={orbits:true,labels:true,asteroids:true,missions:true,stars:true,clouds:true,grid:false,auto:false};
    this.layers=new Set(['asteroids']);this.records=new Map();this.labelItems=[];this.keys=new Set();this.textures={};this.constellations=[];this.catalogStars=0;
    this.clock=new THREE.Clock();this.elapsed=0;this.frameCount=0;this.lastHUD=0;this.lastFPS=0;this.fps=60;this.renderedFrames=0;this.booting=true;this.detail=new Map();this.missing=new Set();this.viewShift={current:0,target:0};
    this.scene=new THREE.Scene();
    this.renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance',logarithmicDepthBuffer:true});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,this.mobile?1.15:1.5));this.renderer.setClearColor(0x040608);this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.18;this.uploads=new UploadQueue(this.renderer);this.pointScale={value:this.renderer.getPixelRatio()};
    this.renderer.domElement.setAttribute('aria-label','可交互的三维太阳系与星空');this.renderer.domElement.setAttribute('role','img');
    container.append(this.renderer.domElement);
    this.camera=new THREE.PerspectiveCamera(48,1,.00001,30000);this.camera.position.set(78,135,235);
    this.controls=new OrbitControls(this.camera,this.renderer.domElement);this.controls.enableDamping=true;this.controls.dampingFactor=.065;this.controls.minDistance=.002;this.controls.maxDistance=650;this.controls.target.set(70,0,0);this.controls.enablePan=true;
    this.scene.add(new THREE.AmbientLight(0x9ba9bf,1.35));this.light=new THREE.DirectionalLight(0xffecd5,3.1);this.light.position.set(-15,28,45);this.scene.add(this.light);
    this.solarRoot=new THREE.Group();this.scene.add(this.solarRoot);this.orbitRoot=new THREE.Group();this.solarRoot.add(this.orbitRoot);
    this.scienceRoot=new THREE.Group();this.solarRoot.add(this.scienceRoot);this.skyRoot=new THREE.Group();this.scene.add(this.skyRoot);
    this.globeRoot=new THREE.Group();this.globeRoot.visible=false;this.scene.add(this.globeRoot);
    this.flight={velocity:V(),target:'earth',speed:1142,autopilot:false,travelled:0,yaw:0,pitch:0};
    this.pointer={down:false,moved:false,startX:0,startY:0,lastX:0,lastY:0};this.activePointers=new Map();
    this.raycaster=new THREE.Raycaster();this.raycaster.params.Points.threshold=.5;this.tip=document.getElementById('scene-tip');
    this.addEvents();this.resize();this.resizeObserver=new ResizeObserver(()=>this.resize());this.resizeObserver.observe(container);
  }

  async init() {
    const boot=window.solarBoot;let built;this.built=new Promise(resolve=>built=resolve);
    // Downloads start before the scene is assembled so the network and the processor work at the same time.
    const textures=this.loadTextures(),sky=this.loadSky(),asteroidBytes=this.download('asteroids',`./assets/catalog/${this.mobile?'asteroids-mobile':'asteroids'}.bin`);asteroidBytes.catch(()=>{});
    // Building starts in a task of its own, apart from running the program file; a stage that yields steps
    // (the bodies) gives the page a turn about every 12 ms.
    const stages=[()=>this.buildPlanets(),()=>{const asteroids=this.buildAsteroids();this.buildMissionMarkers();return asteroids;},()=>this.buildSkyFallback(),()=>this.buildGlobe(),()=>{this.extras=new SceneExtras(this);this.updatePositions();this.setLanding(true);}];
    await yieldTask();
    for(let i=0;i<stages.length;i++){
      const steps=stages[i]();
      if(steps?.next){let start=performance.now();for(const step of steps)if(performance.now()-start>12){await yieldTask();start=performance.now();}}
      boot?.report('build',(i+1)/stages.length);await yieldTask();
    }
    boot?.done('build');built();
    this.renderer.domElement.dataset.ready='true';this.renderer.setAnimationLoop(()=>this.animate());
    if(boot&&!boot.entered())boot.coreReady(()=>this.reveal());else this.reveal();
    const asteroids=asteroidBytes.then(bytes=>this.extras.loadAsteroids(bytes,fraction=>boot?.report('asteroids',.9+.1*fraction))).then(()=>boot?.done('asteroids'),()=>{if(!this.disposed){this.missing.add('asteroids');boot?.done('asteroids',false);}});
    // Switching the asteroid layer during boot waits for this download instead of starting a second one.
    this.extras.pending.set('asteroids',asteroids);asteroids.then(()=>this.extras.pending.delete('asteroids'));
    Promise.allSettled([textures,sky,asteroids]).then(()=>this.warmUp());
    return this;
  }
  reveal(){if(!this.booting||this.disposed)return;this.booting=false;this.lastRender=0;this.lastTick=0;this.budget=0;this.callbacks.onReady?.();this.reportMissing();}
  // Every material is compiled and two frames are drawn behind the boot screen, so the first frames after entry do not stall.
  // Compiling runs in slices of about 12 ms, and each slice waits for the graphics driver once, so the page keeps responding.
  async warmUp(){
    const parts=[...this.solarRoot.children,this.skyRoot,this.globeRoot],compile=part=>{try{return this.renderer.compileAsync(part,this.camera,this.scene).catch(()=>{});}catch{return null;}};
    for(let i=0;i<parts.length;){if(this.disposed)return;const start=performance.now(),slice=[];while(i<parts.length&&performance.now()-start<12)slice.push(compile(parts[i++]));await Promise.all(slice);}
    for(let i=0;i<2&&!this.disposed;i++){if(this.booting)this.renderFrame();await nextFrame();}
    window.solarBoot?.done('warmup');this.reportMissing();
  }
  // One notice after entry covers every boot file that failed; the scene keeps its plain colours and built-in stars meanwhile.
  reportMissing(){if(this.booting||this.reported||!this.missing.size)return;this.reported=true;this.callbacks.onWarning?.(this.missing.has('textures')?'部分贴图暂未载入，已用简化画面代替，可稍后刷新重试。':'部分星表暂未载入，基础星图仍可浏览，可稍后刷新重试。');}
  // Boot downloads report their bytes against the size table written at build time.
  download(id,url){const boot=window.solarBoot,size=boot?.bytes(id)||0;return fetchBytes(url,{onProgress:received=>{if(size)boot.report(id,.9*Math.min(1,received/size));}});}
  textureUrl(name,tier){return `./assets/${tier}/${textureFile(name)}`;}
  async loadTextureFile(url,{onProgress,data=false}={}){
    const bytes=await fetchBytes(url,{onProgress});const texture=await decodeTexture(bytes,{type:url.endsWith('.png')?'image/png':'image/jpeg',data});
    if(this.disposed){texture.dispose();throw new Error('Scene disposed');}
    texture.anisotropy=Math.min(this.renderer.capabilities.getMaxAnisotropy(),this.mobile?2:8);await this.uploads.upload(texture);return texture;
  }
  // On-demand textures (observation bands, relief maps) come in the device's tier and show in the top activity bar.
  loadTexture(name,{data=false}={}){
    const job=activity.start();
    return this.loadTextureFile(this.textureUrl(name,this.mobile?'base':'hd'),{data,onProgress:(received,length)=>{if(length)job.progress(received/length);}}).finally(job.end);
  }
  async loadTextures(){
    const boot=window.solarBoot,queue=[...BOOT_TEXTURES];
    const worker=async()=>{
      while(queue.length&&!this.disposed){
        const name=queue.shift(),id=`tex:${name}`,size=boot?.bytes(id)||0;
        try{const texture=await this.loadTextureFile(this.textureUrl(name,'base'),{onProgress:received=>{if(size)boot.report(id,.9*Math.min(1,received/size));}});await this.built;this.applyTexture(name,texture);boot?.done(id);}
        catch{if(this.disposed)return;this.missing.add('textures');boot?.done(id,false);}
      }
    };
    await Promise.all(Array.from({length:this.mobile?3:4},worker));
  }
  applyTexture(name,texture){
    const previous=this.textures[name];this.textures[name]=texture;
    // A sharper copy replaces every reference to the old one, then the old one leaves the GPU.
    if(previous){
      this.scene.traverse(object=>{const material=object.material;if(!material||Array.isArray(material))return;for(const key of ['map','emissiveMap','alphaMap']){if(material[key]===previous){material[key]=texture;material.needsUpdate=true;}}});
      previous.dispose();return;
    }
    const record=this.records.get(name);
    if(record&&this.observationBand?.body!==name){record.mesh.material.map=texture;record.mesh.material.color.set(name==='sun'?0xffe0a3:0xffffff);record.mesh.material.needsUpdate=true;}
    if(name==='earth'){this.globe.material.map=texture;this.globe.material.needsUpdate=true;}
    if(name==='earth-night'){const material=this.records.get('earth').mesh.material;material.emissiveMap=texture;material.emissive.set(0xffffff);material.emissiveIntensity=.18;material.needsUpdate=true;}
    if(name==='earth-clouds'){for(const mesh of [this.records.get('earth').clouds,this.globeClouds]){mesh.material.map=texture;mesh.material.alphaMap=texture;mesh.material.needsUpdate=true;}}
    if(name==='saturn-ring'){this.saturnRing.material.map.dispose();this.saturnRing.material.map=texture;this.saturnRing.material.needsUpdate=true;}
  }
  // Desktop swaps in the 2048 px copy when a body is selected, approached, toured or shown as the globe.
  useDetail(id){
    if(this.mobile||this.disposed)return;
    for(const name of id==='earth'?['earth','earth-night','earth-clouds']:id==='saturn'?['saturn','saturn-ring']:[id]){
      if(!this.textures[name]||this.detail.has(name))continue;this.detail.set(name,'loading');const job=activity.start();
      this.loadTextureFile(this.textureUrl(name,'hd'),{onProgress:(received,length)=>{if(length)job.progress(received/length);}}).then(texture=>{this.applyTexture(name,texture);this.detail.set(name,'hd');},()=>this.detail.set(name,'failed')).finally(job.end);
    }
  }
  checkDetail(){
    if(this.mobile)return;const height=this.container.clientHeight,tangent=Math.tan(this.camera.fov*DEG/2),local=V();
    for(const record of this.records.values()){
      if(!record.group.visible||this.detail.has(record.data.id)||!this.textures[record.data.id])continue;
      record.mesh.getWorldPosition(local).applyMatrix4(this.camera.matrixWorldInverse);if(local.z>=0)continue;
      if(record.mesh.scale.x/(-local.z*tangent)*height/2>DETAIL_RADIUS)this.useDetail(record.data.id);
    }
  }

  // One step per body (init runs the steps in slices).
  *buildPlanets() {
    const sphere=new THREE.SphereGeometry(1,this.mobile?32:56,this.mobile?20:36);
    for(const p of [...PLANETS,...MOONS,...SMALL_BODIES]) {
      const group=new THREE.Group();const isSun=p.id==='sun';
      const material=isSun?new THREE.MeshBasicMaterial({color:0xffe0a3}):new THREE.MeshStandardMaterial({color:p.color,roughness:1,metalness:0});
      const mesh=new THREE.Mesh(sphere,material);mesh.rotation.z=p.tilt*DEG;mesh.userData={type:'planet',id:p.id};group.add(mesh);
      const record={data:p,group,mesh,position:V(),orbit:null,visualSize:p.size*1.6};
      if(p.id==='sun') {const glow=new THREE.Sprite(new THREE.SpriteMaterial({map:glowTexture(),transparent:true,blending:THREE.AdditiveBlending,depthWrite:false}));glow.scale.set(5.8,5.8,1);mesh.add(glow);record.glow=glow;}
      if(p.kind==='彗星'){const tail=new THREE.Mesh(new THREE.ConeGeometry(.7,7,16),new THREE.MeshBasicMaterial({color:0x93c6dc,transparent:true,opacity:.18,depthWrite:false}));tail.rotation.z=-Math.PI/2;tail.position.x=3.5;mesh.add(tail);}
      if(p.id==='earth') {
        const clouds=new THREE.Mesh(new THREE.SphereGeometry(1.012,48,32),new THREE.MeshStandardMaterial({transparent:true,opacity:.5,depthWrite:false,roughness:1}));mesh.add(clouds);record.clouds=clouds;mesh.add(atmosphere(1.06));
      }
      if(p.id==='saturn') {
        const geometry=new THREE.RingGeometry(1.35,2.35,128);const pos=geometry.attributes.position;const uv=geometry.attributes.uv;
        for(let i=0;i<pos.count;i++){const r=Math.hypot(pos.getX(i),pos.getY(i));uv.setXY(i,(r-1.35),.5);}
        this.textures.ringPreview=saturnRingPreview();
        const ring=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({map:this.textures.ringPreview,side:THREE.DoubleSide,transparent:true,opacity:.9,color:0xd9c69e,depthWrite:false}));ring.rotation.x=-Math.PI/2;mesh.add(ring);this.saturnRing=ring;
      }
      if(p.a&&!p.parent) {
        const points=Array.from({length:301},(_,i)=>{const q=orbitalPosition(p,Date.UTC(2000,0,1,12)+i/300*p.period*86400000);return V(...q).multiplyScalar(p.distance/p.a);});
        record.orbit=line(points,p.id==='pluto'?0x7895b5:0xa08a65,p.id==='earth'?.5:.23);this.orbitRoot.add(record.orbit);
      }
      this.records.set(p.id,record);this.solarRoot.add(group);
      const select=()=>this.callbacks.onSelect?.({type:'planet',id:p.id}),small=SMALL_BODIES.includes(p),kind=small?'small':p.parent?'moon':'planet';
      // Comets and asteroids show short names; the full designation appears on hover.
      const label=small?this.makeLabel(p.short,p.shortName,select,kind,[p.en,p.name]):this.makeLabel(p.en,p.name,select,kind);record.label=label;this.labelItems.push({element:label,record,kind,rank:small?3:p.parent?2:1});
      yield;
    }
    this.moonOrbit=line(circle(3.5),0x96a5b3,.3);this.solarRoot.add(this.moonOrbit);
    const grid=new THREE.PolarGridHelper(250,24,12,240,0x554b3b,0x282b30);grid.material.transparent=true;grid.material.opacity=.28;grid.visible=false;this.grid=grid;this.solarRoot.add(grid);
  }

  makeLabel(primary,secondary,onClick,kind='planet',full=null) {
    const label=document.createElement('button');label.type='button';label.className=`scene-label ${kind}-label`;
    const line=(tag,text,long)=>{const element=document.createElement(tag);if(long&&long!==text){const brief=document.createElement('b'),whole=document.createElement('b');brief.textContent=text;whole.className='full';whole.textContent=long;element.append(brief,whole);}else element.textContent=text;return element;};
    label.append(line('span',primary,full?.[0]));if(secondary&&secondary!==primary)label.append(line('small',secondary,full?.[1]));if(full)label.setAttribute('aria-label',`${full[1]} ${full[0]}`);
    label.addEventListener('pointerdown',event=>event.stopPropagation());label.addEventListener('click',event=>{event.stopPropagation();onClick();});this.labelsElement.append(label);return label;
  }

  *buildAsteroids() {
    const random=seeded(305);const positions=[];const colors=[];const c=new THREE.Color();
    for(let i=0;i<6000;i++) {const a=random()*Math.PI*2;const r=lerp(60,71,random());positions.push(Math.cos(a)*r,(random()-.5)*2.2,Math.sin(a)*r);c.setHSL(.1,.1,lerp(.28,.75,random()));colors.push(c.r,c.g,c.b);if(i&&i%500===499)yield;}
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    this.asteroids=new THREE.Points(geo,new THREE.PointsMaterial({size:.09,vertexColors:true,transparent:true,opacity:.4,sizeAttenuation:true,depthWrite:false}));this.solarRoot.add(this.asteroids);
  }

  buildMissionMarkers() {
    const count=MISSIONS.length;this.missionRecords=MISSIONS.map((data,index)=>({data,index}));this.markerState=new Float32Array(count);this.hoveredMission=-1;
    const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(count*3),3));geometry.setAttribute('state',new THREE.BufferAttribute(new Float32Array(count),1));
    this.missionPoints=new THREE.Points(geometry,markerMaterial(this.pointScale));this.missionPoints.frustumCulled=false;this.missionPoints.renderOrder=2;this.solarRoot.add(this.missionPoints);
    // Missions sit evenly on a ring around their body; a body with more than 60 gets a second, wider ring.
    const groups=new Map();for(const record of this.missionRecords){const body=this.records.has(record.data.body)?record.data.body:'earth';if(!groups.has(body))groups.set(body,[]);groups.get(body).push(record);}
    for(const [body,list] of groups){const rings=list.length>60?2:1,inner=Math.ceil(list.length/rings);list.forEach((record,k)=>{const ring=k<inner?0:1,slot=ring?k-inner:k,size=ring?list.length-inner:inner;Object.assign(record,{body,ring,angle:(slot+ring*.5)/size*Math.PI*2});});}
  }
  missionVisible(m,year){
    return !this.saturnTour&&this.settings.missions&&this.mode!=='flight'&&year>=m.data.year&&(!this.missionCategory||this.missionCategory==='all'||m.data.category===this.missionCategory)&&(!this.selected||m.body===this.selected);
  }
  updateMissionMarkers(){
    const attribute=this.missionPoints.geometry.attributes.state,year=new Date(this.date).getFullYear();let changed=false;
    for(const m of this.missionRecords){const state=this.missionVisible(m,year)?m.index===this.hoveredMission?3:this.selected?2:1:0;if(attribute.array[m.index]!==state){attribute.array[m.index]=state;changed=true;}}
    this.markerState=attribute.array;if(changed)attribute.needsUpdate=true;
    if(this.hoveredMission>=0&&!attribute.array[this.hoveredMission])this.hoverMission(-1);
  }
  pickMission(clientX,clientY,radius){
    const rect=this.renderer.domElement.getBoundingClientRect(),positions=this.missionPoints.geometry.attributes.position.array,point=V();let best=-1,nearest=radius;
    for(let i=0;i<this.missionRecords.length;i++){if(!this.markerState[i])continue;point.fromArray(positions,i*3).project(this.camera);if(point.z>1)continue;const distance=Math.hypot(rect.left+(point.x*.5+.5)*rect.width-clientX,rect.top+(-point.y*.5+.5)*rect.height-clientY);if(distance<nearest){nearest=distance;best=i;}}
    return best;
  }
  hoverAt(event){
    if(event.pointerType==='touch'||this.landing||this.saturnTour||!['atlas','three','live'].includes(this.mode)){this.hoverMission(-1);return;}
    const index=this.pickMission(event.clientX,event.clientY,this.selected?10:7);if(index>=0||this.hoveredMission>=0)this.hoverMission(index,event.clientX,event.clientY);
  }
  hoverMission(index,clientX=0,clientY=0){
    if(index===this.hoveredMission&&index<0)return;this.hoveredMission=index;this.renderer.domElement.style.cursor=index>=0?'pointer':'';
    if(!this.tip)return;if(index<0){this.tip.hidden=true;return;}
    const mission=MISSIONS[index],rect=this.container.getBoundingClientRect();this.tip.textContent=`${mission.name} · ${mission.year}`;this.tip.hidden=false;
    this.tip.style.transform=`translate(${Math.round(clientX-rect.left+14)}px,${Math.round(clientY-rect.top+14)}px)`;
  }

  *buildSkyFallback() {
    const random=seeded(1002),count=3500,positions=new Float32Array(count*3),colors=new Float32Array(count*3),sizes=new Float32Array(count);
    for(let i=0;i<count;i++){const ra=random()*360,dec=Math.asin(random()*2-1)/DEG,p=astro(ra,dec,2200),mag=1.5+random()*4.5,b=starBrightness(mag);positions.set([p.x,p.y,p.z],i*3);colors.set([b*.9,b*.95,b],i*3);sizes[i]=starSize(mag);if(i&&i%500===499)yield;}
    this.starPoints=new THREE.Points(starGeometry(positions,colors,sizes),starMaterial(this.pointScale,.85));this.starPoints.frustumCulled=false;this.skyRoot.add(this.starPoints);
    this.constellationRoot=new THREE.Group();this.constellationRoot.visible=false;this.skyRoot.add(this.constellationRoot);
    this.constellations=CONSTELLATIONS.map(c=>({...c,lines:[c.points],coord:c.points[Math.floor(c.points.length/2)]}));
    this.refreshConstellations();
    for(const d of DEEP_OBJECTS){const label=this.makeLabel(d.name,d.en,()=>this.callbacks.onSelect?.({type:'deep',id:d.id}),'deep');this.labelItems.push({element:label,position:astro(d.ra,d.dec,1700),kind:'deep',id:d.id,mag:-99});}
  }

  async loadSky() {
    const boot=window.solarBoot,fail=id=>{if(!this.disposed){this.missing.add('catalogs');boot?.done(id,false);}};
    const milkyWay=(async()=>{
      const size=boot?.bytes('milky-way')||0,texture=await this.loadTextureFile(this.textureUrl('milky-way','base'),{onProgress:received=>{if(size)boot.report('milky-way',.9*Math.min(1,received/size));}});await this.built;
      const mesh=new THREE.Mesh(new THREE.SphereGeometry(5000,64,36),new THREE.MeshBasicMaterial({map:texture,side:THREE.BackSide,color:0x8b8b8b,depthWrite:false}));mesh.rotation.y=Math.PI/2;this.skyRoot.add(mesh);this.milkyWay=mesh;this.textures['milky-way']=texture;boot?.done('milky-way');
    })().catch(()=>fail('milky-way'));
    const constellations=this.download('constellations','./assets/catalog/constellations.json').then(async bytes=>{
      const catalog=JSON.parse(new TextDecoder().decode(bytes));await this.built;
      if(Array.isArray(catalog.stars)){
        const count=catalog.stars.length,positions=new Float32Array(count*3),colors=new Float32Array(count*3),sizes=new Float32Array(count),color=new THREE.Color();
        catalog.stars.forEach(([ra,dec,mag,bv],i)=>{const p=astro(ra,dec,2200);positions.set([p.x,p.y,p.z],i*3);color.set(bv>1.2?0xffd3a3:bv<.2?0xc5dcff:0xf5f0dd).multiplyScalar(starBrightness(mag));colors.set([color.r,color.g,color.b],i*3);sizes[i]=starSize(mag);});
        this.starPoints.geometry.dispose();this.starPoints.geometry=starGeometry(positions,colors,sizes);this.starPoints.material.uniforms.opacity.value=1;this.catalogStars=count;
      }
      if(catalog.figures?.length){this.constellations=catalog.figures;this.skyCatalog=catalog;this.refreshConstellations();this.callbacks.onCatalog?.(catalog);if(this.mode==='deep')this.extras.loadArt(catalog);}
      boot?.done('constellations');
    }).catch(()=>fail('constellations'));
    const deep=this.download('dso','./assets/catalog/dso.json').then(async bytes=>{
      const catalog=JSON.parse(new TextDecoder().decode(bytes)),known=new Set(DEEP_OBJECTS.map(d=>d.id.toLowerCase())),types={galaxy:'星系',open:'疏散星团',globular:'球状星团',nebula:'星云',planetary:'行星状星云'};await this.built;
      let labels=0;
      for(let i=0;i<catalog.objects.length;i++){
        if(i&&i%1500===0){boot?.report('dso',.9+.1*i/catalog.objects.length);await yieldTask();}
        const o=catalog.objects[i];if(known.has(o[0].toLowerCase()))continue;
        const object={id:o[0].toLowerCase(),name:o[2]||o[0],en:o[3]||o[0],type:types[o[4]]||'深空天体',ra:o[5],dec:o[6],mag:o[7],distance:'距离请查阅来源',description:`${o[2]||o[0]}（${o[3]||o[0]}）位于 ${o[11]||'天球'}方向。目录记录的视星等为 ${o[7]??'未收录'}。坐标采用 J2000，影像及分类请参见 OpenNGC 与相关观测资料。`,source:'https://github.com/mattiaverga/OpenNGC'};DEEP_OBJECTS.push(object);
        // The catalogue number is shown once: as the subtitle under a common name, or alone when there is none.
        if(o[7]!==null&&o[7]<=8.5&&labels<240){labels++;const title=o[2]||o[3]||o[0],label=this.makeLabel(title,title===o[0]?'':o[0],()=>this.callbacks.onSelect?.({type:'deep',id:object.id}),'deep');this.labelItems.push({element:label,position:astro(object.ra,object.dec,1700),kind:'deep',id:object.id,mag:o[7]});}
      }
      this.callbacks.onDataset?.('deepObjects',{count:DEEP_OBJECTS.length});boot?.done('dso');
    }).catch(()=>fail('dso'));
    await Promise.all([milkyWay,constellations,deep]);
  }

  refreshConstellations() {
    for(const item of this.labelItems.filter(i=>i.kind==='constellation'))item.element.remove();this.labelItems=this.labelItems.filter(i=>i.kind!=='constellation');
    while(this.constellationRoot.children.length){const child=this.constellationRoot.children[0];child.geometry?.dispose();child.material?.dispose();this.constellationRoot.remove(child);}
    for(const c of this.constellations){for(const points of c.lines)this.constellationRoot.add(line(points.map(p=>astro(p[0],p[1])),0x9ab6cf,.3));const coord=c.coord||c.lines[0][0];const label=this.makeLabel(c.name,c.en,()=>this.lookAtSky(coord[0],coord[1]),'constellation');this.labelItems.push({element:label,position:astro(coord[0],coord[1],1600),kind:'constellation',id:c.id});}
  }

  buildGlobe() {
    this.globe=new THREE.Mesh(new THREE.SphereGeometry(8,80,56),new THREE.MeshStandardMaterial({roughness:.96,metalness:0}));this.globeRoot.add(this.globe);this.globeRoot.add(atmosphere(8.14));
    this.globeClouds=new THREE.Mesh(new THREE.SphereGeometry(8.055,64,40),new THREE.MeshStandardMaterial({transparent:true,opacity:.48,depthWrite:false}));this.globeRoot.add(this.globeClouds);
    this.currentRoot=new THREE.Group();this.globeRoot.add(this.currentRoot);this.currentRoot.visible=false;this.currentFlows=[];
    for(const current of OCEAN_CURRENTS){const curve=new THREE.CatmullRomCurve3(current.points.map(p=>geoPoint(...p,8.09)));this.currentRoot.add(line(curve.getPoints(160),current.warm?0xf1b36d:0x77c6e2,.7));for(let j=0;j<9;j++){const dot=new THREE.Mesh(new THREE.SphereGeometry(.025,5,4),new THREE.MeshBasicMaterial({color:current.warm?0xffdab0:0x9bdfff}));this.currentRoot.add(dot);this.currentFlows.push({dot,curve,offset:j/9});}}
    this.windRoot=new THREE.Group();this.globeRoot.add(this.windRoot);this.windRoot.visible=false;
    const random=seeded(222);this.windFlows=[];
    for(let j=0;j<100;j++){const lat=-70+random()*140,lon=-180+random()*360;const points=[];const sign=Math.abs(lat)<30?-1:1;for(let k=0;k<14;k++)points.push(geoPoint(lon+k*sign*2.5,lat+Math.sin(k*.23+j)*3,8.10));const curve=new THREE.CatmullRomCurve3(points);this.windRoot.add(line(curve.getPoints(35),0x93d6cc,.25));const dot=new THREE.Mesh(new THREE.SphereGeometry(.018,4,3),new THREE.MeshBasicMaterial({color:0xd9e8c9}));this.windRoot.add(dot);this.windFlows.push({dot,curve,offset:random()});}
    this.precipitation=new THREE.Mesh(new THREE.SphereGeometry(8.04,64,40),new THREE.ShaderMaterial({uniforms:{time:{value:0}},vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:'varying vec2 vUv;uniform float time;void main(){float p=sin(vUv.x*42.+sin(vUv.y*29.)*3.+time*.03)*sin(vUv.y*31.+sin(vUv.x*25.));float band=exp(-pow((vUv.y-.5)*6.,2.));float a=smoothstep(.32,.82,p)*band*.7;gl_FragColor=vec4(mix(vec3(.12,.5,.8),vec3(.67,.39,.85),p),a);}',transparent:true,depthWrite:false}));this.precipitation.visible=false;this.globeRoot.add(this.precipitation);
  }

  updatePositions() {
    const physical=this.mode==='flight';
    this.scienceRoot.visible=!physical;
    for(const record of this.records.values()) {
      const p=record.data;if(p.parent)continue;
      let pos=V();
      if(p.a){if(this.mode==='atlas'&&!this.playing){pos.set(p.distance,Math.sin(p.distance)*.15,Math.sin(p.distance*.7)*.8);}else{pos=V(...orbitalPosition(p,this.date)).multiplyScalar(physical?50:p.distance/p.a);}}
      record.position.copy(pos);record.group.position.copy(pos);record.mesh.scale.setScalar(physical?p.radius/AU*50:record.visualSize);
      if(record.orbit){record.orbit.visible=this.settings.orbits&&!physical;}
    }
    const earth=this.records.get('earth'),moon=this.records.get('moon');
    const lunarAngle=(this.date/86400000/27.322)*Math.PI*2;const lunarDistance=physical?384400/AU*50:3.5;
    moon.position.copy(earth.position).add(V(Math.cos(lunarAngle)*lunarDistance,.18*lunarDistance,Math.sin(lunarAngle)*lunarDistance));moon.group.position.copy(moon.position);moon.mesh.scale.setScalar(physical?MOON.radius/AU*50:moon.visualSize);this.moonOrbit.position.copy(earth.position);this.moonOrbit.visible=!physical&&this.settings.orbits;
    for(const [index,data] of MOONS.entries()){if(data.id==='moon')continue;const record=this.records.get(data.id),parent=this.records.get(data.parent);const angle=this.date/86400000/Math.max(.01,Math.abs(data.period))*Math.PI*2+index*1.7;const radius=physical?data.a*50:parent.visualSize*1.6+data.orbitRadius*.65;record.position.copy(parent.position).add(V(Math.cos(angle)*radius,Math.sin(angle*.7)*radius*.08,Math.sin(angle)*radius));record.group.position.copy(record.position);record.mesh.scale.setScalar(physical?data.radius/AU*50:record.visualSize);}
    const positions=this.missionPoints.geometry.attributes.position;
    for(const m of this.missionRecords){const parent=this.records.get(m.body),r=parent.visualSize*(1.9+m.ring*.55)+m.ring*.5;positions.setXYZ(m.index,parent.position.x+Math.cos(m.angle)*r,parent.position.y,parent.position.z+Math.sin(m.angle)*r);}
    positions.needsUpdate=true;this.updateMissionMarkers();
    this.asteroids.visible=this.settings.asteroids&&!physical;this.grid.visible=this.settings.grid&&!physical;
    if(this.magneticGroup)this.magneticGroup.position.copy(earth.position);
  }

  setLanding(value) {
    this.landing=value;
    if(value)this.clearSaturnTour();
    if(value){this.mode='atlas';this.selected=null;this.solarRoot.visible=true;this.globeRoot.visible=false;this.constellationRoot.visible=false;this.controls.enabled=true;this.controls.minDistance=.002;this.controls.maxDistance=800;this.controls.target.set(45,0,0);this.camera.position.set(64,128,223);this.camera.fov=48;this.camera.updateProjectionMatrix();this.updatePositions();}
  }

  setMode(mode) {
    this.clearSaturnTour();
    const previous=this.mode;this.mode=mode;this.landing=false;this.selected=null;this.camera.fov=48;this.camera.up.set(0,1,0);this.camera.updateProjectionMatrix();this.controls.enabled=!['deep','flight'].includes(mode);this.controls.autoRotate=false;this.transition=null;
    this.solarRoot.visible=!['deep','globe'].includes(mode);this.globeRoot.visible=mode==='globe';this.constellationRoot.visible=mode==='deep';
    if(mode==='atlas')this.frameAtlas();
    if(mode==='three'){this.controls.target.set(0,0,0);this.camera.position.set(65,145,235);}
    if(mode==='live'){this.controls.target.set(0,0,0);this.camera.position.set(0,310,.1);this.date=Date.now();}
    if(mode==='deep'){this.skyYaw=268*DEG;this.skyPitch=-27*DEG;this.camera.position.set(0,0,0);this.camera.fov=72;this.camera.updateProjectionMatrix();this.orientSky();if(this.skyCatalog)this.extras.loadArt(this.skyCatalog);}
    if(mode==='globe'){this.controls.target.set(0,0,0);this.camera.position.set(-12.5,8.3,26.3);this.controls.minDistance=8.5;this.controls.maxDistance=60;this.useDetail('earth');}
    else{this.controls.minDistance=.002;this.controls.maxDistance=800;}
    this.updatePositions();
    if(mode==='flight')this.startFlight();
    if(previous==='flight')this.flight.autopilot=false;
    this.callbacks.onMode?.(mode);
  }
  setReducedMotion(value){this.reducedMotion=Boolean(value);this.controls.autoRotate=false;if(this.reducedMotion&&['approach','edge'].includes(this.saturnTour?.phase)){this.saturnTour.phase='static';this.saturnTour.framing=[1,5];this.placeSaturnCamera(...this.saturnTour.framing);this.controls.enabled=true;this.callbacks.onSaturnTour?.('static');}}

  focus(id,instant=false) {
    this.clearSaturnTour();
    if(this.mode==='globe'){this.flyToGeo(119,25);return;}
    const record=this.records.get(id);if(!record)return;
    if(['deep','flight'].includes(this.mode))this.setMode('three');
    this.selected=id;this.controls.autoRotate=false;this.transition=null;this.useDetail(id);
    const size=record.visualSize;const distance=Math.max(size*(id==='saturn'?8:6),3);
    const target=record.position.clone();const position=target.clone().add(V(distance*.48,distance*.25,distance));
    if(instant||this.reducedMotion){this.camera.position.copy(position);this.controls.target.copy(target);this.controls.update();}else this.transition={start:this.elapsed,duration:1.2,from:this.camera.position.clone(),to:position,targetFrom:this.controls.target.clone(),targetTo:target};
  }

  startSaturnTour(reducedMotion){
    const normal=V(0,0,1).applyQuaternion(this.saturnRing.getWorldQuaternion(new THREE.Quaternion())),heading=V(.48,.25,1);
    heading.addScaledVector(normal,-heading.dot(normal)).normalize();this.transition=null;this.selected='saturn';this.useDetail('saturn');
    this.saturnTour={normal,heading,start:performance.now(),phase:reducedMotion?'static':'approach',framing:reducedMotion?[1,5]:[0,28]};
    this.controls.enabled=true;this.placeSaturnCamera(...this.saturnTour.framing);
  }
  placeSaturnCamera(approach,angle){
    const tour=this.saturnTour,record=this.records.get('saturn'),direction=tour.heading.clone().multiplyScalar(Math.cos(angle*DEG)).addScaledVector(tour.normal,Math.sin(angle*DEG));
    const aspect=this.camera.aspect,tangent=Math.tan(this.camera.fov*DEG/2),closeWidth=lerp(.68,.56,clamp((aspect-.55)/1.05,0,1)),width=.24*(closeWidth/.24)**approach;
    const distance=this.saturnRing.geometry.parameters.outerRadius*record.mesh.scale.x/(width*tangent*Math.min(aspect,1.6));
    const right=V().crossVectors(this.camera.up,direction).normalize(),up=V().crossVectors(direction,right);
    this.controls.target.copy(record.position).addScaledVector(up,-.06*distance*tangent);this.camera.position.copy(this.controls.target).addScaledVector(direction,distance);this.controls.update();
  }
  updateSaturnTour(now){
    const tour=this.saturnTour;if(!tour||!['approach','edge'].includes(tour.phase))return;
    const seconds=(now-tour.start)/1000,ease=value=>{const p=clamp(value,0,1);return p*p*(3-2*p);},approach=ease(seconds/5.8),turn=ease((seconds-5.8)/4.6);
    tour.framing=[approach,lerp(28,5,turn)];this.placeSaturnCamera(...tour.framing);
    if(seconds>=10.4)this.finishSaturnTour();else if(seconds>=5.8&&tour.phase==='approach'){tour.phase='edge';this.callbacks.onSaturnTour?.('edge');}
  }
  finishSaturnTour(){const tour=this.saturnTour;if(!tour||!['approach','edge'].includes(tour.phase))return;tour.phase='arrived';this.controls.enabled=true;this.callbacks.onSaturnTour?.('arrived');}
  setSaturnAngle(open){if(this.saturnTour?.phase!=='static')return;const damping=this.controls.enableDamping;this.controls.enableDamping=false;this.controls.update();this.saturnTour.framing=[1,open?28:5];this.placeSaturnCamera(...this.saturnTour.framing);this.controls.enableDamping=damping;}
  clearSaturnTour(){if(!this.saturnTour)return;this.saturnTour=null;this.controls.enabled=true;}

  resetView() {this.setMode(this.mode==='globe'?'globe':this.mode==='deep'?'deep':'atlas');}
  // Landscape windows fit the Sun, clear of the planet rail, through Pluto, left of the zoom buttons;
  // a portrait phone backs off until the Sun and Saturn both fit.
  frameAtlas(){
    const aspect=this.camera.aspect,tangent=Math.tan(22*DEG);this.camera.fov=44;
    if(aspect<1){const distance=Math.max(204.6,71.5/(tangent*aspect));this.controls.target.set(55,0,0);this.camera.position.set(55,.318*distance,.948*distance);}
    else{
      const half=(this.container.clientWidth||innerWidth)/2,left=176,right=100,sun=this.records.get('sun').visualSize,far=Math.max(...PLANETS.map(p=>p.distance||0));
      const fit=(2*half-left-right)/(far+sun),distance=clamp(half/(fit*tangent*aspect),150,300),pixels=half/(tangent*distance*aspect),x=(half-left)/pixels-sun;
      this.controls.target.set(x,0,0);this.camera.position.set(x,.318*distance,.948*distance);
    }
    this.camera.updateProjectionMatrix();
  }
  // An open archive covers the right side: the picture's centre slides into the free area on its left.
  setViewShift(pixels){this.viewShift.target=pixels;}
  applyViewShift(){
    const shift=this.viewShift,w=this.container.clientWidth||innerWidth,h=this.container.clientHeight||innerHeight;
    if(Math.abs(shift.target-shift.current)<.5)shift.current=shift.target;else shift.current+=(shift.target-shift.current)*.18;
    if(shift.current)this.camera.setViewOffset(w,h,shift.current,0,w,h);else if(this.camera.view?.enabled)this.camera.clearViewOffset();
  }
  zoom(direction) {if(this.mode==='deep'){this.camera.fov=clamp(this.camera.fov+direction*8,8,110);this.camera.updateProjectionMatrix();}else{const d=this.camera.position.clone().sub(this.controls.target);d.multiplyScalar(direction>0?1.3:.77);this.camera.position.copy(this.controls.target).add(d);}}
  setDate(date,playing=false) {this.date=date;this.playing=playing;this.updatePositions();}
  setQuality(level) {this.quality=level;const ratios={low:.75,medium:1,high:1.5,auto:Math.min(devicePixelRatio,this.mobile?1.15:1.5)};this.renderer.setPixelRatio(ratios[level]||1);this.resize();}
  setSetting(name,value){this.settings[name]=value;if(name==='asteroids')value?this.layers.add('asteroids'):this.layers.delete('asteroids');if(name==='clouds'&&this.mode==='globe')this.setGlobeLayer(this.globeLayer);this.updatePositions();}
  setMissionFilter(category){this.missionCategory=category;this.updatePositions();}
  setIllumination(mode){const record=this.records.get(this.selected||'earth');if(!record)return;const direction=this.camera.position.clone().sub(record.position).normalize();const side=vecPerpendicular(direction);const light=mode==='night'?direction.negate():mode==='terminator'?side:direction;this.light.position.copy(record.position).addScaledVector(light,100);this.light.target.position.copy(record.position);this.scene.add(this.light.target);}
  async setObservationBand(body,band){try{const texture=this.textures[band]||await this.loadTexture(band);this.textures[band]=texture;const material=this.records.get(body).mesh.material;material.map=texture;material.color.set(0xffffff);material.needsUpdate=true;this.observationBand={body,band};}catch{this.callbacks.onWarning?.('这个观测波段暂未加载，请稍后重试。');}}
  setDSN(dishes){
    if(this.dsnBeams){this.dsnBeams.removeFromParent();this.dsnBeams.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});}const group=new THREE.Group(),earth=this.records.get('earth');earth.group.add(group);this.dsnBeams=group;
    for(const dish of dishes.filter(d=>d.signals.length)){const number=Number((dish.name||'').replace(/\D/g,''));const [lat,lon]=number<30?[35.247,-116.793]:number<50?[-35.398,148.982]:[40.427,-4.249];const normal=geoPoint(lon,lat,1).normalize(),east=V(-Math.sin(lon*DEG),0,-Math.cos(lon*DEG)),north=normal.clone().cross(east).normalize();const az=Number(dish.azimuth||0)*DEG,el=Number(dish.elevation||0)*DEG;const direction=normal.clone().multiplyScalar(Math.sin(el)).addScaledVector(north,Math.cos(el)*Math.cos(az)).addScaledVector(east,Math.cos(el)*Math.sin(az));const start=normal.multiplyScalar(earth.visualSize*1.02);group.add(line([start,start.clone().addScaledVector(direction,earth.visualSize*10)],0x80c8d7,.75));}
  }
  lookAtSky(ra,dec){if(this.mode!=='deep')this.setMode('deep');this.skyYaw=ra*DEG;this.skyPitch=dec*DEG;this.orientSky();}
  orientSky(){this.camera.lookAt(astro(this.skyYaw/DEG,this.skyPitch/DEG,1));}
  flyToGeo(lon,lat){const direction=geoPoint(lon,lat,29);this.transition={start:this.elapsed,duration:1.2,from:this.camera.position.clone(),to:direction,targetFrom:this.controls.target.clone(),targetTo:V()};}
  setGlobeLayer(layer){this.globeLayer=layer;this.currentRoot.visible=layer==='currents';this.windRoot.visible=layer==='wind';this.precipitation.visible=layer==='rain';this.globeClouds.visible=layer==='natural'&&this.settings.clouds;this.globe.material.color.set(layer==='natural'?0xffffff:0x7997a3);if(['wind','rain'].includes(layer))this.extras?.loadWeatherGrid().catch(()=>{});}

  setScience(id,enabled) {
    enabled?this.layers.add(id):this.layers.delete(id);
    if(['asteroids','satellites','terrain'].includes(id)){if(id==='asteroids')this.setSetting('asteroids',enabled);this.extras.setLayer(id,enabled);return;}
    if(id==='dsn')return;
    if(!this.scienceGroups)this.scienceGroups=new Map();
    if(!this.scienceGroups.has(id)) {
      const group=new THREE.Group();this.scienceRoot.add(group);this.scienceGroups.set(id,group);
      if(id==='magnetic') {
        const positions=[],colors=[],color=new THREE.Color();
        for(const shell of [1.9,2.6,3.3])for(let longitude=0;longitude<8;longitude++){
          const phi=longitude/8*Math.PI*2;color.set(longitude%2?0x70c5db:0xaaa0e3);
          for(let sample=1;sample<90;sample++)for(const step of [sample-1,sample]){
            const theta=step/90*Math.PI,r=shell*Math.sin(theta)**2;
            positions.push(Math.sin(theta)*Math.cos(phi)*r,Math.cos(theta)*r,Math.sin(theta)*Math.sin(phi)*r);
            colors.push(color.r,color.g,color.b);
          }
        }
        const field=new THREE.BufferGeometry();
        field.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));field.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
        group.add(new THREE.LineSegments(field,new THREE.LineBasicMaterial({vertexColors:true,transparent:true,opacity:.2,depthWrite:false})));
        const belt=new THREE.Mesh(new THREE.TorusGeometry(2.4,.42,8,48),new THREE.MeshBasicMaterial({color:0xb889cf,transparent:true,opacity:.035,depthWrite:false,side:THREE.DoubleSide}));belt.rotation.x=Math.PI/2;group.add(belt);this.magneticGroup=group;
        const solarWind=[];for(let i=0;i<60;i++){const y=(i%10-5)*1.3,z=(Math.floor(i/10)-3)*1.3;solarWind.push(V(-13,y,z),V(-7,y,z));}const geom=new THREE.BufferGeometry().setFromPoints(solarWind);group.add(new THREE.LineSegments(geom,new THREE.LineBasicMaterial({color:0xc7a97a,transparent:true,opacity:.22})));
      }
      if(id==='heliosphere') {
        const sphere=new THREE.Mesh(new THREE.SphereGeometry(270,36,20),new THREE.MeshBasicMaterial({color:0x729cae,transparent:true,opacity:.035,wireframe:true,depthWrite:false}));sphere.scale.set(1.15,.8,.9);group.add(sphere);group.add(line(circle(270),0x78b4cc,.4));
      }
      if(id==='resonance') {
        const points=[];for(let d=0;d<=2920;d+=12){const a=V(...orbitalPosition(PLANETS[3],Date.UTC(2000,0,1)+d*86400000)).multiplyScalar(42);const b=V(...orbitalPosition(PLANETS[2],Date.UTC(2000,0,1)+d*86400000)).multiplyScalar(42);points.push(a,b);}
        group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0xdeb073,transparent:true,opacity:.28,depthWrite:false})));
      }
      if(id==='roche') {
        const band=new THREE.Mesh(new THREE.RingGeometry(4.5,6.2,120),new THREE.MeshBasicMaterial({color:0xf6b778,transparent:true,opacity:.11,side:THREE.DoubleSide,depthWrite:false}));band.rotation.x=-Math.PI/2;group.add(band);group.add(line(circle(6.2),0xe3bd8d,.75));group.position.copy(this.records.get('saturn').position);this.rocheGroup=group;
      }
      if(id==='light')for(const r of [18,41,81,147,224])group.add(line(circle(r,.03),0x80bbd7,.42));
      if(id==='habitable') {
        const zone=new THREE.Mesh(new THREE.RingGeometry(36,51,180),new THREE.MeshBasicMaterial({color:0x9ec48c,transparent:true,opacity:.1,side:THREE.DoubleSide,depthWrite:false}));zone.rotation.x=-Math.PI/2;group.add(zone);group.add(line(circle(36),0xa6c98b,.4));group.add(line(circle(51),0xa6c98b,.4));group.add(line(circle(63),0xa9d8dc,.35));
      }
    }
    this.scienceGroups.get(id).visible=enabled;
  }

  startFlight() {
    this.date=Date.now();this.updatePositions();this.controls.enabled=false;
    const earth=this.records.get('earth');this.camera.position.copy(earth.position).add(V(.006,.003,.0108));this.camera.lookAt(earth.position);this.camera.fov=58;this.camera.updateProjectionMatrix();
    this.flight.velocity.set(0,0,0);this.flight.target='earth';this.flight.autopilot=false;this.flight.travelled=0;this.flight.started=Date.now();this.flight.speed=1142;
    const euler=new THREE.Euler().setFromQuaternion(this.camera.quaternion,'YXZ');this.flight.yaw=euler.y;this.flight.pitch=euler.x;
  }

  setFlightTarget(id){if(this.records.has(id)){this.flight.target=id;this.flight.autopilot=false;}}
  alignFlight(){const target=this.records.get(this.flight.target);if(!target)return;this.camera.lookAt(target.position);const euler=new THREE.Euler().setFromQuaternion(this.camera.quaternion,'YXZ');this.flight.yaw=euler.y;this.flight.pitch=euler.x;}
  autopilot(){this.flight.autopilot=!this.flight.autopilot;if(this.flight.autopilot)this.alignFlight();}

  updateFlight(dt) {
    const f=this.flight;const unit=50/AU;const target=this.records.get(f.target);const direction=this.camera.getWorldDirection(V());
    const relative=target.position.clone().sub(this.camera.position);const distance=relative.length()/unit;
    let acceleration=V();let closest=null,closestDistance=Infinity,gravity=0;
    for(const record of this.records.values()){
      const delta=record.position.clone().sub(this.camera.position);const km=Math.max(delta.length()/unit,record.data.radius+1);const g=6.6743e-11*record.data.mass/(km*1000)**2;acceleration.addScaledVector(delta.normalize(),g);
      if(km-record.data.radius<closestDistance){closestDistance=km-record.data.radius;closest=record;gravity=g;}
    }
    if(f.autopilot){
      const stop=target.data.radius*3;const remaining=Math.max(0,distance-stop);const speed=Math.min(remaining/4,299792*.2);f.velocity.copy(relative.normalize()).multiplyScalar(speed*unit);this.camera.lookAt(target.position);
      if(remaining<Math.max(3,target.data.radius*.02)){f.autopilot=false;f.velocity.set(0,0,0);this.callbacks.onArrival?.(target.data.name);}
    }else{
      const desired=V();const side=V(1,0,0).applyQuaternion(this.camera.quaternion);const up=V(0,1,0).applyQuaternion(this.camera.quaternion);
      if(this.keys.has('w'))desired.add(direction);if(this.keys.has('s'))desired.sub(direction);if(this.keys.has('a'))desired.sub(side);if(this.keys.has('d'))desired.add(side);if(this.keys.has('r'))desired.add(up);if(this.keys.has('f'))desired.sub(up);
      if(desired.lengthSq()){desired.normalize().multiplyScalar(Math.min(f.speed*(this.keys.has('shift')?10:1),299792*.95)*unit);f.velocity.lerp(desired,Math.min(1,dt*2.4));}
      f.velocity.addScaledVector(acceleration,dt*unit/1000);
      if(this.keys.has('q'))this.camera.rotateZ(dt*.5);if(this.keys.has('e'))this.camera.rotateZ(-dt*.5);
    }
    if(this.keys.has('x'))f.velocity.set(0,0,0);
    const travelled=f.velocity.length()*dt;this.camera.position.addScaledVector(f.velocity,dt);f.travelled+=travelled/unit;
    if(closestDistance<Math.max(1,closest.data.radius*.005)){
      const normal=this.camera.position.clone().sub(closest.position).normalize();this.camera.position.copy(closest.position).addScaledVector(normal,(closest.data.radius+Math.max(1,closest.data.radius*.006))*unit);f.velocity.set(0,0,0);f.autopilot=false;
    }
    if(this.elapsed-this.lastHUD>.12){
      this.lastHUD=this.elapsed;const sunDistance=this.camera.position.length()/50;const speed=f.velocity.length()/unit;const escaped=Math.sqrt(2*6.6743e-11*closest.data.mass/((closestDistance+closest.data.radius)*1000))/1000;
      this.callbacks.onFlight?.({distance,speed,altitude:closestDistance,closest:closest.data.name,target:target.data.name,gravity,acceleration:acceleration.length(),irradiance:1361/Math.max(sunDistance**2,.0001),sunAU:sunDistance,lightSun:sunDistance*499,travelled:f.travelled,escape:escaped,autopilot:f.autopilot,elapsed:(Date.now()-f.started)/1000,cruise:f.speed,gamma:1/Math.sqrt(1-Math.min((speed/299792)**2,.999999))});
    }
  }

  addEvents() {
    const canvas=this.renderer.domElement;
    canvas.addEventListener('pointerdown',event=>{if(this.saturnTour?.phase==='approach'||this.saturnTour?.phase==='edge')this.finishSaturnTour();this.activePointers.set(event.pointerId,{x:event.clientX,y:event.clientY});if(this.activePointers.size===2){const p=[...this.activePointers.values()];this.pinchDistance=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);}this.pointer={down:true,moved:false,startX:event.clientX,startY:event.clientY,lastX:event.clientX,lastY:event.clientY};if(['deep','flight'].includes(this.mode))canvas.setPointerCapture(event.pointerId);});
    canvas.addEventListener('pointermove',event=>{
      if(!this.pointer.down){this.hoverAt(event);return;}this.activePointers.set(event.pointerId,{x:event.clientX,y:event.clientY});if(this.mode==='deep'&&this.activePointers.size===2){const p=[...this.activePointers.values()],distance=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);if(distance>0&&this.pinchDistance){this.camera.fov=clamp(this.camera.fov*this.pinchDistance/distance,6,110);this.camera.updateProjectionMatrix();}this.pinchDistance=distance;this.pointer.moved=true;return;}const dx=event.clientX-this.pointer.lastX,dy=event.clientY-this.pointer.lastY;this.pointer.lastX=event.clientX;this.pointer.lastY=event.clientY;
      if(Math.abs(event.clientX-this.pointer.startX)+Math.abs(event.clientY-this.pointer.startY)>5)this.pointer.moved=true;
      if(this.mode==='deep'){this.skyYaw-=dx*.003;this.skyPitch=clamp(this.skyPitch+dy*.003,-1.5,1.5);this.orientSky();}
      if(this.mode==='flight'){this.flight.yaw-=dx*.003;this.flight.pitch=clamp(this.flight.pitch-dy*.003,-1.5,1.5);this.camera.quaternion.setFromEuler(new THREE.Euler(this.flight.pitch,this.flight.yaw,0,'YXZ'));this.flight.autopilot=false;}
    });
    canvas.addEventListener('pointerup',event=>{
      const moved=this.pointer.moved;this.activePointers.delete(event.pointerId);this.pinchDistance=null;this.pointer.down=this.activePointers.size>0;if(this.pointer.down){const p=[...this.activePointers.values()][0];this.pointer.lastX=p.x;this.pointer.lastY=p.y;}if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);if(moved||this.landing||this.mode==='flight'||this.mode==='deep')return;
      const rect=canvas.getBoundingClientRect();const ndc=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);this.raycaster.setFromCamera(ndc,this.camera);
      if(this.mode==='globe'){
        const hit=this.raycaster.intersectObject(this.globe)[0];if(hit){const p=hit.point.clone().normalize();this.callbacks.onGlobePick?.({lat:Math.asin(p.y)/DEG,lon:-Math.atan2(p.z,p.x)/DEG});}return;
      }
      const mission=this.pickMission(event.clientX,event.clientY,(this.selected?10:6)*(event.pointerType==='touch'?1.6:1));
      if(mission>=0){this.hoverMission(-1);this.callbacks.onSelect?.({type:'mission',id:MISSIONS[mission].id});return;}
      const objects=[...this.records.values()].filter(r=>r.group.visible).map(r=>r.mesh);const hit=this.raycaster.intersectObjects(objects,false)[0];if(hit)this.callbacks.onSelect?.(hit.object.userData);
    });
    canvas.addEventListener('pointerleave',()=>{if(!this.pointer.down)this.hoverMission(-1);});
    canvas.addEventListener('pointercancel',()=>{this.pointer.down=false;this.activePointers.clear();});
    canvas.addEventListener('wheel',event=>{
      if(this.mode==='deep'){event.preventDefault();this.camera.fov=clamp(this.camera.fov+event.deltaY*.025,6,110);this.camera.updateProjectionMatrix();}
      if(this.mode==='flight'){event.preventDefault();this.flight.speed=clamp(this.flight.speed*Math.exp(-event.deltaY*.002),.01,299792*.9);}
    },{passive:false});
    window.addEventListener('keydown',event=>{
      if(event.target.closest('button,a,input,textarea,select,[contenteditable],[role=button]')||event.ctrlKey||event.metaKey||event.altKey)return;const key=event.key.toLowerCase();this.keys.add(key);
      if(this.mode==='flight'){
        if(['w','a','s','d','r','f','q','e',' '].includes(key))event.preventDefault();
        if(key==='x'){this.flight.velocity.set(0,0,0);this.flight.autopilot=false;}if(key==='z')this.alignFlight();if(key==='g')this.autopilot();if(key==='t'){const ids=[...this.records.keys()];this.setFlightTarget(ids[(ids.indexOf(this.flight.target)+1)%ids.length]);this.callbacks.onFlightTarget?.(this.flight.target);}
      }
    });
    window.addEventListener('keyup',event=>this.keys.delete(event.key.toLowerCase()));window.addEventListener('blur',()=>{this.keys.clear();this.pointer.down=false;});
    canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();if(!this.disposed)this.callbacks.onContextLost?.();});
  }

  resize(){const w=this.container.clientWidth||innerWidth,h=this.container.clientHeight||innerHeight;this.renderer.setSize(w,h);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();if(this.viewShift.current)this.camera.setViewOffset(w,h,this.viewShift.current,0,w,h);if(this.pointScale)this.pointScale.value=this.renderer.getPixelRatio();this.blockedAt=0;if(this.saturnTour&&this.saturnTour.phase!=='arrived')this.placeSaturnCamera(...this.saturnTour.framing);}
  dispose(){this.disposed=true;this.renderer.setAnimationLoop(null);this.resizeObserver?.disconnect();this.controls.dispose();this.hoverMission(-1);this.scene.traverse(object=>{object.geometry?.dispose();if(object.material){for(const material of Array.isArray(object.material)?object.material:[object.material])material.dispose();}});for(const tex of Object.values(this.textures))tex.dispose();this.renderer.dispose();}

  // Labels sit above their body and step aside (below, right, left) for larger bodies, earlier labels and page controls.
  // The page is touched only when a label's place, visibility or selection actually changes.
  updateLabels() {
    const width=this.container.clientWidth,height=this.container.clientHeight,now=performance.now();this.camera.updateMatrixWorld();
    if(!this.blockedAt||now-this.blockedAt>400){this.blocked=this.blockedRects();this.blockedAt=now;}
    const sky=this.mode==='deep',allowed=!this.saturnTour&&this.settings.labels&&!this.landing&&this.mode!=='flight'&&this.mode!=='globe',tangent=Math.tan(this.camera.fov*DEG/2),local=V(),projected=V(),candidates=[],discs=[];
    for(const item of this.labelItems){
      const isSky=item.kind==='deep'||item.kind==='constellation',data=item.record?.data;
      let visible=allowed&&(isSky?sky:!sky&&item.record.group.visible&&data.id!=='sun'&&!(data.parent&&![data.parent,data.id].includes(this.selected)));
      if(visible){
        const position=item.record?item.record.position:item.position;local.copy(position).applyMatrix4(this.camera.matrixWorldInverse);projected.copy(position).project(this.camera);
        if(local.z>=0||Math.abs(projected.x)>1.05||Math.abs(projected.y)>1.05)visible=false;
        else{
          const x=(projected.x*.5+.5)*width,y=(-projected.y*.5+.5)*height,radius=item.record?item.record.mesh.scale.x/(-local.z*tangent)*height/2:0,selected=Boolean(data&&data.id===this.selected),wide=data?.id==='saturn'?radius*2.35:radius;
          candidates.push({item,x,y,radius,wide,selected,priority:selected?-200:item.kind==='deep'?item.mag:item.kind==='constellation'?0:item.rank*10-Math.min(radius,9)});
          if(radius>=4)discs.push({x:x-wide,y:y-radius,w:wide*2,h:radius*2});
        }
      }
      if(!visible)this.placeLabel(item,null);
    }
    candidates.sort((a,b)=>a.priority-b.priority);
    const occupied=[...this.blocked,...discs],limit=this.mobile?DEEP_LABEL_LIMIT.mobile:DEEP_LABEL_LIMIT.desktop;let deepShown=0;
    for(const c of candidates){
      if(c.item.kind==='deep'&&deepShown>=limit){this.placeLabel(c.item,null);continue;}
      const {w,h,half}=this.labelSize(c.item),gap=4;
      const spots=c.item.kind==='deep'?[[c.x,c.y-6+half]]:c.item.kind==='constellation'?[[c.x,c.y]]:[[c.x,c.y-c.radius-gap-h/2],[c.x,c.y+c.radius+gap+h/2],[c.x+c.wide+gap+w/2,c.y],[c.x-c.wide-gap-w/2,c.y]];
      let spot=null;
      for(const [cx,cy] of spots){const box={x:cx-w/2,y:cy-h/2,w,h};if(box.x<0||box.y<0||box.x+w>width||box.y+h>height||occupied.some(r=>overlaps(box,r)))continue;spot=box;break;}
      if(spot){occupied.push(spot);if(c.item.kind==='deep')deepShown++;}
      this.placeLabel(c.item,spot,c.selected);
    }
  }
  placeLabel(item,box,selected=false){
    if(!box){if(item.shown!==false){item.element.hidden=true;item.shown=false;}return;}
    if(item.shown!==true){item.element.hidden=false;item.shown=true;}
    const transform=`translate(${Math.round(box.x+box.w/2)}px,${Math.round(box.y+box.h/2)}px) translate(-50%,-50%)`;
    if(item.transform!==transform){item.element.style.transform=transform;item.transform=transform;}
    if(item.selected!==selected){item.element.classList.toggle('selected',selected);item.selected=selected;}
  }
  // The visible text block of a label, measured once (the button's padding only enlarges its touch area).
  labelSize(item){
    if(!item.size){const element=item.element,hidden=element.hidden;if(hidden){element.style.visibility='hidden';element.hidden=false;}item.size={w:Math.max(12,element.offsetWidth-10),h:Math.max(12,element.offsetHeight-8),half:element.offsetHeight/2};if(hidden){element.hidden=true;element.style.visibility='';}}
    return item.size;
  }
  blockedRects(){
    const origin=this.container.getBoundingClientRect(),rects=[];
    for(const element of document.querySelectorAll(LABEL_BLOCKERS)){const r=element.getBoundingClientRect();if(r.width&&r.height)rects.push({x:r.left-origin.left,y:r.top-origin.top,w:r.width,h:r.height});}
    return rects;
  }

  renderFrame(){this.renderer.render(this.scene,this.camera);this.renderedFrames++;}
  animate() {
    const now=performance.now()/1000;if(this.booting)return;
    // A frame on every display refresh up to 60 per second: faster displays skip just enough refreshes to stay near 60.
    const since=this.lastTick?now-this.lastTick:1/60;this.lastTick=now;this.budget=Math.min(2/60,(this.budget||0)+since);if(this.budget<1/60-.004)return;this.budget-=1/60;
    const dt=Math.min(.08,this.lastRender?now-this.lastRender:1/60);this.lastRender=now;this.elapsed+=dt;
    if(this.mode==='live'&&!this.playing){this.date=Date.now();this.updatePositions();}
    if(this.transition){const tr=this.transition;const t=clamp((this.elapsed-tr.start)/tr.duration,0,1);const e=1-(1-t)**3;this.camera.position.lerpVectors(tr.from,tr.to,e);this.controls.target.lerpVectors(tr.targetFrom,tr.targetTo,e);if(t===1)this.transition=null;}
    if(this.mode==='flight')this.updateFlight(dt);
    this.updateSaturnTour(now*1000);
    if(this.controls.enabled){this.controls.autoRotate=this.settings.auto&&!this.transition&&!this.saturnTour&&!this.reducedMotion;this.controls.autoRotateSpeed=.5;this.controls.update();}
    const tour=this.saturnTour,wideTour=tour?.phase==='approach'&&tour.framing[0]<.36;
    for(const r of this.records.values()){if(!this.reducedMotion&&!tour)r.mesh.rotation.y+=dt*(r.data.id==='sun'?.015:.04);r.group.visible=tour?r.data.id==='saturn'||(wideTour&&!r.data.parent):!this.selected||r.data.id===this.selected||r.data.parent===this.selected;}this.updateMissionMarkers();
    this.orbitRoot.visible=this.settings.orbits&&(!this.selected||wideTour);this.asteroids.visible=!this.selected&&this.settings.asteroids&&!this.realAsteroids;this.moonOrbit.visible=this.selected==='earth'&&this.settings.orbits;
    const cloud=this.records.get('earth').clouds;cloud.visible=this.settings.clouds;if(cloud)cloud.rotation.y+=dt*.007;
    if(this.magneticGroup)this.magneticGroup.position.copy(this.records.get('earth').position);if(this.rocheGroup)this.rocheGroup.position.copy(this.records.get('saturn').position);
    if(this.mode==='globe'){for(const flow of this.currentFlows)flow.dot.position.copy(flow.curve.getPointAt((this.elapsed*.035+flow.offset)%1));for(const flow of this.windFlows)flow.dot.position.copy(flow.curve.getPointAt((this.elapsed*.08+flow.offset)%1));this.globeClouds.rotation.y+=dt*.003;if(this.precipitation.material.uniforms?.time)this.precipitation.material.uniforms.time.value=this.elapsed;}
    if(this.dsnBeams)this.dsnBeams.visible=this.layers.has('dsn');this.starPoints.visible=this.settings.stars;this.applyViewShift();this.updateLabels();this.extras?.update();this.renderFrame();this.frameCount++;if(this.renderedFrames%30===0)this.checkDetail();
    if(now-this.lastFPS>1){this.fps=Math.round(this.frameCount/Math.max(.1,now-this.lastFPS));this.frameCount=0;this.lastFPS=now;if(this.quality==='auto'&&this.fps<22&&this.elapsed>5&&this.renderer.getPixelRatio()>.75){this.renderer.setPixelRatio(Math.max(.75,this.renderer.getPixelRatio()*.9));this.resize();}this.callbacks.onStats?.({fps:this.fps,stars:this.catalogStars,ra:((this.skyYaw||0)/DEG%360+360)%360,dec:(this.skyPitch||0)/DEG,fov:this.camera.fov});}
  }
}
function vecPerpendicular(direction){return V(-direction.z,0,direction.x).normalize();}
