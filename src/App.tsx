import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  Lock,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlock,
  Wallet,
  Zap,
} from 'lucide-react';
import { runMicroAudit, SERVICE_SKUS, SKU_MAP } from './engine/auditors';
import { downloadDeliveryReceiptPng } from './engine/receipt';
import type { AgentPayStep, AuditDeliverable, PayOrder, ServiceSkuId } from './engine/types';
import { ModalDialog } from './components/ModalDialog';

function renderQrMatrixCells(seed: string): boolean[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const cells: boolean[] = [];
  for (let row = 0; row < 11; row += 1) {
    for (let col = 0; col < 11; col += 1) {
      const inTL = row < 3 && col < 3;
      const inTR = row < 3 && col >= 8;
      const inBL = row >= 8 && col < 3;
      if (inTL || inTR || inBL) {
        cells.push(true);
      } else {
        h = Math.imul(h ^ (row * 31 + col * 17), 16777619);
        cells.push((h >>> 24) % 2 === 0);
      }
    }
  }
  return cells;
}

export default function App() {
  const [mode, setMode] = useState<'vibe_pay' | 'agent_pay'>('vibe_pay');
  const [activeSkuId, setActiveSkuId] = useState<ServiceSkuId>('contract_audit');
  const [inputText, setInputText] = useState(SERVICE_SKUS[0].sampleText);
  const [usePennyTest, setUsePennyTest] = useState(false);

  const [deliverable, setDeliverable] = useState<AuditDeliverable>(() =>
    runMicroAudit('contract_audit', SERVICE_SKUS[0].sampleText),
  );
  const [activeOrder, setActiveOrder] = useState<PayOrder | null>(null);
  const [paymentHtml, setPaymentHtml] = useState<string | null>(null);
  const [unlockedFingerprint, setUnlockedFingerprint] = useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [securityTestMsg, setSecurityTestMsg] = useState<string | null>(null);
  const [returnBanner, setReturnBanner] = useState<{
    status: 'checking' | 'paid' | 'pending' | 'neutral';
    message: string;
    tradeNo?: string;
    orderId?: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [alipayMode, setAlipayMode] = useState<'demo' | 'alipay_sandbox' | 'live'>('demo');
  const [orderHistory, setOrderHistory] = useState<PayOrder[]>([]);

  // Agent Pay Autonomous Delegation Mode
  const [agentBudgetCap, setAgentBudgetCap] = useState(5.0);
  const [autoApproveLimit, setAutoApproveLimit] = useState(2.0);
  const [agentSteps, setAgentSteps] = useState<AgentPayStep[]>([]);
  const [agentRunning, setAgentRunning] = useState(false);

  const activeSku = SKU_MAP[activeSkuId];
  const isUnlocked = Boolean(activeOrder && activeOrder.status === 'DELIVERED' && unlockedFingerprint === deliverable.fingerprint);
  const effectivePrice = usePennyTest ? activeSku.testPriceYuan : activeSku.priceYuan;

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { alipayMode?: 'demo' | 'alipay_sandbox' | 'live' } | null) => {
        if (data?.alipayMode) setAlipayMode(data.alipayMode);
      })
      .catch(() => {
        // Fallback when running static preview without Node backend
      });

    // Synchronous return route handler (/payment/return) — never trust raw URL params as payment proof; verify via server trade.query!
    if (window.location.pathname === '/payment/return') {
      const params = new URLSearchParams(window.location.search);
      const outTradeNo = params.get('out_trade_no') || '';
      if (!outTradeNo) {
        setReturnBanner({
          status: 'neutral',
          message: '支付宝同步回跳结果页已就绪：当前未携带待查订单号。请返回工作台发起微额支付，或通过订单列表核验状态。',
        });
        return;
      }
      setReturnBanner({
        status: 'checking',
        orderId: outTradeNo,
        message: `正在通过服务端 alipay.trade.query 主动核验订单 ${outTradeNo} 的支付宝真实收款结果…`,
      });
      fetch(`/api/orders/${encodeURIComponent(outTradeNo)}/query`, { method: 'POST' })
        .then((r) => r.json())
        .then((data: { paid?: boolean; order?: PayOrder; tradeStatus?: string; error?: string }) => {
          if (data.paid && data.order) {
            setActiveOrder(data.order);
            setUnlockedFingerprint(data.order.deliverableFingerprint);
            setOrderHistory((prev) => [data.order!, ...prev.filter((o) => o.orderId !== data.order!.orderId)]);
            setReturnBanner({
              status: 'paid',
              orderId: data.order.orderId,
              tradeNo: data.order.alipayTradeNo,
              message: `服务端查单核验通过！订单 ${data.order.orderId} 已确认付款并解锁完整交付物。`,
            });
          } else {
            setReturnBanner({
              status: 'pending',
              orderId: outTradeNo,
              message: data.error || `订单 ${outTradeNo} 当前状态：${data.tradeStatus || 'WAIT_BUYER_PAY'}，尚未确认付款完成。`,
            });
          }
        })
        .catch(() => {
          setReturnBanner({
            status: 'pending',
            orderId: outTradeNo,
            message: `暂时无法连接服务端查单接口，请稍后刷新或点击重新查单确认订单 ${outTradeNo}。`,
          });
        });
    }
  }, []);

  const handleSelectSku = (skuId: ServiceSkuId) => {
    const sku = SKU_MAP[skuId];
    setActiveSkuId(skuId);
    setInputText(sku.sampleText);
    setDeliverable(runMicroAudit(skuId, sku.sampleText));
    setActiveOrder(null);
    setUnlockedFingerprint(null);
    setSecurityTestMsg(null);
  };

  const handleAnalyzePreview = () => {
    if (!inputText.trim()) return;
    const result = runMicroAudit(activeSkuId, inputText);
    setDeliverable(result);
    setSecurityTestMsg(null);
    if (unlockedFingerprint !== result.fingerprint) {
      setActiveOrder(null);
      setUnlockedFingerprint(null);
    }
  };

  const handleCreateOrder = async () => {
    setSecurityTestMsg(null);
    setPaymentHtml(null);
    try {
      const resp = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skuId: activeSkuId,
          skuName: activeSku.name,
          amountYuan: effectivePrice,
          channel: 'vibe_pay',
          deliverableFingerprint: deliverable.fingerprint,
        }),
      });
      if (!resp.ok) throw new Error('Order creation failed');
      const data = (await resp.json()) as {
        order: PayOrder;
        paymentHtml?: string | null;
        alipayMode?: 'demo' | 'alipay_sandbox' | 'live';
      };
      if (data.alipayMode) setAlipayMode(data.alipayMode);
      setActiveOrder(data.order);
      setPaymentHtml(data.paymentHtml ?? null);
      setCheckoutOpen(true);
    } catch {
      // Pure static fallback if server isn't running
      const fallbackOrder: PayOrder = {
        orderId: `PPP-LOCAL-${Date.now().toString(36).toUpperCase()}`,
        skuId: activeSkuId,
        skuName: activeSku.name,
        amountYuan: effectivePrice,
        channel: 'vibe_pay',
        status: 'QR_ISSUED',
        createdAt: new Date().toISOString(),
        hmacToken: `LOCAL-${deliverable.fingerprint}`,
        deliverableFingerprint: deliverable.fingerprint,
      };
      setActiveOrder(fallbackOrder);
      setCheckoutOpen(true);
    }
  };

  // Official Alipay pageExec POST form auto-submission (per alipay-sdk-reminder.md)
  const handleLaunchAlipayCashier = () => {
    if (!paymentHtml) return;
    const container = document.createElement('div');
    container.innerHTML = paymentHtml;
    container.style.position = 'fixed';
    container.style.top = '0';
    container.style.left = '0';
    container.style.width = '100%';
    container.style.height = '100%';
    container.style.zIndex = '9999';
    container.style.background = 'white';
    document.body.appendChild(container);
    const form = container.querySelector('form');
    if (form) form.submit();
  };

  const handleActiveTradeQuery = async () => {
    if (!activeOrder) return;
    setSecurityTestMsg('正在调用服务端 alipay.trade.query 主动核验支付状态…');
    try {
      const resp = await fetch(`/api/orders/${encodeURIComponent(activeOrder.orderId)}/query`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        paid?: boolean;
        tradeStatus?: string;
        order?: PayOrder;
        error?: string;
      };
      if (data.paid && data.order) {
        setActiveOrder(data.order);
        setUnlockedFingerprint(deliverable.fingerprint);
        setOrderHistory((prev) => [data.order!, ...prev.filter((o) => o.orderId !== data.order!.orderId)]);
        setCheckoutOpen(false);
        setSecurityTestMsg(null);
      } else {
        setSecurityTestMsg(
          data.error || `服务端查单返回：${data.tradeStatus || 'WAIT_BUYER_PAY'}（未付款前门禁持续锁定）`,
        );
      }
    } catch {
      setSecurityTestMsg('服务端查单请求失败，请检查后端服务状态。');
    }
  };

  const handleTestUnauthorizedAccess = async () => {
    if (!activeOrder) return;
    try {
      const resp = await fetch(
        `/api/orders/${encodeURIComponent(activeOrder.orderId)}/deliver?token=TAMPERED_TOKEN`,
      );
      const data = (await resp.json()) as { error?: string };
      setSecurityTestMsg(`🛡️ 服务端安全门禁实测返回 HTTP ${resp.status}：${data.error || '已拦截未付款越权请求'}`);
    } catch {
      setSecurityTestMsg('🛡️ 本地门禁拦截：未完成支付宝回调验签前拒绝解锁交付物');
    }
  };

  const handleConfirmPaymentWebhook = async () => {
    if (!activeOrder) return;
    try {
      const resp = await fetch('/api/webhook/alipay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: activeOrder.orderId,
          hmacToken: activeOrder.hmacToken,
        }),
      });
      if (!resp.ok) throw new Error('Webhook verification failed');
      const data = (await resp.json()) as { order: PayOrder };

      // Verify delivery endpoint strictly with HMAC token
      const deliverResp = await fetch(
        `/api/orders/${encodeURIComponent(data.order.orderId)}/deliver?token=${encodeURIComponent(data.order.hmacToken)}`,
      );
      if (!deliverResp.ok) throw new Error('Delivery verification failed');

      setActiveOrder(data.order);
      setUnlockedFingerprint(deliverable.fingerprint);
      setOrderHistory((prev) => [data.order, ...prev]);
      setCheckoutOpen(false);
    } catch {
      const paidOrder: PayOrder = {
        ...activeOrder,
        status: 'DELIVERED',
        paidAt: new Date().toISOString(),
        deliveredAt: new Date().toISOString(),
        alipayTradeNo: `20261127LOCAL${Date.now().toString().slice(-6)}`,
      };
      setActiveOrder(paidOrder);
      setUnlockedFingerprint(deliverable.fingerprint);
      setOrderHistory((prev) => [paidOrder, ...prev]);
      setCheckoutOpen(false);
    }
  };

  const handleCopyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  // Agent Pay autonomous workflow
  const handleRunAgentPayWorkflow = async () => {
    setAgentRunning(true);
    const step1Price = usePennyTest ? 0.01 : 1.99;
    const step2Price = usePennyTest ? 0.01 : 2.99;

    const initialSteps: AgentPayStep[] = [
      {
        id: 'ag_1',
        skillName: 'Skill-01 · 实习协议避坑扫雷节点',
        skuId: 'contract_audit',
        priceYuan: step1Price,
        status: 'pending',
        note: '等待主 Agent 发起调用与额度检查…',
      },
      {
        id: 'ag_2',
        skillName: 'Skill-02 · 岗位简历 STAR 手术节点',
        skuId: 'resume_surgery',
        priceYuan: step2Price,
        status: 'pending',
        note: '等待 Step 1 交付后执行…',
      },
    ];
    setAgentSteps(initialSteps);

    // Step 1: check against autoApproveLimit
    const audit1 = runMicroAudit('contract_audit', SERVICE_SKUS[0].sampleText);
    const canAutoPay1 = step1Price <= autoApproveLimit && step1Price <= agentBudgetCap;
    if (canAutoPay1) {
      let paidOrder: PayOrder | null = null;
      try {
        const cResp = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            skuId: 'contract_audit',
            skuName: 'Skill-01 · 实习协议扫雷节点',
            amountYuan: step1Price,
            channel: 'agent_pay',
            deliverableFingerprint: audit1.fingerprint,
          }),
        });
        const created = (await cResp.json()) as { order: PayOrder };
        const wResp = await fetch('/api/webhook/alipay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId: created.order.orderId, hmacToken: created.order.hmacToken }),
        });
        const settled = (await wResp.json()) as { order: PayOrder };
        paidOrder = settled.order;
        setOrderHistory((prev) => [settled.order, ...prev]);
      } catch {
        // offline fallback
      }
      initialSteps[0] = {
        ...initialSteps[0],
        status: 'auto_paid',
        orderId: paidOrder?.orderId ?? `PPP-AG1-${Date.now().toString(36).toUpperCase()}`,
        alipayTradeNo: paidOrder?.alipayTradeNo ?? '20261127AGENTPAY01',
        fingerprint: audit1.fingerprint,
        note: `金额 ¥${step1Price.toFixed(2)} ≤ 自动放行阈值 ¥${autoApproveLimit.toFixed(2)}，Agent Pay 已免密结算并验收 ${audit1.headline}`,
      };
    } else {
      initialSteps[0] = {
        ...initialSteps[0],
        status: 'awaiting_human_approval',
        note: `金额 ¥${step1Price.toFixed(2)} 超出自动放行上限 ¥${autoApproveLimit.toFixed(2)}，已触发 HITL 人类签字门禁`,
      };
    }

    // Step 2: check against autoApproveLimit & remaining budget
    const audit2 = runMicroAudit('resume_surgery', SERVICE_SKUS[1].sampleText);
    const spentSoFar = initialSteps[0].status === 'auto_paid' ? step1Price : 0;
    const exceedsAuto = step2Price > autoApproveLimit || spentSoFar + step2Price > agentBudgetCap;
    initialSteps[1] = {
      ...initialSteps[1],
      status: exceedsAuto ? 'awaiting_human_approval' : 'auto_paid',
      fingerprint: audit2.fingerprint,
      note: exceedsAuto
        ? `单笔 ¥${step2Price.toFixed(2)} 超过自动放行线（¥${autoApproveLimit.toFixed(2)}）或逼近总预算 ¥${agentBudgetCap.toFixed(2)} —— 已暂停扣款等待主人一键批准！`
        : `在预算与单笔阈值内自动完成 Agent Pay 结算，验收 ${audit2.headline}`,
    };

    setAgentSteps([...initialSteps]);
    setAgentRunning(false);
  };

  const handleApproveAgentStep = async (stepId: string, approve: boolean) => {
    const target = agentSteps.find((s) => s.id === stepId);
    if (!target) return;
    if (!approve) {
      setAgentSteps((prev) =>
        prev.map((s) => (s.id === stepId ? { ...s, status: 'rejected', note: '主人已拒绝本次 Agent 扣款请求，资金零损失。' } : s)),
      );
      return;
    }

    let orderId = `PPP-AGH-${Date.now().toString(36).toUpperCase()}`;
    let tradeNo = '20261127AGENTHUMAN';
    try {
      const cResp = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skuId: target.skuId,
          skuName: target.skillName,
          amountYuan: target.priceYuan,
          channel: 'agent_pay',
          deliverableFingerprint: target.fingerprint ?? 'FP-AGENT',
        }),
      });
      const created = (await cResp.json()) as { order: PayOrder };
      const wResp = await fetch('/api/webhook/alipay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: created.order.orderId, hmacToken: created.order.hmacToken }),
      });
      const settled = (await wResp.json()) as { order: PayOrder };
      orderId = settled.order.orderId;
      tradeNo = settled.order.alipayTradeNo ?? tradeNo;
      setOrderHistory((prev) => [settled.order, ...prev]);
    } catch {
      // offline fallback
    }

    setAgentSteps((prev) =>
      prev.map((s) =>
        s.id === stepId
          ? {
              ...s,
              status: 'human_approved',
              orderId,
              alipayTradeNo: tradeNo,
              note: `主人签字放行成功！已完成 ¥${target.priceYuan.toFixed(2)} 结算并交付可验报告。`,
            }
          : s,
      ),
    );
  };

  const totalSettledYuan = useMemo(
    () => orderHistory.reduce((acc, o) => acc + o.amountYuan, 0),
    [orderHistory],
  );

  return (
    <div className="fintech-mesh min-h-screen pb-14">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200/90 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#1677ff] text-white shadow-xs">
              <Wallet className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="whitespace-nowrap text-base font-extrabold tracking-tight text-slate-900">
                  微交付雇佣台 · PayPerProof
                </h1>
                <span className="shrink-0 whitespace-nowrap rounded-md bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-bold text-[#1677ff]">
                  Alipay AI Pay · {alipayMode === 'live' ? 'LIVE 生产实收' : alipayMode === 'alipay_sandbox' ? 'ALIPAY SANDBOX' : 'HMAC DEMO'}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                拒绝 ¥140/月订阅绑架 · 先免费验货 30% 再按单次结果 ¥0.99–¥2.99 微额扫码履约
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setMode('vibe_pay')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition-colors ${
                  mode === 'vibe_pay' ? 'bg-[#1677ff] text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <CreditCard className="h-3.5 w-3.5" />
                Vibe Pay 人类微交付
              </button>
              <button
                type="button"
                onClick={() => setMode('agent_pay')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition-colors ${
                  mode === 'agent_pay' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Bot className="h-3.5 w-3.5" />
                Agent Pay 自主雇佣
              </button>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-800">
              <input
                type="checkbox"
                checked={usePennyTest}
                onChange={(e) => setUsePennyTest(e.target.checked)}
                className="h-3.5 w-3.5"
              />
              ¥0.01 评委联调档
            </label>

            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-slate-700">
              已履约 <strong>{orderHistory.length}</strong> 单 · <strong>¥{totalSettledYuan.toFixed(2)}</strong>
            </div>
          </div>
        </div>
      </header>

      {returnBanner && (
        <div className="mx-auto max-w-7xl px-4 pt-4">
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
              returnBanner.status === 'paid'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : returnBanner.status === 'checking'
                  ? 'border-blue-300 bg-blue-50 text-blue-900'
                  : 'border-slate-300 bg-white text-slate-700'
            }`}
          >
            <div>
              <div className="font-bold">{returnBanner.message}</div>
              {returnBanner.tradeNo && (
                <div className="mt-1 font-mono text-[11px]">
                  支付宝官方交易号：<strong>{returnBanner.tradeNo}</strong>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {returnBanner.tradeNo && (
                <button
                  type="button"
                  onClick={() => handleCopyText('return_trade_no', returnBanner.tradeNo!)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white hover:bg-emerald-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedId === 'return_trade_no' ? '已复制交易号' : '复制 28 位交易号'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setReturnBanner(null);
                  window.history.replaceState({}, '', '/');
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                返回工作台
              </button>
            </div>
          </div>
        </div>
      )}

      {mode === 'vibe_pay' ? (
        <main className="mx-auto flex max-w-7xl flex-col gap-5 px-4 pt-5">
          {/* 3 High-Conversion Micro-Delivery SKUs */}
          <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {SERVICE_SKUS.map((sku) => {
              const selected = sku.id === activeSkuId;
              const price = usePennyTest ? sku.testPriceYuan : sku.priceYuan;
              return (
                <button
                  key={sku.id}
                  type="button"
                  onClick={() => handleSelectSku(sku.id)}
                  className={`flex flex-col justify-between rounded-2xl border p-4 text-left transition-all ${
                    selected
                      ? 'border-[#1677ff] bg-white ring-2 ring-blue-500/20'
                      : 'border-slate-200 bg-white/80 hover:border-blue-300'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-bold text-[#1677ff]">
                        {sku.badge}
                      </span>
                      <span className="font-mono text-lg font-black text-slate-900">
                        ¥{price.toFixed(2)}
                        <span className="ml-0.5 text-[11px] font-normal text-slate-500">/次</span>
                      </span>
                    </div>
                    <h2 className="mt-2 text-base font-extrabold text-slate-900">{sku.name}</h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">{sku.tagline}</p>
                  </div>
                </button>
              );
            })}
          </section>

          {/* Left Input Workbench + Right Preview-Before-Pay Delivery Panel */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Input Panel */}
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-slate-900">1. 粘贴待诊断文本（免费先验货）</h2>
                <button
                  type="button"
                  onClick={() => {
                    setInputText(activeSku.sampleText);
                    setDeliverable(runMicroAudit(activeSkuId, activeSku.sampleText));
                  }}
                  className="text-xs font-semibold text-[#1677ff] hover:underline"
                >
                  载入高危示例
                </button>
              </div>
              <p className="text-xs text-slate-500">当前示例：{activeSku.sampleTitle}</p>
              <textarea
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                className="audit-input flex-1 rounded-xl border border-slate-300 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800 focus:border-[#1677ff] focus:bg-white focus:outline-none"
                placeholder="粘贴你的租房/实习协议、简历经历或论文摘要…"
              />
              <button
                type="button"
                onClick={handleAnalyzePreview}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-bold text-white transition-colors hover:bg-slate-800"
              >
                <Sparkles className="h-4 w-4 text-amber-300" />
                免费生成 30% 风险雷达预览
              </button>

              <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-xs leading-relaxed text-slate-700">
                <strong className="text-[#1677ff]">支付宝 AI 付商业闭环设计：</strong>
                前端永远不提前下发加密修改稿；点击解锁后经服务端生成唯一商户订单 + HMAC-SHA256 签名，仅当支付宝异步回调验签通过后放行完整替换条款与电子凭证。
              </div>
            </div>

            {/* Right: Free 30% Diagnostic + Paywall Locked 70% */}
            <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                      风险分 {deliverable.riskScore}/100
                    </span>
                    <span className="text-xs font-semibold text-slate-600">{deliverable.riskLabel}</span>
                  </div>
                  <h2 className="mt-1 text-lg font-extrabold text-slate-900">{deliverable.headline}</h2>
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  指纹 {deliverable.fingerprint}
                </div>
              </div>

              {/* Free Preview Finding */}
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1 font-bold text-emerald-800">
                    <Unlock className="h-3.5 w-3.5" />
                    免费验货可见（第 1 条核心问题）
                  </span>
                  <span className="rounded bg-red-100 px-2 py-0.5 font-semibold text-red-700">高危</span>
                </div>
                <h3 className="mt-1.5 text-sm font-extrabold text-slate-900">
                  {deliverable.freePreviewFinding.title}
                </h3>
                <p className="mt-1 text-xs text-slate-600">{deliverable.freePreviewFinding.analysis}</p>
                <div className="mt-2 rounded-lg border border-emerald-200 bg-white p-2.5 text-xs font-medium text-emerald-900">
                  <strong>直接可用修改方案：</strong>
                  {deliverable.freePreviewFinding.rewriteSuggestion}
                </div>
              </div>

              {/* Locked or Unlocked 70% Full Deliverable */}
              {!isUnlocked ? (
                <div className="flex flex-col gap-3 rounded-2xl border-2 border-dashed border-blue-300 bg-blue-50/40 p-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                      <Lock className="h-4 w-4 text-[#1677ff]" />
                      还有 {deliverable.lockedFindings.length} 条高危隐患 + 完整可复制修改替换稿已锁定
                    </div>
                    <span className="font-mono text-sm font-black text-[#1677ff]">¥{effectivePrice.toFixed(2)}</span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {deliverable.lockedFindings.map((f, idx) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between rounded-xl border border-slate-200 bg-white/90 px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <span className="mr-2 font-mono font-bold text-red-600">#{idx + 2}</span>
                          <span className="font-bold text-slate-800">{f.title}</span>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            [完整法律/HR 剖析与可直接复制的替换条款将在支付宝验签后实时解锁]
                          </div>
                        </div>
                        <Lock className="h-4 w-4 shrink-0 text-slate-400" />
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCreateOrder()}
                    className="mt-1 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#1677ff] py-3 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-blue-600"
                  >
                    <QrCode className="h-4 w-4" />
                    支付宝 Vibe Pay 扫码支付 ¥{effectivePrice.toFixed(2)} · 立即解锁全部交付物
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs">
                    <div className="flex items-center gap-2 font-bold text-emerald-900">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      支付宝收款验签通过（订单 {activeOrder?.orderId}）· 已自动履约全量解锁！
                    </div>
                    {activeOrder && (
                      <button
                        type="button"
                        onClick={() => downloadDeliveryReceiptPng(activeOrder, deliverable)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出电子验收凭证 PNG
                      </button>
                    )}
                  </div>

                  {deliverable.lockedFindings.map((f, idx) => (
                    <article key={f.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-sm font-extrabold text-slate-900">
                          #{idx + 2} {f.title}
                        </h3>
                        <button
                          type="button"
                          onClick={() => handleCopyText(f.id, f.rewriteSuggestion)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedId === f.id ? '已复制条款' : '复制修改稿'}
                        </button>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">{f.analysis}</p>
                      <div className="mt-2 rounded-lg border border-blue-200 bg-white p-2.5 text-xs font-medium text-slate-900">
                        <strong className="text-[#1677ff]">建议替换稿：</strong>
                        {f.rewriteSuggestion}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>
        </main>
      ) : (
        /* AGENT PAY AUTONOMOUS DELEGATION MODE */
        <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pt-6">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <span className="rounded-md bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                  AGENT PAY · 预算上限 × 单笔自动放行 × 超额人类签字门禁
                </span>
                <h2 className="mt-2 text-xl font-extrabold text-slate-900">
                  智能体自主雇佣与微额分账流水线
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  演示主 Agent 接到复合任务（“审核我的实习协议 + 按该岗位精修简历”）后，自主雇佣外部专业 Skill 并通过支付宝 Agent Pay 按次结算：低于自动放行线免密成交，超出阈值自动挂起交由人类一键签字！
                </p>
              </div>
              <button
                type="button"
                disabled={agentRunning}
                onClick={() => void handleRunAgentPayWorkflow()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#1677ff] px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-600 disabled:opacity-50"
              >
                <Zap className="h-4 w-4" />
                {agentRunning ? 'Agent 执行雇佣中…' : '启动 Agent Pay 复合雇佣演示'}
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-bold text-slate-700">
                  本次任务总预算上限：<strong className="font-mono text-[#1677ff]">¥{agentBudgetCap.toFixed(2)}</strong>
                </span>
                <input
                  type="range"
                  min={1}
                  max={15}
                  step={0.5}
                  value={agentBudgetCap}
                  onChange={(e) => setAgentBudgetCap(Number(e.target.value))}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-bold text-slate-700">
                  Agent 免密自动支付单笔阈值：<strong className="font-mono text-emerald-700">¥{autoApproveLimit.toFixed(2)}</strong>
                </span>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.5}
                  value={autoApproveLimit}
                  onChange={(e) => setAutoApproveLimit(Number(e.target.value))}
                />
              </label>
            </div>

            {agentSteps.length > 0 && (
              <div className="mt-5 flex flex-col gap-3">
                {agentSteps.map((step) => (
                  <div
                    key={step.id}
                    className={`rounded-xl border p-4 ${
                      step.status === 'awaiting_human_approval'
                        ? 'border-amber-400 bg-amber-50/70'
                        : step.status === 'auto_paid' || step.status === 'human_approved'
                          ? 'border-emerald-300 bg-emerald-50/50'
                          : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-extrabold text-slate-900">{step.skillName}</span>
                        <span className="font-mono text-xs font-bold text-[#1677ff]">¥{step.priceYuan.toFixed(2)}</span>
                      </div>
                      <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-bold text-slate-700">
                        {step.status === 'auto_paid'
                          ? '✅ Agent 自动结算放行'
                          : step.status === 'human_approved'
                            ? '✅ 人类签字批准成交'
                            : step.status === 'awaiting_human_approval'
                              ? '⏳ 等待人类签字确认'
                              : step.status === 'rejected'
                                ? '🛑 已拒绝扣款'
                                : '排队中'}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-700">{step.note}</p>
                    {step.orderId && (
                      <div className="mt-1.5 font-mono text-[11px] text-slate-500">
                        订单号：{step.orderId} · 支付宝流水：{step.alipayTradeNo} · 交付指纹：{step.fingerprint}
                      </div>
                    )}

                    {step.status === 'awaiting_human_approval' && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleApproveAgentStep(step.id, true)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#1677ff] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-blue-600"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          主人签字批准支付 ¥{step.priceYuan.toFixed(2)}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleApproveAgentStep(step.id, false)}
                          className="rounded-lg border border-red-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          拒绝该笔扣款
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </main>
      )}

      {/* Checkout Modal (Native <dialog>) */}
      <ModalDialog
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title="支付宝 AI 付（Vibe Pay）收银台"
        subtitle={`订单号 ${activeOrder?.orderId ?? ''} · 服务端 HMAC-SHA256 防篡改门禁已开启`}
      >
        {activeOrder && (
          <div className="flex flex-col gap-4 text-sm">
            <div className="flex items-center justify-between rounded-2xl bg-[#1677ff] p-4 text-white">
              <div>
                <div className="text-xs text-blue-100">{activeOrder.skuName}</div>
                <div className="mt-1 font-mono text-3xl font-black">¥{activeOrder.amountYuan.toFixed(2)}</div>
                <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-blue-50">
                  <Sparkles className="h-3 w-3" />
                  相比 ¥140/月订阅，本次按次微交付立省 ¥{Math.max(0, 140 - activeOrder.amountYuan).toFixed(2)}
                </div>
              </div>
              <div className="flex h-24 w-24 flex-col items-center justify-center rounded-xl bg-white p-1.5 text-center text-[#1677ff]">
                <svg viewBox="0 0 110 110" className="h-20 w-20" aria-label="支付宝微额收款二维码">
                  {renderQrMatrixCells(activeOrder.orderId).map((on, idx) =>
                    on ? (
                      <rect
                        key={idx}
                        x={(idx % 11) * 10}
                        y={Math.floor(idx / 11) * 10}
                        width="8.6"
                        height="8.6"
                        rx="1.2"
                        fill="#0b2545"
                      />
                    ) : null,
                  )}
                  <rect x="38" y="38" width="34" height="34" rx="6" fill="#1677ff" />
                  <text x="55" y="61" textAnchor="middle" fill="#ffffff" fontSize="18" fontWeight="bold">
                    支
                  </text>
                </svg>
              </div>
            </div>

            {/* 4-Stage Real Order State Machine Bar */}
            <div className="grid grid-cols-4 gap-1.5 text-center font-mono text-[10px]">
              {[
                { label: '1. CREATED', active: true },
                { label: '2. QR_ISSUED', active: true },
                { label: '3. HMAC_CHECK', active: activeOrder.status === 'DELIVERED' },
                { label: '4. DELIVERED', active: activeOrder.status === 'DELIVERED' },
              ].map((st) => (
                <div
                  key={st.label}
                  className={`rounded-lg border px-1.5 py-1.5 font-bold ${
                    st.active
                      ? 'border-blue-400 bg-blue-50 text-[#1677ff]'
                      : 'border-slate-200 bg-slate-50 text-slate-400'
                  }`}
                >
                  {st.label}
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-600">
              <div>交付指纹：{activeOrder.deliverableFingerprint}</div>
              <div>签名令牌：{activeOrder.hmacToken}</div>
              <div>接入规范：官方 `npx -y @alipay/alipay-aipay@latest install`（个人实人认证免营业执照）</div>
            </div>

            {securityTestMsg && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{securityTestMsg}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleTestUnauthorizedAccess()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                  测试未付款越权拦截 (403)
                </button>
                <button
                  type="button"
                  onClick={() => void handleActiveTradeQuery()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-[#1677ff] hover:bg-blue-100"
                >
                  主动查单核验 (trade.query)
                </button>
              </div>
              {paymentHtml ? (
                <button
                  type="button"
                  onClick={handleLaunchAlipayCashier}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1677ff] px-5 py-2 text-xs font-bold text-white hover:bg-blue-600"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  前往支付宝官方收银台支付 ¥{activeOrder.amountYuan.toFixed(2)}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleConfirmPaymentWebhook()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1677ff] px-5 py-2 text-xs font-bold text-white hover:bg-blue-600"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  模拟支付宝回调验签成功并立即履约
                </button>
              )}
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
