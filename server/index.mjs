import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT || 4178);
const HMAC_SECRET = process.env.PAYWALL_HMAC_SECRET || 'payperproof-dev-secret-2026';
const ALIPAY_MODE = process.env.ALIPAY_AIPAY_MODE === 'live' && process.env.ALIPAY_AIPAY_APP_ID ? 'live' : 'sandbox';

const orders = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

export function signOrder(orderId, skuId, amountYuan, fingerprint) {
  return crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(`${orderId}|${skuId}|${Number(amountYuan).toFixed(2)}|${fingerprint}`)
    .digest('hex')
    .slice(0, 24);
}

export function verifyOrderSignature(order, token) {
  if (!order || !token) return false;
  const expected = signOrder(order.orderId, order.skuId, order.amountYuan, order.deliverableFingerprint);
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(token).padEnd(expected.length).slice(0, expected.length))) && expected === token;
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

export function createPayPerProofServer() {
  return http.createServer(async (req, res) => {
    const [urlPath, queryString] = (req.url || '/').split('?');
    const query = new URLSearchParams(queryString || '');

    if (urlPath === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        app: 'pay-per-proof',
        alipayMode: ALIPAY_MODE,
        sdkHint: 'npx -y @alipay/alipay-aipay@latest install',
        activeOrders: orders.size,
      });
      return;
    }

    if (urlPath === '/api/orders' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req));
        const orderId = `PPP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const skuId = String(body.skuId || 'contract_audit');
        const skuName = String(body.skuName || '微交付服务');
        const amountYuan = Math.max(0.01, Number(body.amountYuan || 0.01));
        const channel = body.channel === 'agent_pay' ? 'agent_pay' : 'vibe_pay';
        const deliverableFingerprint = String(body.deliverableFingerprint || 'FP-UNKNOWN');
        const hmacToken = signOrder(orderId, skuId, amountYuan, deliverableFingerprint);

        const order = {
          orderId,
          skuId,
          skuName,
          amountYuan: Number(amountYuan.toFixed(2)),
          channel,
          status: 'QR_ISSUED',
          createdAt: new Date().toISOString(),
          hmacToken,
          deliverableFingerprint,
          qrPayload: `alipay://platformapi/startapp?appId=20000067&url=payperproof:${orderId}:CNY:${amountYuan.toFixed(2)}`,
        };
        orders.set(orderId, order);
        sendJson(res, 201, { order, alipayMode: ALIPAY_MODE });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid order request' });
      }
      return;
    }

    // Alipay async webhook / sandbox settlement endpoint (verifies HMAC token before marking PAID_VERIFIED)
    if (urlPath === '/api/webhook/alipay' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req));
        const order = orders.get(body.orderId);
        if (!order) {
          sendJson(res, 404, { error: '订单不存在' });
          return;
        }
        if (!verifyOrderSignature(order, body.hmacToken)) {
          sendJson(res, 403, { error: '403 验签失败：检测到伪造回调签名，拒绝放行履约！' });
          return;
        }
        order.status = 'DELIVERED';
        order.paidAt = new Date().toISOString();
        order.deliveredAt = order.paidAt;
        order.alipayTradeNo = `20261127220014${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        sendJson(res, 200, { ok: true, order });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Webhook error' });
      }
      return;
    }

    // Strict paywall verification endpoint: returns 403 if unpaid or tampered!
    const deliverMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/deliver$/);
    if (deliverMatch && req.method === 'GET') {
      const orderId = decodeURIComponent(deliverMatch[1]);
      const token = query.get('token') || '';
      const order = orders.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }
      if (order.status !== 'DELIVERED' && order.status !== 'PAID_VERIFIED') {
        sendJson(res, 403, { error: '403 支付门禁拦截：该订单尚未完成支付宝收款验签，禁止越权获取完整交付物！' });
        return;
      }
      if (!verifyOrderSignature(order, token)) {
        sendJson(res, 403, { error: '403 令牌篡改拦截：订单 HMAC 签名无效！' });
        return;
      }
      sendJson(res, 200, { unlocked: true, order });
      return;
    }

    if (urlPath === '/api/orders' && req.method === 'GET') {
      sendJson(res, 200, { orders: Array.from(orders.values()).reverse().slice(0, 30) });
      return;
    }

    // Static bundle hosting
    const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(DIST_DIR, safePath === '/' ? 'index.html' : safePath);
    if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      sendJson(res, 404, { error: 'Frontend dist not built yet' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createPayPerProofServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[pay-per-proof] listening on http://127.0.0.1:${PORT} (Alipay mode: ${ALIPAY_MODE})`);
  });
}
