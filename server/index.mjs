import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlipaySdk } from 'alipay-sdk';
import { buildUnpaidPreview, runServerMicroAudit } from './auditors.mjs';
import {
  computeReceiptDigest,
  createReplayGuard,
  exportOrdersLedgerCsv,
  exportOrdersLedgerJson,
} from './security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.resolve(PROJECT_ROOT, 'dist');
const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const SANDBOX_CONFIG_FILE = path.join(PROJECT_ROOT, '.alipay-sandbox.json');

const PORT = Number(process.env.PORT || 4178);
const HMAC_SECRET = process.env.PAYWALL_HMAC_SECRET || 'payperproof-dev-secret-2026';
const LLM_BASE_URL = (process.env.LLM_BASE_URL || 'https://api-inference.modelscope.cn/v1').replace(/\/$/, '');
const LLM_API_KEY = (process.env.LLM_API_KEY || '').trim();
const LLM_MODEL = process.env.LLM_MODEL || 'Qwen/Qwen2.5-72B-Instruct';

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

function loadAlipayConfig(options = {}) {
  if (options.forceDemoMode) {
    return {
      mode: 'demo',
      appId: '',
      privateKey: '',
      alipayPublicKey: '',
      gateway: '',
      notifyUrl: '',
      sellerId: '',
      sellerEmail: '',
      publicBaseUrl: '',
    };
  }
  const requestedMode = (process.env.ALIPAY_AIPAY_MODE || '').trim().toLowerCase();
  const envAppId = (process.env.ALIPAY_APP_ID || process.env.ALIPAY_AIPAY_APP_ID || '').trim();
  const envPrivateKey = (process.env.ALIPAY_PRIVATE_KEY || '').trim();
  const envPublicKey = (process.env.ALIPAY_PUBLIC_KEY || '').trim();
  const envNotifyUrl = (process.env.ALIPAY_NOTIFY_URL || process.env.ALIPAY_AIPAY_NOTIFY_URL || '').trim();
  const envSellerId = (process.env.ALIPAY_SELLER_ID || '').trim();
  const envSellerEmail = (process.env.ALIPAY_SELLER_EMAIL || '').trim();
  const envPublicBaseUrl = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');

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
      // Fallback to demo mode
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

function sanitizeOrderForClient(order) {
  if (!order) return null;
  const { fullDeliverable: _secret, ...safe } = order;
  return safe;
}

async function maybeEnhanceDeliverableWithLlm(skuId, inputText, baseDeliverable) {
  if (!LLM_API_KEY || !inputText || baseDeliverable.llmEnhanced) {
    return baseDeliverable;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);
  try {
    const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${LLM_API_KEY}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: LLM_MODEL,
        temperature: 0.35,
        max_tokens: 700,
        messages: [
          {
            role: 'system',
            content:
              '你是专业微交付精修顾问。基于用户提交的原文与已扫出的风险项，严格返回合法 JSON（无 markdown 包裹）：{"negotiationScript":"可直接发给对方的高情商沟通话术（120-220字）","cleanRewriteDraft":"可直接替换使用的干净改写稿（150-300字）"}。',
          },
          {
            role: 'user',
            content: `服务类型：${skuId}\n原文：\n${String(inputText).slice(0, 1500)}\n已检出风险：${[baseDeliverable.freePreviewFinding, ...baseDeliverable.lockedFindings].map((f) => f.title).join('；')}`,
          },
        ],
      }),
    });
    if (!resp.ok) return baseDeliverable;
    const data = await resp.json();
    const raw = String(data?.choices?.[0]?.message?.content || '')
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const parsed = JSON.parse(raw);
    if (parsed?.negotiationScript && parsed?.cleanRewriteDraft) {
      return {
        ...baseDeliverable,
        negotiationScript: String(parsed.negotiationScript),
        cleanRewriteDraft: String(parsed.cleanRewriteDraft),
        llmEnhanced: true,
      };
    }
    return baseDeliverable;
  } catch {
    return baseDeliverable;
  } finally {
    clearTimeout(timer);
  }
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
      // Start fresh on corrupt cache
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
      return Array.from(orders.values()).reverse().slice(0, limit).map(sanitizeOrderForClient);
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
  if (!order || typeof token !== 'string' || !token) return false;
  const expected = signOrder(order.orderId, order.skuId, order.amountYuan, order.deliverableFingerprint);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(token, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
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

/**
 * @param {{ persistToDisk?: boolean; forceDemoMode?: boolean }} [options]
 */
export function createPayPerProofServer(options = {}) {
  const persistToDisk = options.persistToDisk ?? process.env.NODE_ENV !== 'test';
  const forceDemoMode = Boolean(options.forceDemoMode);
  const store = createOrderStore(persistToDisk);
  const replayGuard = createReplayGuard(options.replayGuardOptions || {});
  const alipayConfig = loadAlipayConfig({ forceDemoMode });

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
    try {
    const [urlPath, queryString] = (req.url || '/').split('?');
    const query = new URLSearchParams(queryString || '');

    if (urlPath === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        app: 'pay-per-proof',
        version: '2.0.0',
        serverPaywall: true,
        serverLlmEnabled: Boolean(LLM_API_KEY),
        alipayMode: alipayConfig.mode,
        alipaySdkLoaded: Boolean(alipaySdk),
        gateway: alipayConfig.gateway || null,
        sdkHint: 'npx -y @alipay/alipay-aipay@latest install',
        replayGuardActive: true,
        activeOrders: store.size(),
      });
      return;
    }

    // TRUE SERVER-SIDE PAYWALL: returns ONLY free 30% preview + locked titles (NEVER leaks locked analysis/rewrites!)
    if (urlPath === '/api/audit/preview' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req));
        const skuId = String(body.skuId || 'contract_audit');
        const inputText = String(body.inputText || '').trim();
        if (!inputText) {
          sendJson(res, 400, { error: '请输入待诊断文本' });
          return;
        }
        const full = runServerMicroAudit(skuId, inputText);
        const preview = buildUnpaidPreview(full);
        sendJson(res, 200, { preview });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Preview audit error' });
      }
      return;
    }

    // Create order & hold full deliverable STRICTLY on server until payment verified
    if (urlPath === '/api/orders' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req));
        const orderId = `PPP${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const skuId = String(body.skuId || 'contract_audit');
        const skuName = String(body.skuName || '微交付服务');
        const amountYuan = Math.max(0.01, Number(body.amountYuan || 0.01));
        const amountText = amountYuan.toFixed(2);
        const channel = body.channel === 'agent_pay' ? 'agent_pay' : 'vibe_pay';
        const inputText = String(body.inputText || '').slice(0, 6000);
        const fullDeliverable = runServerMicroAudit(skuId, inputText || skuName);
        const deliverableFingerprint = String(body.deliverableFingerprint || fullDeliverable.fingerprint);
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
          inputText,
          fullDeliverable,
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
          if (alipayConfig.notifyUrl) {
            requestOptions.notifyUrl = alipayConfig.notifyUrl;
          }
          paymentHtml = alipaySdk.pageExec('alipay.trade.page.pay', 'POST', requestOptions);
        }

        store.set(orderId, order);
        // Never include fullDeliverable in unpaid order creation response!
        sendJson(res, 201, { order: sanitizeOrderForClient(order), paymentHtml, alipayMode: alipayConfig.mode });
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
        if (!verified || params.app_id !== alipayConfig.appId) {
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

    // Active server-side trade query (alipay.trade.query) — returns full deliverable ONLY once verified paid!
    const queryMatch = urlPath.match(/^\/api\/orders\/([^/]+)\/query$/);
    if (queryMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(queryMatch[1]);
      const order = store.get(orderId);
      if (!order) {
        sendJson(res, 404, { error: '订单不存在' });
        return;
      }

      if (!alipaySdk) {
        const isPaid = order.status === 'DELIVERED' || order.status === 'PAID_VERIFIED';
        sendJson(res, 200, {
          ok: true,
          paid: isPaid,
          tradeStatus: isPaid ? 'TRADE_SUCCESS' : 'WAIT_BUYER_PAY',
          order: sanitizeOrderForClient(order),
          deliverable: isPaid ? order.fullDeliverable : null,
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
          if (order.fullDeliverable && !order.fullDeliverable.llmEnhanced) {
            order.fullDeliverable = await maybeEnhanceDeliverableWithLlm(
              order.skuId,
              order.inputText,
              order.fullDeliverable,
            );
          }
          store.set(order.orderId, order);
        }

        const isPaid = order.status === 'DELIVERED' || order.status === 'PAID_VERIFIED';
        sendJson(res, 200, {
          ok: true,
          paid: isPaid,
          tradeStatus,
          alipayCode: result?.code || null,
          alipaySubMsg: result?.subMsg || result?.sub_msg || null,
          order: sanitizeOrderForClient(order),
          deliverable: isPaid ? order.fullDeliverable : null,
          alipayMode: alipayConfig.mode,
        });
      } catch (err) {
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : '支付宝查单接口调用失败',
        });
      }
      return;
    }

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
        const reqNonce = req.headers['x-ppp-nonce'] || body.nonce;
        const reqTimestamp = req.headers['x-ppp-timestamp'] || body.timestamp;
        if (reqNonce !== undefined || reqTimestamp !== undefined) {
          const guard = replayGuard.checkAndConsume({
            nonce: typeof reqNonce === 'string' ? reqNonce : String(reqNonce || ''),
            timestamp: reqTimestamp,
            orderId: order.orderId,
          });
          if (!guard.ok) {
            sendJson(res, guard.status || 409, {
              error: `重放防护拦截 (${guard.reason})`,
              code: guard.reason,
            });
            return;
          }
        }
        order.status = 'DELIVERED';
        order.paidAt = new Date().toISOString();
        order.deliveredAt = order.paidAt;
        order.alipayTradeNo = `20261127220014${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        order.payloadDigest = computeReceiptDigest(order);
        store.set(order.orderId, order);
        sendJson(res, 200, { ok: true, order: sanitizeOrderForClient(order) });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Webhook error' });
      }
      return;
    }

    // TRUE PAYWALL DELIVERY ENDPOINT: returns HTTP 403 if unpaid/tampered, and ONLY delivers locked findings + negotiation script after payment!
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
        sendJson(res, 403, { error: '403 支付门禁拦截：该订单尚未完成支付宝收款验签，完整修改稿与谈判话术仅托管于服务端，禁止越权获取！' });
        return;
      }
      if (!verifyOrderSignature(order, token)) {
        sendJson(res, 403, { error: '403 令牌篡改拦截：订单 HMAC 签名无效！' });
        return;
      }
      if (order.fullDeliverable && !order.fullDeliverable.llmEnhanced) {
        order.fullDeliverable = await maybeEnhanceDeliverableWithLlm(
          order.skuId,
          order.inputText,
          order.fullDeliverable,
        );
        store.set(order.orderId, order);
      }
      sendJson(res, 200, {
        unlocked: true,
        order: sanitizeOrderForClient(order),
        deliverable: order.fullDeliverable,
      });
      return;
    }

    if (urlPath === '/api/orders/export' && req.method === 'GET') {
      const format = (query.get('format') || 'json').toLowerCase();
      const orders = store.list(200);
      if (format === 'csv') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="payperproof-ledger.csv"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(exportOrdersLedgerCsv(orders));
        return;
      }
      if (format === 'json') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': 'attachment; filename="payperproof-ledger.json"',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(exportOrdersLedgerJson(orders));
        return;
      }
      sendJson(res, 400, { error: 'Unsupported export format; expected json or csv' });
      return;
    }

    if (urlPath === '/api/orders' && req.method === 'GET') {
      sendJson(res, 200, { orders: store.list(30), alipayMode: alipayConfig.mode });
      return;
    }

    // Static bundle hosting with SPA fallback (including GET /payment/return)
    const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.resolve(DIST_DIR, (safePath === '/' ? 'index.html' : safePath).replace(/^[/\\]+/, ''));
    if ((filePath !== DIST_DIR && !filePath.startsWith(DIST_DIR + path.sep)) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_DIR, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      sendJson(res, 404, { error: 'Frontend dist not built yet' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        const status = err instanceof URIError ? 400 : 500;
        sendJson(res, status, { error: err instanceof Error ? err.message : 'Internal server error' });
      }
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createPayPerProofServer();
  server.listen(PORT, '0.0.0.0', () => {
    const mode = loadAlipayConfig().mode;
    console.log(`[pay-per-proof] listening on http://0.0.0.0:${PORT} (Alipay mode: ${mode}, serverPaywall: true)`);
  });
}
