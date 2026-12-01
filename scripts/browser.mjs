import { chromium } from 'playwright';

// Browser checks run in Playwright's own Chromium with software WebGL (SOLAR_CHROME_CHANNEL=chrome uses an installed Chrome instead).
export function launchChromium(options = {}) {
  return chromium.launch({ channel: process.env.SOLAR_CHROME_CHANNEL || 'chromium', headless: true, ...options, args: ['--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(options.args || [])] });
}

// Visible text below the minimum size: Chinese under 11 px, anything else under 9 px.
export function smallText(page) {
  return page.evaluate(() => {
    const found = new Set(), walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim(), element = node.parentElement;
      if (!text || !element || element.closest('svg,script,style,noscript')) continue;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      range.selectNodeContents(node); const box = range.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.right <= 0 || box.top >= innerHeight || box.left >= innerWidth) continue;
      const size = parseFloat(getComputedStyle(element).fontSize), chinese = /[\u3400-\u9fff]/.test(text);
      if (size < (chinese ? 11 : 9)) found.add(`${element.tagName.toLowerCase()}${element.id ? '#' + element.id : ''}${typeof element.className === 'string' && element.className.trim() ? '.' + element.className.trim().split(/\s+/).join('.') : ''} ${size}px "${text.slice(0, 20)}"`);
    }
    return [...found];
  });
}

// Requests that leave the local server fail fast unless a test answers them itself, so no check depends on outside services.
export async function isolate(context, base) {
  await context.route(url => url.origin !== new URL(base).origin, route => route.abort());
  await context.route(url => url.origin === new URL(base).origin && url.pathname.startsWith('/api/'), route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '测试环境不连接外部数据服务', available: false }) }));
}
