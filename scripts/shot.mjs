// 用 CDP 驱动 headless Chrome 截图（Node 24 内置 fetch/WebSocket，无外部依赖）
// 用法: node scripts/shot.mjs <url> <out.png> [waitMs] [clickSelectors] [scrollText] [scrollAfterText]
//   clickSelectors: 多步点击，'|' 分隔，每步按包含文本的 button/a 匹配（点击前自动滚动到可见）
//   scrollText: 截图前把包含该文本的元素滚动到视口中央
//   scrollAfterText: 点击完成后、截图前滚动（用于点击后才出现的区块）
import { spawn } from 'node:child_process';

const [url, out, waitMs = '5000', clickSels = '', scrollText = '', scrollAfterText = ''] = process.argv.slice(2);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const chrome = spawn(CHROME, [
  '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=9333', '--window-size=1600,1000', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let ws;
try {
  // 等调试端口就绪
  let targets = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch('http://127.0.0.1:9333/json/list');
      targets = await r.json();
      if (targets?.length) break;
    } catch { /* 未就绪 */ }
    await sleep(250);
  }
  if (!targets?.length) throw new Error('调试端口未就绪');
  const page = targets.find(t => t.type === 'page') ?? targets[0];

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let idc = 0;
  const pend = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++idc;
    pend.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await sleep(parseInt(waitMs, 10));
  // 支持主题预设：WMC_THEME=dark|light 时写入 localStorage 并刷新（首帧防闪烁脚本会读取）
  if (process.env.WMC_THEME) {
    await send('Runtime.evaluate', {
      expression: `localStorage.setItem('wmc-theme', ${JSON.stringify(process.env.WMC_THEME)}); document.documentElement.setAttribute('data-theme', ${JSON.stringify(process.env.WMC_THEME)}); location.reload();`,
    });
    await sleep(3000);
  }
  const scrollTo = async (text) => {
    await send('Runtime.evaluate', {
      expression: `(() => { const els=[...document.querySelectorAll('h1,h2,h3,h4,h5,span,label,div')].filter(e=>e.textContent.includes(${JSON.stringify(text)})); if(!els.length) return 'NOT_FOUND'; els.sort((a,b)=>a.textContent.length-b.textContent.length); els[0].scrollIntoView({block:'center'}); return 'SCROLLED'; })()`,
      returnByValue: true,
    });
    await sleep(600);
  };
  if (scrollText) await scrollTo(scrollText);
  for (const sel of clickSels.split('|').filter(Boolean)) {
    // fill=<文本>：向一句话需求录入框（textarea.bd-nl-box）填入文本（React 兼容的原生 setter + input 事件）
    if (sel.startsWith('fill=')) {
      const fillText = sel.slice(5);
      const r = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector('textarea.bd-nl-box') || document.querySelector('textarea'); if(!el) return 'NOT_FOUND'; const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(fillText)}); el.dispatchEvent(new Event('input', { bubbles: true })); return 'FILLED'; })()`,
        returnByValue: true,
      });
      console.log(`  fill[${fillText.slice(0, 24)}…] -> ${r.result?.result?.value ?? '?'}`);
      await sleep(500);
      continue;
    }
    // d=<文本>：点击包含该文本的 div（用于卡片等非按钮元素，取文本最短者即最内层）
    if (sel.startsWith('d=')) {
      const text = sel.slice(2);
      const r = await send('Runtime.evaluate', {
        expression: `(() => { const els=[...document.querySelectorAll('div')].filter(e=>e.textContent.includes(${JSON.stringify(text)})); if(!els.length) return 'NOT_FOUND'; els.sort((a,b)=>a.textContent.length-b.textContent.length); els[0].scrollIntoView({block:'center'}); els[0].click(); return 'CLICKED'; })()`,
        returnByValue: true,
      });
      console.log(`  div[${text.slice(0, 24)}] -> ${r.result?.result?.value ?? '?'}`);
      await sleep(1800);
      continue;
    }
    // sel=<CSS选择器>：直接按选择器点击（用于无文本按钮，如发送）
    if (sel.startsWith('sel=')) {
      const q = sel.slice(4);
      const r = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(q)}); if(!el) return 'NOT_FOUND'; el.scrollIntoView({block:'center'}); el.click(); return 'CLICKED'; })()`,
        returnByValue: true,
      });
      console.log(`  sel[${q}] -> ${r.result?.result?.value ?? '?'}`);
      await sleep(1800);
      continue;
    }
    const text = sel.startsWith('text=') ? sel.slice(5) : sel;
    await scrollTo(text);
    const r = await send('Runtime.evaluate', {
      expression: `(() => { const els=[...document.querySelectorAll('button,a')]; const el=els.find(e=>e.closest('.modal,.modal-mask')&&e.textContent.includes(${JSON.stringify(text)}))||els.find(e=>e.textContent.includes(${JSON.stringify(text)})); if(!el) return 'NOT_FOUND'; el.click(); return 'CLICKED'; })()`,
      returnByValue: true,
    });
    console.log(`  click[${text}] -> ${r.result?.result?.value ?? '?'}`);
    await sleep(1800);
  }
  if (scrollAfterText) await scrollTo(scrollAfterText);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`saved ${out}`);
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  chrome.kill('SIGKILL');
}
