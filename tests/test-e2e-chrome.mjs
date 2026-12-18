// End-to-end test in real Chrome with MediaGrab extension loaded via CDP (zero external dependencies)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EXT_DIR = path.resolve(import.meta.dirname, '..');
const PORT = 9333;
const USER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mediagrab-chrome-test-'));

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

async function waitForCDP(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) return await res.json();
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Timed out waiting for Chrome CDP');
}

async function main() {
  console.log('Launching real Chrome with extension:', EXT_DIR);
  const chrome = spawn(
    CHROME_PATH,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${USER_DATA_DIR}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,860',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  try {
    await waitForCDP(PORT);
    // Load unpacked extension via official Chrome 137+ CDP Extensions.loadUnpacked
    const versionInfo = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json());
    const browserCdp = new CDPClient(versionInfo.webSocketDebuggerUrl);
    await browserCdp.connect();
    const loaded = await browserCdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    console.log(`  [PASS] Loaded unpacked extension via CDP! ID=${loaded.id}`);
    browserCdp.close();

    // Give extension service worker a moment to initialize
    await new Promise((r) => setTimeout(r, 2000));

    let targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const swTarget = targets.find((t) => t.type === 'service_worker' && t.url.includes('src/background.js'));
    assert.ok(swTarget, 'Extension service worker (src/background.js) must be running!');
    const extId = loaded.id;
    console.log(`  [PASS] Service Worker active! URL=${swTarget.url}`);

    // 1. Verify DNR rules & background resolver inside real Chrome Service Worker
    const sw = new CDPClient(swTarget.webSocketDebuggerUrl);
    await sw.connect();
    const dnrRules = await sw.eval('chrome.declarativeNetRequest.getDynamicRules()');
    assert.ok(dnrRules.length >= 8, 'DNR rules (1001..1008) should be registered');
    console.log(`  [PASS] DNR rules active: ${dnrRules.map((r) => r.id).join(', ')}`);

    // Verify background resolveYouTube & resolveBilibili & resolveX inside real MV3 Service Worker
    const ytResolved = await sw.eval(`resolveYouTube({ videoId: 'jNQXAC9IVRw' })`);
    assert.equal(ytResolved.platform, 'youtube');
    assert.ok(ytResolved.items.length >= 3, 'YouTube should return multiple download options');
    console.log(`  [PASS] SW resolveYouTube: "${ytResolved.title}" -> ${ytResolved.items.length} options (${ytResolved.items.map((i) => i.badge).join(', ')})`);

    const biliResolved = await sw.eval(`resolveBilibili({ bvid: 'BV1GJ411x7h7' })`);
    assert.equal(biliResolved.platform, 'bilibili');
    assert.ok(biliResolved.items.length >= 2, 'Bilibili should return MP4 + cover options');
    console.log(`  [PASS] SW resolveBilibili: "${biliResolved.title}" -> ${biliResolved.items.length} options (${biliResolved.items.map((i) => i.badge).join(', ')})`);

    // Verify X video resolution (1080p/720p/360p MP4) AND verify actual video.twimg.com MP4 bytes!
    const xResolved = await sw.eval(`resolveX({ tweetId: '1845442658397049011' })`);
    assert.equal(xResolved.platform, 'x');
    const xVideos = xResolved.items.filter((i) => i.kind === 'video');
    assert.ok(xVideos.length >= 2, 'X should return multiple MP4 video resolutions');
    console.log(`  [PASS] SW resolveX: "${xResolved.title}" -> ${xVideos.length} video variants (${xVideos.map((i) => i.label).join(', ')})`);
    const xHead = await fetch(xVideos[0].url, { headers: { Range: 'bytes=0-1023' } });
    assert.equal(xHead.status, 206, 'X video MP4 URL should return HTTP 206');
    const xBuf = new Uint8Array(await xHead.arrayBuffer());
    const xMagic = String.fromCharCode(xBuf[4], xBuf[5], xBuf[6], xBuf[7]);
    assert.equal(xMagic, 'ftyp', 'X video stream should start with valid MP4 ftyp header');
    console.log(`  [PASS] X 1080p MP4 stream verified live! (HTTP 206, magic="${xMagic}", ${xHead.headers.get('content-range')})`);
    sw.close();

    // 2. Open extension popup and verify it renders cleanly
    const popupTarget = await fetch(
      `http://127.0.0.1:${PORT}/json/new?chrome-extension://${extId}/popup/popup.html`,
      { method: 'PUT' }
    ).then((r) => r.json());
    const popupCdp = new CDPClient(popupTarget.webSocketDebuggerUrl);
    await popupCdp.connect();
    await new Promise((r) => setTimeout(r, 800));
    const popupTitle = await popupCdp.eval('document.querySelector("h1")?.textContent');
    assert.equal(popupTitle, 'MediaGrab', 'Popup should render MediaGrab heading');
    console.log('  [PASS] Extension popup rendered cleanly');
    popupCdp.close();

    // 3. Navigate to real YouTube watch page & test right-click menu injection + Shadow DOM popover
    const ytTarget = await fetch(
      `http://127.0.0.1:${PORT}/json/new?https://www.youtube.com/watch?v=jNQXAC9IVRw`,
      { method: 'PUT' }
    ).then((r) => r.json());
    const ytCdp = new CDPClient(ytTarget.webSocketDebuggerUrl);
    await ytCdp.connect();
    await new Promise((r) => setTimeout(r, 5000));

    // Dispatch contextmenu on the YouTube video element and check injected menu item
    const ytMenuResult = await ytCdp.eval(`
      (async () => {
        let video = null;
        for (let i = 0; i < 30; i++) {
          video = document.querySelector('video.html5-main-video') || document.querySelector('video');
          if (video) break;
          await new Promise(r => setTimeout(r, 400));
        }
        if (!video) return { ok: false, reason: 'no video element' };
        const rect = video.getBoundingClientRect();
        video.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, button: 2, buttons: 2,
          clientX: rect.left + 80, clientY: rect.top + 80
        }));
        await new Promise(r => setTimeout(r, 350));
        const injected = document.querySelector('.ytp-contextmenu [data-mediagrab="1"]');
        if (!injected) return { ok: false, reason: 'injected menu item not found' };
        const label = injected.querySelector('.ytp-menuitem-label')?.textContent?.trim();
        injected.click();
        await new Promise(r => setTimeout(r, 2500));
        const host = document.getElementById('mediagrab-shadow-host');
        const items = host?.shadowRoot?.querySelectorAll('.mg-item') || [];
        const labels = [...items].map(el => el.querySelector('.mg-item-label')?.textContent);
        // Actually click the first HD MP4 merge item and wait for bottom-right dock completion!
        if (items.length > 0) items[0].click();
        let dockStatus = null, errText = null;
        for (let i = 0; i < 35; i++) {
          await new Promise(r => setTimeout(r, 400));
          const err = host?.shadowRoot?.querySelector('.mg-dock .mg-card-err .mg-card-status');
          if (err) { errText = err.textContent; break; }
          const okStatuses = [...(host?.shadowRoot?.querySelectorAll('.mg-dock .mg-card-ok .mg-card-status') || [])].map(e => e.textContent);
          const saved = okStatuses.find(t => t && t.includes('已保存'));
          if (saved) { dockStatus = saved; break; }
        }
        return { ok: true, label, optionCount: items.length, labels, dockStatus, errText };
      })()
    `);
    console.log('  YouTube E2E result:', ytMenuResult);
    assert.equal(ytMenuResult.ok, true, `YouTube E2E failed: ${ytMenuResult.reason}`);
    assert.equal(ytMenuResult.label, '下载媒体', 'Injected YouTube menu item should say 下载媒体');
    assert.ok(ytMenuResult.optionCount >= 2, 'Clicking 下载媒体 should display download options in Shadow DOM');
    assert.equal(ytMenuResult.errText, null, `YouTube download should not error: ${ytMenuResult.errText}`);
    assert.ok(ytMenuResult.dockStatus && ytMenuResult.dockStatus.includes('已保存'), `Expected bottom-right dock save status, got: ${ytMenuResult.dockStatus}`);
    console.log(`  [PASS] YouTube offscreen download + bottom-right dock verified! (${ytMenuResult.dockStatus})`);
    ytCdp.close();

    console.log('\nALL CHROME E2E TESTS PASSED!');
  } finally {
    chrome.kill();
    await new Promise((r) => setTimeout(r, 800));
    try {
      fs.rmSync(USER_DATA_DIR, { recursive: true, force: true });
    } catch (_) {}
  }
}

main().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
