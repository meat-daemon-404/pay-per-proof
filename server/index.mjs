import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlipaySdk } from 'alipay-sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(PROJECT_ROOT, 'dist');
const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const SANDBOX_CONFIG_FILE = path.join(PROJECT_ROOT, '.alipay-sandbox.json');

const PORT = Number(process.env.PORT || 4178);
const HMAC_SECRET = process.env.PAYWALL_HMAC_SECRET || 'payperproof-dev-secret-2026';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function normalizeAmountText(value) {
  if (value == null) return null;
  const text = String(value).trim();
  const match = text.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  return `${BigInt(match[1]).toString()}.${(match[2] || '').padEnd(2, '0')}`;
}

function loadAlipayConfig() {
  const requestedMode = (process.env.ALIPAY_AIPAY_MODE || '').trim().toLowerCase();
  const envAppId = (process.env.ALIPAY_APP_ID || process.env.ALIPAY_AIPAY_APP_ID || '').trim();
  const envPrivateKey = (process.env.ALIPAY_PRIVATE_KEY || '').trim();
  const envPublicKey = (process.env.ALIPAY_PUBLIC_KEY || '').trim();
  const envNotifyUrl = (process.env.ALIPAY_NOTIFY_URL || process.env.ALIPAY_AIPAY_NOTIFY_URL || '').trim();
  const envSellerId = (process.env.ALIPAY_SELLER_ID || '').trim();
  const envSellerEmail = (process.env.ALIPAY_SELLER_EMAIL || '').trim();
  const envPublicBaseUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');

  // Live production mode requires full RSA2 production credentials (PKCS#1 private key for Node.js)
  if (requestedMode === 'live' && envAppId && envPrivateKey && envPublicKey) {
    return {
      mode: 'live',
      appId: envAppId,
      privateKey: envPrivateKey,
      alipayPublicKey: envPublicKey,
      gateway: (process.env.ALIPAY_GATEWAY || 'https://openapi.alipay.com/gateway.do').trim(),
      notifyUrl: envNotifyUrl,
      sellerId: envSellerId,
      sellerEmail: envSellerEmail,
      publicBaseUrl: envPublicBaseUrl,
    };
  }

  // Official Alipay sandbox via env vars or project-root .alipay-sandbox.json (Node.js uses appPrivatePkcsKey)
  if (requestedMode === 'alipay_sandbox' && envAppId && envPrivateKey && envPublicKey) {
    return {
      mode: 'alipay_sandbox',
      appId: envAppId,
      privateKey: envPrivateKey,
      alipayPublicKey: envPublicKey,
      gateway: (process.env.ALIPAY_GATEWAY || 'https://openapi-sandbox.dl.alipaydev.com/gateway.do').trim(),
      notifyUrl: envNotifyUrl,
      sellerId: envSellerId,
      sellerEmail: envSellerEmail,
      publicBaseUrl: envPublicBaseUrl,
    };
  }

  if (fs.existsSync(SANDBOX_CONFIG_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(SANDBOX_CONFIG_FILE, 'utf-8'));
      const appEntry = Array.isArray(raw.appIds) && raw.appIds.length > 0 ? raw.appIds[0] : raw;
      const appId = String(appEntry.appId || appEntry.app_id || '').trim();
      // Per official alipay-sdk-reminder.md: Node.js MUST use PKCS#1 (appPrivatePkcsKey), raw without PEM wrappers
      const privateKey = String(appEntry.appPrivatePkcsKey || '').trim();
      const alipayPublicKey = String(appEntry.alipayPublicKey || appEntry.alipay_public_key || '').trim();
      if (appId && privateKey && alipayPublicKey) {
        return {
          mode: 'alipay_sandbox',
          appId,
          privateKey,
          alipayPublicKey,
          gateway: String(raw.gateway || 'https://openapi-sandbox.dl.alipaydev.com/gateway.do').trim(),
          notifyUrl: envNotifyUrl,
          sellerId: String(appEntry.pid || raw.sandboxAccounts?.partner?.merchantId || envSellerId || '').trim(),
          sellerEmail: String(raw.sandboxAccounts?.partner?.email || envSellerEmail || '').trim(),
          publicBaseUrl: envPublicBaseUrl,
        };
      }
    } catch {
      // Fall back to demo mode if sandbox config is unreadable
    }
  }

  return {
    mode: 'demo',
    appId: '',
    privateKey: '',
    alipayPublicKey: '',
    gateway: '',
    notifyUrl: envNotifyUrl,
    sellerId: envSellerId,
    sellerEmail: envSellerEmail,
    publicBaseUrl: envPublicBaseUrl,
  };
}

function createOrderStore(persistToDisk) {
  const orders = new Map();
  const processedNotifyIds = new Set();

  if (persistToDisk && fs.existsSync(ORDERS_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf-8'));
      if (Array.isArray(parsed.orders)) {
        for (const item of parsed.orders) {
          if (item?.orderId) orders.set(item.orderId, item);
        }
      }
      if (Array.isArray(parsed.notifyIds)) {
        for (const id of parsed.notifyIds) processedNotifyIds.add(id);
      }
    } catch {
      // Ignore corrupt cache and start clean
    }
  }

  function flush() {
    if (!persistToDisk) return;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload = JSON.stringify(
        {
          orders: Array.from(orders.values()).slice(-200),
          notifyIds: Array.from(processedNotifyIds).slice(-500),
        },
        null,
        2,
      );
      fs.writeFileSync(ORDERS_FILE, payload, 'utf-8');
    } catch {
      // Non-fatal in read-only containers
    }
  }

  return {
    get(orderId) {
      return orders.get(orderId);
    },
    set(orderId, order) {
      orders.set(orderId, order);
      flush();
    },
    list(limit = 30) {
      return Array.from(orders.values()).reverse().slice(0, limit);
    },
    size() {
      return orders.size;
    },
    hasNotifyId(notifyId) {
      return Boolean(notifyId && processedNotifyIds.has(notifyId));
    },
    recordNotifyId(notifyId) {
      if (!notifyId) return;
      processedNotifyIds.add(notifyId);
      flush();
    },
  };
}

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
  return (
    crypto.timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(String(token).padEnd(expected.length).slice(0, expected.length)),
    ) && expected === token
  );
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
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

function resolveRequestOrigin(req, publicBaseUrl) {
  if (publicBaseUrl) return publicBaseUrl;
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = protoHeader || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}`;
}

export function createPayPerProofServer(options = {}) {
  const persistToDisk = options.persistToDisk ?? process.env.NODE_ENV !== 'test';
  const store = createOrderStore(persistToDisk);
  const alipayConfig = loadAlipayConfig();

  let alipaySdk = null;
  if (alipayConfig.mode === 'live' || alipayConfig.mode === 'alipay_sandbox') {
    alipaySdk = new AlipaySdk({
      appId: alipayConfig.appId,
      privateKey: alipayConfig.privateKey,
      alipayPublicKey: alipayConfig.alipayPublicKey,
      gateway: alipayConfig.gateway,
      signType: 'RSA2',
      keyType: 'PKCS1',
    });
  }

  return http.createServer(async (req, res) => {
    const [urlPath, queryString] = (req.url || '/').split('?');
    const query = new URLSearchParams(queryString || '');

    if (urlPath === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        app: 'pay-per-proof',
        alipayMode: alipayConfig.mode,
        alipaySdkLoaded: Boolean(alipaySdk),
        gateway: alipayConfig.gateway || null,
        sdkHint: 'npx -y @alipay/alipay-aipay@latest install',
        activeOrders: store.size(),
      });
      return;
    }

    // Create order + generate official Alipay pageExec POST form when Alipay SDK is configured
    if (urlPath === '/api/orders' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req));
        const orderId = `PPP${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const skuId = String(body.skuId || 'contract_audit');
        const skuName = String(body.skuName || '微交付服务');
        const amountYuan = Math.max(0.01, Number(body.amountYuan || 0.01));
        const amountText = amountYuan.toFixed(2);
        const channel = body.channel === 'agent_pay' ? 'agent_pay' : 'vibe_pay';
        const deliverableFingerprint = String(body.deliverableFingerprint || 'FP-UNKNOWN');
        const hmacToken = signOrder(orderId, skuId, amountYuan, deliverableFingerprint);

        const order = {
          orderId,
          skuId,
          skuName,
          amountYuan: Number(amountText),
          channel,
          status: 'QR_ISSUED',
          createdAt: new Date().toISOString(),
          hmacToken,
          deliverableFingerprint,
          alipayMode: alipayConfig.mode,
          qrPayload: `alipay://platformapi/startapp?appId=20000067&url=payperproof:${orderId}:CNY:${amountText}`,
        };

        let paymentHtml = null;
        if (alipaySdk) {
          const origin = resolveRequestOrigin(req, alipayConfig.publicBaseUrl);
          const requestOptions = {
            returnUrl: `${origin}/payment/return`,
            bizContent: {
              out_trade_no: orderId,
              total_amount: amountText,
              subject: `PayPerProof·${skuName}`,
              product_code: 'FAST_INSTANT_TRADE_PAY',
            },
          };
          // Per official Vibe Pay spec: omit notifyUrl cleanly when not configured
          if (alipayConfig.notifyUrl) {
            requestOptions.notifyUrl = alipayConfig.notifyUrl;
          }
          paymentHtml = alipaySdk.pageExec('alipay.trade.page.pay', 'POST', requestOptions);
        }

        store.set(orderId, order);
        sendJson(res, 201, { order, paymentHtml, alipayMode: alipayConfig.mode });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid order request' });
      }
      return;
    }

    // Official Alipay async notification endpoint (application/x-www-form-urlencoded + checkNotifySignV2)
    if (urlPath === '/api/alipay/notify' && req.method === 'POST') {
      if (!alipaySdk) {
        sendText(res, 200, 'fail');
        return;
      }
      try {
        const raw = await readBody(req);
        const form = new URLSearchParams(raw);
        const params = {};
        for (const [k, v] of form.entries()) {
          params[k] = v;
        }

        const verified = alipaySdk.checkNotifySignV2(params);
        if (!verified) {
          sendText(res, 200, 'fail');
          return;
        }

        if (params.app_id !== alipayConfig.appId) {
          sendText(res, 200, 'fail');
          return;
        }

        const order = store.get(params.out_trade_no);
        if (!order) {
          sendText(res, 200, 'fail');
          return;
        }

        const expectedAmount = normalizeAmountText(order.amountYuan.toFixed(2));
        const actualAmount = normalizeAmountText(params.total_amount);
        if (!expectedAmount || expectedAmount !== actualAmount) {
          sendText(res, 200, 'fail');
          return;
        }

        if (alipayConfig.sellerId && params.seller_id && params.seller_id !== alipayConfig.sellerId) {
          sendText(res, 200, 'fail');
          return;
        }

        if (store.hasNotifyId(params.notify_id)) {
          sendText(res, 200, 'success');
          return;
        }

        const isPaid =
          (params.trade_status === 'TRADE_SUCCESS' || params.trade_status === 'TRADE_FINISHED') &&
          !params.out_biz_no &&
          !params.gmt_refund &&
          !params.refund_fee;

        if (isPaid) {
          order.status = 'DELIVERED';
          order.paidAt = order.paidAt || new Date().toISOString();
          order.deliveredAt = order.deliveredAt || order.paidAt;
          order.alipayTradeNo = params.trade_no || order.alipayTradeNo;
          order.tradeStatus = params.trade_status;
          store.set(order.orderId, order);
        }

        store.recordNotifyId(params.notify_id);
        sendText(res, 200, 'success');
      } catch {
        sendText(res, 200, 'fail');
      }
      return;
    }

    // Active server-side trade query (alipay.trade.query) — primary reconciliation fallback when notify_url is omitted
    const queryMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/query$/);
    if (queryMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(queryMatch[1]);
      const order = store.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }

      if (!alipaySdk) {
        sendJson(res, 200, {
          ok: true,
          paid: order.status === 'DELIVERED' || order.status === 'PAID_VERIFIED',
          tradeStatus: order.status === 'DELIVERED' ? 'TRADE_SUCCESS' : 'WAIT_BUYER_PAY',
          order,
          alipayMode: alipayConfig.mode,
        });
        return;
      }

      try {
        const result = await alipaySdk.exec('alipay.trade.query', {
          bizContent: { out_trade_no: order.orderId },
        });
        const tradeStatus = result?.tradeStatus || result?.trade_status || 'WAIT_BUYER_PAY';
        const tradeNo = result?.tradeNo || result?.trade_no || '';
        const totalAmount = result?.totalAmount || result?.total_amount;
        const amountMatched =
          !totalAmount ||
          normalizeAmountText(order.amountYuan.toFixed(2)) === normalizeAmountText(totalAmount);

        if (
          result?.code === '10000' &&
          amountMatched &&
          (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED')
        ) {
          order.status = 'DELIVERED';
          order.paidAt = order.paidAt || new Date().toISOString();
          order.deliveredAt = order.deliveredAt || order.paidAt;
          order.alipayTradeNo = tradeNo || order.alipayTradeNo;
          order.tradeStatus = tradeStatus;
          store.set(order.orderId, order);
        }

        sendJson(res, 200, {
          ok: true,
          paid: order.status === 'DELIVERED' || order.status === 'PAID_VERIFIED',
          tradeStatus,
          alipayCode: result?.code || null,
          alipaySubMsg: result?.subMsg || result?.sub_msg || null,
          order,
          alipayMode: alipayConfig.mode,
        });
      } catch (err) {
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : '支付宝查单接口调用失败',
        });
      }
      return;
    }

    // Official Alipay close trade endpoint (alipay.trade.close)
    const closeMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/close$/);
    if (closeMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(closeMatch[1]);
      const order = store.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }
      if (alipaySdk) {
        try {
          const result = await alipaySdk.exec('alipay.trade.close', {
            bizContent: { out_trade_no: order.orderId },
          });
          sendJson(res, 200, { ok: result?.code === '10000', result });
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : '关闭交易失败' });
        }
        return;
      }
      sendJson(res, 200, { ok: true, mode: 'demo', orderId });
      return;
    }

    // Official Alipay refund endpoint (alipay.trade.refund)
    const refundMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/refund$/);
    if (refundMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(refundMatch[1]);
      const order = store.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }
      if (!alipaySdk) {
        sendJson(res, 400, { error: '当前为演示模式，请接入支付宝实名密钥后使用官方退款接口' });
        return;
      }
      try {
        const outRequestNo = `RF-${order.orderId}-${Date.now().toString(36)}`;
        const result = await alipaySdk.exec('alipay.trade.refund', {
          bizContent: {
            out_trade_no: order.orderId,
            refund_amount: order.amountYuan.toFixed(2),
            out_request_no: outRequestNo,
          },
        });
        sendJson(res, 200, { ok: result?.code === '10000', outRequestNo, result });
      } catch (err) {
        sendJson(res, 502, { error: err instanceof Error ? err.message : '退款申请失败' });
      }
      return;
    }

    // Official Alipay refund query endpoint (alipay.trade.fastpay.refund.query)
    const refundQueryMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/refund-query$/);
    if (refundQueryMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(refundQueryMatch[1]);
      const order = store.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }
      if (!alipaySdk) {
        sendJson(res, 400, { error: '当前为演示模式，请接入支付宝密钥后使用官方退款查询接口' });
        return;
      }
      try {
        const body = JSON.parse((await readBody(req)) || '{}');
        const outRequestNo = String(body.outRequestNo || order.orderId);
        const result = await alipaySdk.exec('alipay.trade.fastpay.refund.query', {
          bizContent: {
            out_trade_no: order.orderId,
            out_request_no: outRequestNo,
          },
        });
        sendJson(res, 200, { ok: result?.code === '10000', result });
      } catch (err) {
        sendJson(res, 502, { error: err instanceof Error ? err.message : '退款查询失败' });
      }
      return;
    }

    // Demo-only HMAC webhook simulator (strictly blocked with HTTP 403 in live production mode!)
    if (urlPath === '/api/webhook/alipay' && req.method === 'POST') {
      if (alipayConfig.mode === 'live') {
        sendJson(res, 403, { error: '403 生产安全拦截：live 生产模式禁用模拟回调，请通过支付宝官方收银台完成真实付款！' });
        return;
      }
      try {
        const body = JSON.parse(await readBody(req));
        const order = store.get(body.orderId);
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
        store.set(order.orderId, order);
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
      const order = store.get(orderId);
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
      sendJson(res, 200, { orders: store.list(30), alipayMode: alipayConfig.mode });
      return;
    }

    // Static bundle hosting with SPA fallback (including GET /payment/return synchronous return page)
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
    const mode = loadAlipayConfig().mode;
    console.log(`[pay-per-proof] listening on http://0.0.0.0:${PORT} (Alipay mode: ${mode})`);
  });
}
