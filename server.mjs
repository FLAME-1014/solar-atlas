import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.dirname(fileURLToPath(import.meta.url));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest':'application/manifest+json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg':'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.bin':'application/octet-stream' };
const cache = new Map();
const runtimeVersion=process.env.SOLAR_CACHE_VERSION||Date.now().toString(36);

// The dev server and the Pages build publish the same way: versioned entry files and the boot size table.
export function publishPage(html,version){
  return html.replace(/href="\.\/styles\.css(?:\?v=[^"]*)?"/,`href="./styles.css?v=${version}"`).replace(/src="\.\/bootstrap\.js(?:\?v=[^"]*)?"/,`src="./bootstrap.js?v=${version}"`);
}
export function publishScript(source,version,plan){
  return source.replaceAll('__SOLAR_BUILD_VERSION__',version).replace('/*SOLAR_BOOT_PLAN*/null',plan);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    try {
      const url = new URL(req.url, 'http://localhost');
      if (['/api/weather','/api/solar-wind','/api/dsn'].includes(url.pathname)) {
        const solar = url.pathname === '/api/solar-wind';
        const dsn=url.pathname==='/api/dsn';
        const lat = Math.max(-90, Math.min(90, Number(url.searchParams.get('lat') ?? 26.1)));
        const lon = Math.max(-180, Math.min(180, Number(url.searchParams.get('lon') ?? 119.0)));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) { res.writeHead(400); res.end('{}'); return; }
        const remote = dsn?'https://eyes.nasa.gov/dsn/data/dsn.xml':solar
          ? 'https://services.swpc.noaa.gov/products/solar-wind/plasma-2-hour.json'
          : `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=UTC`;
        let item = cache.get(remote);
        if (!item || Date.now() - item.time > (dsn?5000:300000)) {
          const response = await fetch(remote, { signal: AbortSignal.timeout(10000) });
          if (!response.ok) throw new Error(`Upstream ${response.status}`);
          item = { time: Date.now(), data: dsn?await response.text():await response.json() };
          cache.set(remote, item);
        }
        res.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ fetchedAt: new Date(item.time).toISOString(), source: dsn?'NASA DSN Now':solar ? 'NOAA SWPC' : 'Open-Meteo', data: item.data }));
        return;
      }
      const requested = decodeURIComponent(url.pathname);
      let target = path.resolve(root, `.${requested}`);
      const within = p => p === root || p.startsWith(root + path.sep);
      if (!within(target)) { res.writeHead(403); res.end(); return; }
      const stat = await fs.stat(target);
      if (stat.isDirectory()) target = path.join(target, 'index.html');
      target = await fs.realpath(target);
      if (!within(target)) { res.writeHead(403); res.end(); return; }
      let data = await fs.readFile(target);
      if(target===path.join(root,'index.html'))data=Buffer.from(publishPage(data.toString('utf8'),runtimeVersion));
      if(target===path.join(root,'bootstrap.js')||target===path.join(root,'sw.js'))data=Buffer.from(publishScript(data.toString('utf8'),runtimeVersion,await fs.readFile(path.join(root,'assets/boot-plan.json'),'utf8')));
      res.writeHead(200, { 'Content-Type': mime[path.extname(target)] || 'application/octet-stream', 'Cache-Control': target.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=86400' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) {
      const api = req.url.startsWith('/api/');
      res.writeHead(api ? 503 : error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': mime['.json'] });
      res.end(JSON.stringify({ error: api ? '当前数据服务不可用，请稍后重试。' : 'File not found', available: false }));
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.SOLAR_PORT || 4208);
  const server = createServer();
  server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is occupied. Set SOLAR_PORT to another port.` : error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`Solar Atlas: http://127.0.0.1:${port}/`));
}
