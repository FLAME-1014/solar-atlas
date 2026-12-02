(function(){
  'use strict';
  if(!Promise.allSettled)Promise.allSettled=function(items){return Promise.all(Array.from(items).map(function(p){return Promise.resolve(p).then(function(value){return {status:'fulfilled',value:value};},function(reason){return {status:'rejected',reason:reason};});}));};
  if(window.AbortSignal&&!AbortSignal.timeout)AbortSignal.timeout=function(ms){var controller=new AbortController();setTimeout(function(){controller.abort();},ms);return controller.signal;};
  if(!window.matchMedia)window.matchMedia=function(query){return {matches:false,media:query,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false;}};};
  if(!Element.prototype.replaceChildren)Element.prototype.replaceChildren=function(){while(this.firstChild)this.removeChild(this.firstChild);for(var i=0;i<arguments.length;i++)this.appendChild(arguments[i]);};
  if(!window.ResizeObserver)window.ResizeObserver=function(callback){this.callback=callback;this.observe=function(){window.addEventListener('resize',callback);};this.disconnect=function(){window.removeEventListener('resize',callback);};};
  var dialogs=document.querySelectorAll('dialog');for(var i=0;i<dialogs.length;i++){if(!dialogs[i].showModal){dialogs[i].showModal=function(){this.setAttribute('open','');this.open=true;};dialogs[i].close=function(){this.removeAttribute('open');this.open=false;};}}

  // Sizes of every file the default view needs, written by the build (see src/boot-plan.js).
  var PLAN=/*SOLAR_BOOT_PLAN*/null;
  var VERSION='__SOLAR_BUILD_VERSION__';
  var STALL_MS=5000,CHOICES_MS=10000;
  var mobile=matchMedia('(max-width: 760px)').matches||Boolean(navigator.deviceMemory&&navigator.deviceMemory<=4);
  var percent=document.getElementById('boot-percent'),stage=document.getElementById('boot-stage'),recovery=document.getElementById('boot-recovery'),note=document.getElementById('boot-recovery-note');
  var rows={},rowElements=document.querySelectorAll('[data-boot-group]');for(var r=0;r<rowElements.length;r++)rows[rowElements[r].getAttribute('data-boot-group')]=rowElements[r];
  var tasks=[],byId={},profileName='',shown=0,base=0,baseDone=0,startedAt=Date.now(),lastActivity=startedAt,lastTask=null,timer=null;
  var enter=null,enterRequested=false,entered=false,finished=false,listeners=[];

  function totals(){var sum={weight:0,done:0,bytes:0,loaded:0,complete:true};for(var i=0;i<tasks.length;i++){var t=tasks[i];sum.weight+=t.weight;sum.done+=t.weight*t.fraction;sum.bytes+=t.bytes;sum.loaded+=t.bytes*t.fraction;if(t.fraction<1)sum.complete=false;}return sum;}
  // Switching profiles (for example to the compatibility view) keeps the shown value and spreads the rest over the new tasks.
  function useProfile(name){
    var plan=(PLAN&&PLAN.profiles[name])||[['bundle','program',1,0,'程序文件']],previous=byId;profileName=name;tasks=[];byId={};
    for(var i=0;i<plan.length;i++){var row=plan[i],old=previous[row[0]],task={id:row[0],group:row[1],weight:row[2],bytes:row[3],label:row[4],fraction:old?old.fraction:0,failed:old?old.failed:false};tasks.push(task);byId[task.id]=task;}
    base=shown;baseDone=totals().done;lastActivity=Date.now();schedule();
  }
  function mb(bytes){return (bytes/1048576).toFixed(1);}
  function render(){
    timer=null;var sum=totals(),rest=sum.weight-baseDone,value=sum.complete?100:Math.min(99,Math.floor(rest>0?base+(100-base)*(sum.done-baseDone)/rest:base));
    if(value>shown||!percent.firstChild){shown=Math.max(shown,value);percent.innerHTML=('00'+shown).slice(-3)+'<span>%</span>';percent.setAttribute('aria-valuenow',shown);}
    for(var group in rows){var all=true,any=false;for(var i=0;i<tasks.length;i++){if(tasks[i].group!==group)continue;if(tasks[i].fraction<1)all=false;if(tasks[i].fraction>0)any=true;}rows[group].className=all?'done':any?'active':'';}
    if(!entered){
      var current=lastTask&&lastTask.fraction<1?lastTask:null;for(var j=0;!current&&j<tasks.length;j++)if(tasks[j].fraction<1)current=tasks[j];
      stage.textContent=sum.complete?'图谱已就绪':(enterRequested&&!enter?'程序就绪后立即进入 · ':'正在载入'+current.label+' · ')+mb(sum.loaded)+' / '+mb(sum.bytes)+' MB';
    }
    for(var k=0;k<listeners.length;k++)listeners[k](shown);
    if(sum.complete&&!finished){finished=true;registerWorker();if(!entered)setTimeout(go,250);}
  }
  function schedule(){if(!timer)timer=setTimeout(render,50);}
  function report(id,fraction){var task=byId[id];if(!task||task.fraction>=1)return;fraction=Math.max(0,Math.min(1,fraction));if(fraction<=task.fraction)return;task.fraction=fraction;lastActivity=Date.now();lastTask=task;schedule();}
  function done(id,ok){var task=byId[id];if(task&&ok===false)task.failed=true;report(id,1);}
  function go(){
    if(entered)return;
    if(!enter){enterRequested=true;schedule();return;}
    entered=true;clearInterval(watchdog);recovery.hidden=true;enter();
  }
  function offer(message,bundleFailed){
    if(entered)return;recovery.hidden=false;note.textContent=message;
    document.getElementById('boot-enter').hidden=Boolean(bundleFailed);document.getElementById('boot-lite').hidden=Boolean(bundleFailed)||profileName==='lite';
  }
  // Registered once everything has arrived, so precaching re-reads files the browser already holds; p= picks the profile's file list.
  function registerWorker(){if('serviceWorker' in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('./sw.js?v='+VERSION+'&p='+profileName,{scope:'./'}).catch(function(){});}

  window.solarBoot={
    mobile:mobile,
    profile:function(){return profileName;},
    useProfile:useProfile,
    report:report,
    done:done,
    bytes:function(id){return byId[id]?byId[id].bytes:0;},
    // The scene is built and can be shown; progress may still be missing textures or catalogs.
    coreReady:function(callback){enter=callback;lastActivity=Date.now();if(enterRequested)go();},
    listen:function(callback){listeners.push(callback);},
    entered:function(){return entered;},
    percent:function(){return shown;},
    tasks:function(){return tasks.map(function(t){return {id:t.id,group:t.group,fraction:t.fraction,failed:t.failed,bytes:t.bytes};});}
  };

  document.getElementById('boot-enter').onclick=go;
  document.getElementById('boot-retry').onclick=function(){var url=new URL(location.href);url.searchParams.set('refresh',Date.now());location.replace(url.href);};
  document.getElementById('boot-lite').onclick=function(){var url=new URL(location.href);url.searchParams.set('lite','1');location.replace(url.href);};
  // Nothing new for five seconds: open with what has arrived and keep loading behind the atlas.
  var watchdog=setInterval(function(){
    var now=Date.now();
    if(enter&&now-lastActivity>=STALL_MS)go();
    else if(now-startedAt>=CHOICES_MS&&recovery.hidden)offer('加载时间较长，可以先进入，其余内容会在后台继续载入');
  },500);
  window.addEventListener('error',function(event){if(!entered&&event.message)offer('启动遇到兼容问题，可切换兼容视图');});
  window.addEventListener('unhandledrejection',function(){if(!entered)offer('资源暂未就绪，可先使用兼容视图');});

  useProfile(new URL(location.href).searchParams.get('lite')==='1'?'lite':mobile?'mobile':'desktop');
  render();

  // The program file streams so its bytes count toward the first row.
  var bundleUrl='./assets/app.bundle.js?v='+VERSION;
  function bundleFailed(){offer('程序文件未加载完成，请重试或打开文字资料版',true);}
  function inject(src){var script=document.createElement('script');script.src=src;script.async=true;script.onerror=bundleFailed;document.head.appendChild(script);}
  if(!window.fetch||!window.ReadableStream||!window.URL||!URL.createObjectURL)inject(bundleUrl);
  else fetch(bundleUrl).then(function(response){
    if(!response.ok)throw new Error('HTTP '+response.status);
    if(!response.body||!response.body.getReader)return response.blob();
    var reader=response.body.getReader(),chunks=[],received=0,size=byId.bundle?byId.bundle.bytes:0;
    function pump(){return reader.read().then(function(result){if(result.done)return new Blob(chunks,{type:'text/javascript'});chunks.push(result.value);received+=result.value.length;if(size)report('bundle',Math.min(.99,received/size));return pump();});}
    return pump();
  }).then(function(blob){report('bundle',1);inject(URL.createObjectURL(blob));},bundleFailed);
})();
