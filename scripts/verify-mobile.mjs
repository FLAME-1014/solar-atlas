import {webkit} from 'playwright';
import {createServer} from '../server.mjs';
import {launchChromium,isolate,smallText} from './browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;const report=[],tooSmall=new Set();
const phone={viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true};
const audit=async(page,view)=>{for(const item of await smallText(page))tooSmall.add(`${view}: ${item}`);};
// Boot percentages as shown, to prove they never go back.
const watch=()=>{window.__boot=[];addEventListener('DOMContentLoaded',()=>{const percent=document.getElementById('boot-percent');new MutationObserver(()=>window.__boot.push(Number(percent.getAttribute('aria-valuenow')))).observe(percent,{attributes:true,attributeFilter:['aria-valuenow']});});};
const steady=values=>values.every((value,i)=>!i||value>=values[i-1]);
try{
  for(const scenario of ['chrome','webkit','no-webgl','stalled-images','blocked-bundle']){
    let browser;try{
      browser=scenario==='webkit'?await webkit.launch({headless:true}):await launchChromium();
      const context=await browser.newContext({...phone,serviceWorkers:'block'});await isolate(context,url);const page=await context.newPage();const errors=[],requested=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',request=>requested.push(new URL(request.url()).pathname));await page.addInitScript(watch);
      if(scenario==='no-webgl')await page.addInitScript(()=>{const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(kind,...args){return /^webgl/.test(kind)?null:original.call(this,kind,...args);};});
      if(scenario==='stalled-images')await page.route(/\/assets\/(base|hd)\//,()=>{});
      if(scenario==='blocked-bundle')await page.route('**/app.bundle.js?*',r=>r.abort());
      const start=Date.now();await page.goto(url,{waitUntil:'domcontentloaded'});
      if(scenario==='blocked-bundle'){await page.locator('.boot-recovery').waitFor({state:'visible',timeout:3000});assert(await page.locator('.boot-recovery a').isVisible());assert(await page.locator('#boot-retry').isVisible());assert(!(await page.locator('#boot-enter').isVisible()));const response=await page.request.get(url+'/lite.html');assert(response.ok());assert((await response.text()).includes('id="saturn"'));report.push({scenario,passed:true,recovery:true});console.log('PASS · '+scenario);continue;}
      await page.waitForFunction(()=>window.solarAtlas?.state.ready,null,{timeout:10000});await page.locator('#boot').waitFor({state:'hidden'});const bootMs=Date.now()-start;assert(bootMs<10000);
      if(scenario==='no-webgl'){assert(await page.evaluate(()=>solarAtlas.state.compatibility));await page.waitForFunction(()=>window.solarBoot.percent()===100,null,{timeout:15000});}
      if(scenario==='chrome'){
        await audit(page,'landing');await page.locator('#enter-atlas').tap();await page.waitForTimeout(600);await audit(page,'atlas');
        // A portrait phone sees the Sun and Saturn at once; the folded timeline is a single row.
        const framing=await page.evaluate(()=>{const scene=solarAtlas.scene,inside=id=>{const p=scene.records.get(id).position.clone().project(scene.camera);return Math.abs(p.x)<1&&Math.abs(p.y)<1&&p.z<1;};return {sun:inside('sun'),saturn:inside('saturn'),timeline:document.getElementById('timeline').getBoundingClientRect().height,ticks:document.querySelector('.timeline-ticks')?.checkVisibility()};});
        assert(framing.sun&&framing.saturn,`Sun and Saturn on screen: ${JSON.stringify(framing)}`);assert(framing.timeline<=80&&!framing.ticks,`Folded timeline: ${JSON.stringify(framing)}`);
        await page.locator('#timeline-toggle').tap();assert(await page.locator('.timeline-ticks').isVisible());await audit(page,'timeline');await page.locator('#timeline-toggle').tap();
      }else await page.locator('#enter-atlas').tap();
      await page.locator('#open-search').tap();const searchBounds=await page.locator('#search-dialog').boundingBox();const closeBounds=await page.locator('#close-search').boundingBox();assert(searchBounds.y>=0&&searchBounds.y+searchBounds.height<=844);assert(closeBounds.width>=40&&closeBounds.height>=40);await page.locator('#search-input').fill('旅行者');assert.equal(await page.locator('[data-search-index]').count(),2);assert((await page.locator('[data-search-index]').first().boundingBox()).height>=48);if(scenario==='chrome')await audit(page,'search');await page.locator('[data-search-index="0"]').tap();assert(await page.locator('#archive').isVisible());if(scenario==='chrome')await audit(page,'archive');await page.locator('#close-archive').tap();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
      if(!await page.evaluate(()=>solarAtlas.state.compatibility)){await page.locator('[data-mode=flight][role=tab]').tap();const button=page.locator('[data-thrust=w]');const box=await button.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForTimeout(250);assert(await page.evaluate(()=>solarAtlas.scene.keys.has('w')));await page.mouse.up();assert(!(await page.evaluate(()=>solarAtlas.scene.keys.has('w'))));if(scenario==='chrome')await audit(page,'flight');}
      if(scenario==='chrome'){await page.locator('#flight-exit').tap();await page.locator('[data-mode=deep][role=tab]').tap();await page.waitForTimeout(1500);await audit(page,'deep');}
      // Phones keep to the 1024 px textures and the shortened asteroid file.
      assert(!requested.some(path=>path.startsWith('/assets/hd/')),'Phones never download the HD textures');assert(!requested.includes('/assets/catalog/asteroids.bin'),'Phones download asteroids-mobile.bin only');
      assert(steady(await page.evaluate(()=>window.__boot)),'Boot percentage never goes back');
      await page.screenshot({path:`output/mobile-${scenario}.png`,animations:'disabled'});assert.deepEqual(errors,[]);report.push({scenario,passed:true,bootMs,compatibility:await page.evaluate(()=>solarAtlas.state.compatibility)});console.log(`PASS · ${scenario} · boot ${bootMs}ms`);
    }finally{if(browser)await browser.close();}
  }
  assert.deepEqual([...tooSmall],[],'Phone text below 11 px (Chinese) or 9 px (other)');console.log('PASS · phone text sizes');
  // Installed app: the second visit comes from the offline cache, climbs without going back, and still opens offline.
  // Request routing would bypass the service worker, so this context runs unrouted; the boot touches no outside service.
  const installBrowser=await launchChromium();try{const context=await installBrowser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const page=await context.newPage();await page.addInitScript(watch);await page.goto(url,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.solarAtlas?.state.ready,null,{timeout:15000});await page.evaluate(async()=>{await navigator.serviceWorker.ready;});const revisit=Date.now();await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.solarBoot?.percent()===100,null,{timeout:15000});const revisitMs=Date.now()-revisit;assert(steady(await page.evaluate(()=>window.__boot)),'Revisit percentage never goes back');await page.waitForFunction(()=>window.solarAtlas?.state.ready,null,{timeout:15000});const standalone=await page.evaluate(async()=>({registered:!!(await navigator.serviceWorker.getRegistration('./')),manifest:!!document.querySelector('link[rel=manifest]'),installable:matchMedia('(display-mode: standalone)').matches,scope:await (await navigator.serviceWorker.getRegistration('./'))?.scope}));if(!standalone.registered||!standalone.manifest)throw new Error('PWA installation prerequisites failed');await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded',timeout:10000});await page.waitForFunction(()=>window.solarAtlas?.state.ready,null,{timeout:12000});await page.waitForFunction(()=>window.solarBoot?.percent()===100,null,{timeout:12000});const offline=await page.evaluate(()=>({ready:solarAtlas.state.ready,mode:solarAtlas.state.mode,missing:solarBoot.tasks().filter(task=>task.failed).map(task=>task.id)}));if(!offline.ready)throw new Error('Offline launch failed');assert.deepEqual(offline.missing,[],'Every boot file opens offline');report.push({scenario:'pwa-install-and-offline',passed:true,revisitMs,...standalone,offline});console.log(`PASS · PWA install, cached revisit in ${revisitMs}ms and offline restart`);}finally{await installBrowser.close();}
  await fs.writeFile('output/mobile-verification.json',JSON.stringify({passed:true,checkedAt:new Date().toISOString(),scenarios:report},null,2));
}finally{await new Promise(r=>server.close(r));}
