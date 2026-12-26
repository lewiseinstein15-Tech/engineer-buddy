// One bounded live multimodal probe; uses an in-memory generated PNG and never
// falls back to a text-only gateway. A refusal/timeout is recorded honestly.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { loadConfig } from '../src/config.js';
import { buildGateways, GatewayRouter } from '../src/brain/router.js';
import '../src/brain/index.js';
function chunk(type, data) {
  const t = Buffer.from(type); let crc = 0xffffffff;
  for (const b of Buffer.concat([t, data])) { crc ^= b; for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  const len = Buffer.alloc(4), check = Buffer.alloc(4); len.writeUInt32BE(data.length); check.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, t, data, check]);
}
const width = 32, height = 32, header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
const rows = Buffer.alloc((1 + width * 3) * height);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (1 + width * 3) + 1 + x * 3] = 255;
const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
const cfg = loadConfig({}); cfg.timeouts = { ...cfg.timeouts, chatMs: 12000, firstPayloadMs: 8000, httpMs: 8000 };
const gateways = buildGateways(cfg); const router = new GatewayRouter(gateways, { gatewayOrder: cfg.gatewayOrder, maxRoundTrips: 1 });
const started = Date.now(); let report;
try {
  const out = await router.chat([{ role: 'user', content: [{ type: 'text', text: 'What is the dominant color of this image? Reply with one color word.' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } }] }], { requireVision: true, maxTokens: 50, timeoutMs: 12000 });
  report = { status: /\bred\b/i.test(out.text || '') ? 'pass' : 'fail', response: String(out.text || '').slice(0, 300), gateway: out.gateway, model: out.model, usage: out.usage || null, durationMs: Date.now() - started, declaredVision: true };
} catch (e) { report = { status: 'unavailable', error: String(e.message || e).slice(0, 600), durationMs: Date.now() - started }; }
report.at = new Date().toISOString(); report.note = 'One generated solid-red image; one live sample; gateway vision declaration is not a proof of every model capability.';
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
