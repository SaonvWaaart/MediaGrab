import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const U = require('../src/utils.js');
const Muxer = require('../src/mp4-muxer.js');

async function runTests() {
  console.log('=== 1. Testing utils.js ===');
  assert.equal(U.detectPlatform('https://www.bilibili.com/video/BV1GJ411x7h7'), 'bilibili');
  assert.equal(U.detectPlatform('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(U.detectPlatform('https://x.com/jack/status/20'), 'x');
  assert.equal(U.detectPlatform('https://twitter.com/jack/status/20'), 'x');
  assert.equal(U.detectPlatform('https://example.com'), null);

  assert.equal(
    U.upgradeImageUrl('https://pbs.twimg.com/media/ABC123?format=jpg&name=small', 'x'),
    'https://pbs.twimg.com/media/ABC123?format=jpg&name=orig'
  );
  assert.equal(
    U.upgradeImageUrl('https://i0.hdslb.com/bfs/archive/abc123.jpg@672w_378h_1c.webp', 'bilibili'),
    'https://i0.hdslb.com/bfs/archive/abc123.jpg'
  );
  assert.equal(
    U.upgradeImageUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', 'youtube'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg'
  );

  assert.equal(U.extractYouTubeVideoId('https://www.youtube.com/watch?v=jNQXAC9IVRw&t=5s'), 'jNQXAC9IVRw');
  assert.equal(U.extractYouTubeVideoId('https://www.youtube.com/shorts/jNQXAC9IVRw'), 'jNQXAC9IVRw');
  assert.deepEqual(U.extractBilibiliId('https://www.bilibili.com/video/BV1GJ411x7h7/'), { bvid: 'BV1GJ411x7h7' });
  assert.equal(U.extractTweetId('https://x.com/jack/status/20'), '20');
  assert.equal(U.sanitizeFilename('a<b>c:d/e\\f|g?h*i'), 'a_b_c_d_e_f_g_h_i');
  console.log('  [PASS] utils.js all assertions passed');

  console.log('\n=== 2. Testing Live Bilibili Extraction & CDN Download ===');
  const bView = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7', {
    headers: { Referer: 'https://www.bilibili.com/' },
  }).then((r) => r.json());
  assert.equal(bView.code, 0, 'Bilibili view API should return code 0');
  const cid = bView.data.cid;
  assert.ok(cid, 'Bilibili cid should exist');

  const bPlay = await fetch(
    `https://api.bilibili.com/x/player/playurl?bvid=BV1GJ411x7h7&cid=${cid}&qn=64&fnval=1&platform=html5&high_quality=1`,
    { headers: { Referer: 'https://www.bilibili.com/' } }
  ).then((r) => r.json());
  assert.equal(bPlay.code, 0, 'Bilibili playurl should return code 0');
  const bUrl = bPlay.data.durl[0].url;
  const bHead = await fetch(bUrl, {
    headers: { Referer: 'https://www.bilibili.com/', Range: 'bytes=0-2047' },
  });
  assert.equal(bHead.status, 206, 'Bilibili CDN should return HTTP 206 with Referer');
  const bBytes = new Uint8Array(await bHead.arrayBuffer());
  const bMagic = String.fromCharCode(bBytes[4], bBytes[5], bBytes[6], bBytes[7]);
  assert.equal(bMagic, 'ftyp', 'Bilibili downloaded stream should start with valid MP4 ftyp box');
  console.log(`  [PASS] Bilibili live MP4 verified (title="${bView.data.title}", magic="${bMagic}", size=${U.formatBytes(bPlay.data.durl[0].size)})`);

  console.log('\n=== 3. Testing Live YouTube Extraction + Real Full fMP4 Muxing ===');
  // Use "Me at the zoo" (jNQXAC9IVRw, 19s) for full end-to-end real download & muxing
  const ytRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      context: { client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 30, hl: 'en', gl: 'US' } },
      videoId: 'jNQXAC9IVRw',
    }),
  }).then((r) => r.json());
  assert.equal(ytRes.playabilityStatus.status, 'OK', 'YouTube Innertube ANDROID status should be OK');
  const afmts = ytRes.streamingData.adaptiveFormats.filter((f) => f.url);
  const vFmt = afmts.find((f) => f.mimeType.startsWith('video/mp4'));
  const aFmt = afmts.find((f) => f.mimeType.startsWith('audio/mp4'));
  assert.ok(vFmt && aFmt, 'YouTube should provide direct adaptive video/mp4 and audio/mp4');

  const [vBuf, aBuf] = await Promise.all([
    fetch(vFmt.url).then((r) => {
      assert.equal(r.status, 200);
      return r.arrayBuffer();
    }),
    fetch(aFmt.url).then((r) => {
      assert.equal(r.status, 200);
      return r.arrayBuffer();
    }),
  ]);
  const vBytes = new Uint8Array(vBuf);
  const aBytes = new Uint8Array(aBuf);
  console.log(`  Downloaded real YT streams: video=${U.formatBytes(vBytes.length)}, audio=${U.formatBytes(aBytes.length)}`);

  const muxed = Muxer.muxFragmentedMp4(vBytes, aBytes);
  const topBoxes = Muxer.parseBoxes(muxed);
  const boxTypes = topBoxes.map((b) => b.type);
  assert.equal(boxTypes[0], 'ftyp', 'Muxed MP4 must start with ftyp');
  assert.equal(boxTypes[1], 'moov', 'Muxed MP4 second box must be moov');

  const moovBox = topBoxes[1];
  const moovChildren = Muxer.parseBoxes(muxed, moovBox.dataStart, moovBox.end);
  const traks = moovChildren.filter((b) => b.type === 'trak');
  assert.equal(traks.length, 2, 'Muxed MP4 moov must contain exactly 2 trak boxes (video + audio)');

  const mvex = moovChildren.find((b) => b.type === 'mvex');
  assert.ok(mvex, 'Muxed MP4 moov must contain mvex');
  const mvexChildren = Muxer.parseBoxes(muxed, mvex.dataStart, mvex.end);
  const trexes = mvexChildren.filter((b) => b.type === 'trex');
  assert.equal(trexes.length, 2, 'Muxed MP4 mvex must contain 2 trex boxes');

  const moofs = topBoxes.filter((b) => b.type === 'moof');
  const mdats = topBoxes.filter((b) => b.type === 'mdat');
  assert.ok(moofs.length >= 2 && moofs.length === mdats.length, 'Muxed MP4 must contain paired moof+mdat boxes');
  console.log(`  [PASS] YouTube real fMP4 muxed cleanly! Output=${U.formatBytes(muxed.length)}, tracks=2, fragments=${moofs.length}`);

  console.log('\n=== 4. Testing Live X Syndication API ===');
  const tweetId = '20';
  const token = ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const xRes = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=${token}`);
  assert.equal(xRes.status, 200, 'X syndication endpoint should return 200');
  const xData = await xRes.json();
  assert.equal(xData.id_str, '20');
  console.log(`  [PASS] X syndication live verified (tweet #20: "${xData.text}")`);

  console.log('\nALL LIVE & UNIT TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
