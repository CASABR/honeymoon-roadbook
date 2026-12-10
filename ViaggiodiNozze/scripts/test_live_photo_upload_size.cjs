const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { chromium } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const code = ts.transpileModule(fs.readFileSync(path.join(root, 'src/utils/livePhotoImage.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto('http://synthetic-live-compression.test/');
    const result = await page.evaluate(async code => {
      const exports = {};
      const dataUrlToBlob = source => {
        const [header, encoded] = source.split(',');
        return new Blob([Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))], { type: header.split(';')[0].slice(5) });
      };
      new Function('exports', 'require', code)(exports, () => ({ dataUrlToBlob }));
      const canvas = document.createElement('canvas');
      canvas.width = 2240; canvas.height = 1568;
      const ctx = canvas.getContext('2d');
      const pixels = ctx.createImageData(canvas.width, canvas.height);
      let seed = 420;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels.data[i] = seed >>> 24; pixels.data[i + 1] = (seed >>> 16) & 255;
        pixels.data[i + 2] = (seed >>> 8) & 255; pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      const raw = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const normalized = await exports.compressLivePhotoToDataUrl(raw);
      const legacy = await exports.compressLivePhoto(normalized);
      const { full: wire, packet } = await exports.prepareLivePhotoUpload(normalized);
      const dimensions = async blob => {
        const url = URL.createObjectURL(blob);
        try {
          const image = new Image(); image.src = url; await image.decode();
          return [image.naturalWidth, image.naturalHeight];
        } finally { URL.revokeObjectURL(url); }
      };
      const body = await packet?.arrayBuffer();
      const fullBytes = body && new DataView(body).getUint32(0);
      const preview = body && new Blob([body.slice(4+fullBytes)], { type:'image/jpeg' });
      return { previewBytes: preview?.size, previewDimensions: preview && await dimensions(preview),
        packetBytes: packet?.size, prefixedLength: fullBytes, before: legacy.size, after: wire.size, type: wire.type, dims: await dimensions(wire),
        equivalentIdentity: normalized === await exports.compressLivePhotoToDataUrl(raw) };
    }, code);
    assert.equal(result.type, 'image/jpeg');
    assert.ok(result.after <= 307200 && result.after < result.before);
    assert.ok(Math.max(...result.dims) <= 1440);
    assert.ok(Math.abs(result.dims[1] / result.dims[0] - 0.7) < 0.003);
    assert.ok(result.previewBytes > 0 && result.previewBytes <= 61440 && result.previewBytes < result.after * .7);
    assert.ok(Math.max(...result.previewDimensions) <= 720);
    assert.equal(result.prefixedLength, result.after);
    assert.equal(result.packetBytes, 4 + result.after + result.previewBytes);
    assert.equal(result.equivalentIdentity, true, 'Published transport optimization does not change the normalized photo identity');
    console.log(`PASS: synthetic textured photo ${result.before} → ${result.after} bytes, ${result.dims.join('×')}, preview ${result.previewBytes} bytes, same staged identity`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
