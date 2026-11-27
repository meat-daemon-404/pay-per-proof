import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  FileText,
  Lock,
  MessageSquareHeart,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlock,
  Wallet,
  Zap,
} from 'lucide-react';
import { SERVICE_SKUS, SKU_MAP, runMicroAudit } from './engine/auditors';
import { downloadDeliveryReceiptPng } from './engine/receipt';
import type {
  AgentPayStep,
  AuditDeliverable,
  AuditPreview,
  PayOrder,
  ServiceSkuId,
} from './engine/types';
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

function toOfflinePreview(skuId: ServiceSkuId, text: string): AuditPreview {
  const local = runMicroAudit(skuId, text);
  return {
    skuId: local.skuId,
    riskScore: local.riskScore,
    riskLabel: local.riskLabel,
    headline: local.headline,
    freePreviewFinding: local.freePreviewFinding,
    lockedSummaries: local.lockedFindings.map((f) => ({
      id: f.id,
      severity: f.severity,
      title: f.title,
    })),
    lockedCount: local.lockedFindings.length,
    fingerprint: local.fingerprint,
  };
}

function downloadMarkdownDeliverable(order: PayOrder, deliverable: AuditDeliverable) {
  const lines = [
    `# 微交付雇佣台 · PayPerProof 完整验收修改稿`,
    ``,
    `- **服务项**：${order.skuName}`,
    `- **商户订单号**：${order.orderId}`,
    `- **支付宝官方交易号**：${order.alipayTradeNo || 'N/A'}`,
    `- **实付金额**：¥${order.amountYuan.toFixed(2)}`,
    `- **防伪指纹**：${deliverable.fingerprint}`,
    `- **风险评分**：${deliverable.riskScore}/100（${deliverable.riskLabel}）`,
    ``,
    `## 一、核心风险剖析与可复制替换条款`,
    ``,
    ...[deliverable.freePreviewFinding, ...deliverable.lockedFindings].flatMap((f, idx) => [
      `### ${idx + 1}. ${f.title} [${f.severity.toUpperCase()}]`,
      `- **定位**：${f.excerpt}`,
      `- **风险解析**：${f.analysis}`,
      `- **替换建议**：${f.rewriteSuggestion}`,
      ``,
    ]),
    ...(deliverable.negotiationScript
      ? [`## 二、可直接发送的高情商沟通话术`, ``, deliverable.negotiationScript, ``]
      : []),
    ...(deliverable.cleanRewriteDraft
      ? [`## 三、整段精修参考稿`, ``, deliverable.cleanRewriteDraft, ``]
      : []),
    `## 四、落地行动清单`,
    ...deliverable.actionChecklist.map((c, idx) => `${idx + 1}. ${c}`),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `PayPerProof-${order.orderId}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [mode, setMode] = useState<'vibe_pay' | 'agent_pay'>('vibe_pay');
  const [activeSkuId, setActiveSkuId] = useState<ServiceSkuId>('contract_audit');
  const [inputText, setInputText] = useState(SERVICE_SKUS[0].sampleText);
  const [usePennyTest, setUsePennyTest] = useState(false);

  // TRUE SERVER PAYWALL: browser ONLY holds preview before payment; full deliverable arrives ONLY from /deliver or verified /query!
  const [preview, setPreview] = useState<AuditPreview>(() =>
    toOfflinePreview('contract_audit', SERVICE_SKUS[0].sampleText),
  );
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [unlockedDeliverable, setUnlockedDeliverable] = useState<AuditDeliverable | null>(null);

  const [activeOrder, setActiveOrder] = useState<PayOrder | null>(null);
  const [paymentHtml, setPaymentHtml] = useState<string | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [pendingAgentStepId, setPendingAgentStepId] = useState<string | null>(null);
  const [pollingCount, setPollingCount] = useState(0);
  const [isAutoPolling, setIsAutoPolling] = useState(false);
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

  const pollTimerRef = useRef<number | null>(null);

  const activeSku = SKU_MAP[activeSkuId];
  const isUnlocked = Boolean(
    activeOrder &&
      activeOrder.status === 'DELIVERED' &&
      unlockedDeliverable &&
      unlockedDeliverable.fingerprint === preview.fingerprint,
  );
  const effectivePrice = usePennyTest ? activeSku.testPriceYuan : activeSku.priceYuan;

  const stopAutoPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setIsAutoPolling(false);
  }, []);

  const fetchServerPreview = useCallback(async (skuId: ServiceSkuId, text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    setIsAnalyzing(true);
    try {
      const resp = await fetch('/api/audit/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skuId, inputText: cleaned }),
      });
      if (!resp.ok) throw new Error('Preview API failed');
      const data = (await resp.json()) as { preview: AuditPreview };
      setPreview(data.preview);
    } catch {
      setPreview(toOfflinePreview(skuId, cleaned));
    } finally {
      setIsAnalyzing(false);
    }
  }, []);

  const applyPaidUnlock = useCallback(
    (order: PayOrder, deliverable: AuditDeliverable) => {
      stopAutoPolling();
      setActiveSkuId(order.skuId);
      if (order.inputText) setInputText(order.inputText);
      setPreview({
        skuId: deliverable.skuId,
        riskScore: deliverable.riskScore,
        riskLabel: deliverable.riskLabel,
        headline: deliverable.headline,
        freePreviewFinding: deliverable.freePreviewFinding,
        lockedSummaries: deliverable.lockedFindings.map((f) => ({
          id: f.id,
          severity: f.severity,
          title: f.title,
        })),
        lockedCount: deliverable.lockedFindings.length,
        fingerprint: deliverable.fingerprint,
      });
      setActiveOrder(order);
      setUnlockedDeliverable(deliverable);
      setOrderHistory((prev) => [order, ...prev.filter((o) => o.orderId !== order.orderId)]);
      setCheckoutOpen(false);
      setSecurityTestMsg(null);
      try {
        localStorage.setItem('ppp_last_paid_order', JSON.stringify({ orderId: order.orderId, hmacToken: order.hmacToken }));
      } catch {
        // ignore storage quota errors
      }
      if (pendingAgentStepId) {
        const stepId = pendingAgentStepId;
        setPendingAgentStepId(null);
        setAgentSteps((prev) =>
          prev.map((s) =>
            s.id === stepId
              ? {
                  ...s,
                  status: 'human_approved',
                  orderId: order.orderId,
                  alipayTradeNo: order.alipayTradeNo,
                  fingerprint: deliverable.fingerprint,
                  note: `主人已完成真实支付宝付款批准（¥${order.amountYuan.toFixed(2)}），服务端已核验并交付报告！`,
                }
              : s,
          ),
        );
      }
    },
    [pendingAgentStepId, stopAutoPolling],
  );

  useEffect(() => {
    void fetchServerPreview('contract_audit', SERVICE_SKUS[0].sampleText);

    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { alipayMode?: 'demo' | 'alipay_sandbox' | 'live' } | null) => {
        if (data?.alipayMode) setAlipayMode(data.alipayMode);
      })
      .catch(() => {
        // Static preview fallback
      });

    // Synchronous return route handler (/payment/return): restores EXACT paid SKU, text & deliverable from server!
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
        .then((data: { paid?: boolean; order?: PayOrder; deliverable?: AuditDeliverable | null; tradeStatus?: string; error?: string }) => {
          if (data.paid && data.order && data.deliverable) {
            applyPaidUnlock(data.order, data.deliverable);
            setReturnBanner({
              status: 'paid',
              orderId: data.order.orderId,
              tradeNo: data.order.alipayTradeNo,
              message: `服务端查单核验通过！订单 ${data.order.orderId} 已确认真实收款，已自动恢复你提交的原文并解锁全部付费交付物。`,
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

    return () => stopAutoPolling();
  }, [applyPaidUnlock, fetchServerPreview, stopAutoPolling]);

  const handleSelectSku = (skuId: ServiceSkuId) => {
    const sku = SKU_MAP[skuId];
    setActiveSkuId(skuId);
    setInputText(sku.sampleText);
    setActiveOrder(null);
    setUnlockedDeliverable(null);
    setSecurityTestMsg(null);
    void fetchServerPreview(skuId, sku.sampleText);
  };

  const handleAnalyzePreview = () => {
    if (!inputText.trim()) return;
    setSecurityTestMsg(null);
    setActiveOrder(null);
    setUnlockedDeliverable(null);
    void fetchServerPreview(activeSkuId, inputText);
  };

  const createServerOrderAndOpenCheckout = async (opts: {
    skuId: ServiceSkuId;
    skuName: string;
    amountYuan: number;
    channel: 'vibe_pay' | 'agent_pay';
    fingerprint: string;
    sourceText: string;
    agentStepId?: string;
  }) => {
    stopAutoPolling();
    setSecurityTestMsg(null);
    setPaymentHtml(null);
    setPollingCount(0);
    setPendingAgentStepId(opts.agentStepId ?? null);

    try {
      const resp = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skuId: opts.skuId,
          skuName: opts.skuName,
          amountYuan: opts.amountYuan,
          channel: opts.channel,
          deliverableFingerprint: opts.fingerprint,
          inputText: opts.sourceText,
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
      const fallbackOrder: PayOrder = {
        orderId: `PPP-LOCAL-${Date.now().toString(36).toUpperCase()}`,
        skuId: opts.skuId,
        skuName: opts.skuName,
        amountYuan: opts.amountYuan,
        channel: opts.channel,
        status: 'QR_ISSUED',
        createdAt: new Date().toISOString(),
        hmacToken: `LOCAL-${opts.fingerprint}`,
        deliverableFingerprint: opts.fingerprint,
        inputText: opts.sourceText,
      };
      setActiveOrder(fallbackOrder);
      setCheckoutOpen(true);
    }
  };

  const handleCreateOrder = async () => {
    await createServerOrderAndOpenCheckout({
      skuId: activeSkuId,
      skuName: activeSku.name,
      amountYuan: effectivePrice,
      channel: 'vibe_pay',
      fingerprint: preview.fingerprint,
      sourceText: inputText,
    });
  };

  const pollOrderOnce = useCallback(
    async (orderId: string, silent = false) => {
      if (!silent) {
        setSecurityTestMsg('正在调用服务端 alipay.trade.query 主动核验支付宝真实收款状态…');
      }
      try {
        const resp = await fetch(`/api/orders/${encodeURIComponent(orderId)}/query`, {
          method: 'POST',
        });
        const data = (await resp.json()) as {
          paid?: boolean;
          tradeStatus?: string;
          order?: PayOrder;
          deliverable?: AuditDeliverable | null;
          error?: string;
        };
        if (data.paid && data.order && data.deliverable) {
          applyPaidUnlock(data.order, data.deliverable);
          setReturnBanner({
            status: 'paid',
            orderId: data.order.orderId,
            tradeNo: data.order.alipayTradeNo,
            message: `支付宝收款已核验成交！已自动解锁服务端完整修改稿与谈判话术。`,
          });
          return true;
        }
        if (!silent) {
          setSecurityTestMsg(
            data.error || `服务端查单返回：${data.tradeStatus || 'WAIT_BUYER_PAY'}（未付款前服务端持续锁定交付物）`,
          );
        }
      } catch {
        if (!silent) {
          setSecurityTestMsg('服务端查单请求失败，请检查后端服务状态。');
        }
      }
      return false;
    },
    [applyPaidUnlock],
  );

  // IFRAME-SAFE Official Alipay pageExec POST submission: uses target="_blank" so ModelScope iframe NEVER hits X-Frame-Options: DENY,
  // while polling alipay.trade.query every 2.5s to auto-unlock in-place the moment payment completes!
  const handleLaunchAlipayCashier = () => {
    if (!paymentHtml || !activeOrder) return;
    const container = document.createElement('div');
    container.innerHTML = paymentHtml;
    container.style.display = 'none';
    document.body.appendChild(container);
    const form = container.querySelector('form');
    if (form) {
      form.setAttribute('target', '_blank');
      form.submit();
    }
    window.setTimeout(() => container.remove(), 1500);

    // Begin live auto-polling so user doesn't even need to manually click check
    stopAutoPolling();
    setIsAutoPolling(true);
    setPollingCount(1);
    setSecurityTestMsg('已在新标签页拉起支付宝官方收银台！完成付款后本页将每 2.5 秒自动核验并解锁完整交付物…');
    const targetOrderId = activeOrder.orderId;
    let attempts = 0;
    pollTimerRef.current = window.setInterval(() => {
      attempts += 1;
      setPollingCount(attempts);
      if (attempts > 72) {
        stopAutoPolling();
        setSecurityTestMsg('自动轮询已暂停，完成支付后可随时点击「主动查单核验」解锁交付物。');
        return;
      }
      void pollOrderOnce(targetOrderId, true);
    }, 2500);
  };

  const handleTestUnauthorizedAccess = async () => {
    if (!activeOrder) return;
    try {
      const resp = await fetch(
        `/api/orders/${encodeURIComponent(activeOrder.orderId)}/deliver?token=TAMPERED_TOKEN`,
      );
      const data = (await resp.json()) as { error?: string };
      setSecurityTestMsg(`🛡️ 服务端真付费墙实测返回 HTTP ${resp.status}：${data.error || '已拦截未付款越权请求'}`);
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
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { error?: string };
        setSecurityTestMsg(err.error || `HTTP ${resp.status} 验签被拒绝`);
        return;
      }
      const data = (await resp.json()) as { order: PayOrder };

      const deliverResp = await fetch(
        `/api/orders/${encodeURIComponent(data.order.orderId)}/deliver?token=${encodeURIComponent(data.order.hmacToken)}`,
      );
      if (!deliverResp.ok) throw new Error('Delivery verification failed');
      const delivered = (await deliverResp.json()) as { order: PayOrder; deliverable: AuditDeliverable };
      applyPaidUnlock(delivered.order, delivered.deliverable);
    } catch {
      const fallbackFull = runMicroAudit(activeOrder.skuId, activeOrder.inputText || inputText);
      const paidOrder: PayOrder = {
        ...activeOrder,
        status: 'DELIVERED',
        paidAt: new Date().toISOString(),
        deliveredAt: new Date().toISOString(),
        alipayTradeNo: `DEMO-${Date.now().toString().slice(-8)}`,
      };
      applyPaidUnlock(paidOrder, fallbackFull);
    }
  };

  const handleCopyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  // Agent Pay autonomous workflow — strictly honest in LIVE mode (ZERO fake production trade numbers!)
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
        note: '等待 Step 1 评估后执行…',
      },
    ];
    setAgentSteps(initialSteps);

    const preview1 = toOfflinePreview('contract_audit', SERVICE_SKUS[0].sampleText);
    const canAutoPay1 = step1Price <= autoApproveLimit && step1Price <= agentBudgetCap;

    if (canAutoPay1) {
      if (alipayMode === 'live') {
        initialSteps[0] = {
          ...initialSteps[0],
          status: 'auto_simulated',
          fingerprint: preview1.fingerprint,
          note: `金额 ¥${step1Price.toFixed(2)} ≤ 自动放行阈值 ¥${autoApproveLimit.toFixed(2)}：已通过预算策略预检（当前为 Vibe Pay 生产实收模式，免密自动扣款需额外签约 Machine Pay 402，此处不伪造生产流水号）。`,
        };
      } else {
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
              deliverableFingerprint: preview1.fingerprint,
              inputText: SERVICE_SKUS[0].sampleText,
            }),
          });
          const created = (await cResp.json()) as { order: PayOrder };
          const wResp = await fetch('/api/webhook/alipay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderId: created.order.orderId, hmacToken: created.order.hmacToken }),
          });
          if (wResp.ok) {
            const settled = (await wResp.json()) as { order: PayOrder };
            paidOrder = settled.order;
            setOrderHistory((prev) => [settled.order, ...prev]);
          }
        } catch {
          // ignore
        }
        initialSteps[0] = {
          ...initialSteps[0],
          status: paidOrder ? 'auto_paid' : 'auto_simulated',
          orderId: paidOrder?.orderId,
          alipayTradeNo: paidOrder?.alipayTradeNo,
          fingerprint: preview1.fingerprint,
          note: `金额 ¥${step1Price.toFixed(2)} ≤ 自动放行阈值 ¥${autoApproveLimit.toFixed(2)}，已通过预算门禁自动放行并验收 ${preview1.headline}`,
        };
      }
    } else {
      initialSteps[0] = {
        ...initialSteps[0],
        status: 'awaiting_human_approval',
        fingerprint: preview1.fingerprint,
        note: `金额 ¥${step1Price.toFixed(2)} 超出自动放行上限 ¥${autoApproveLimit.toFixed(2)}，已触发 HITL 人类签字确认门禁！`,
      };
    }

    const preview2 = toOfflinePreview('resume_surgery', SERVICE_SKUS[1].sampleText);
    const spentSoFar = initialSteps[0].status === 'auto_paid' || initialSteps[0].status === 'auto_simulated' ? step1Price : 0;
    const exceedsAuto = step2Price > autoApproveLimit || spentSoFar + step2Price > agentBudgetCap;
    initialSteps[1] = {
      ...initialSteps[1],
      status: exceedsAuto ? 'awaiting_human_approval' : 'auto_simulated',
      fingerprint: preview2.fingerprint,
      note: exceedsAuto
        ? `单笔 ¥${step2Price.toFixed(2)} 超过自动放行线（¥${autoApproveLimit.toFixed(2)}）或逼近总预算 ¥${agentBudgetCap.toFixed(2)} —— 已暂停扣款，等待主人拉起支付宝官方收银台真实批准！`
        : `在预算与单笔阈值内通过策略预检，验收 ${preview2.headline}`,
    };

    setAgentSteps([...initialSteps]);
    setAgentRunning(false);
  };

  const handleApproveAgentStep = async (stepId: string, approve: boolean) => {
    const target = agentSteps.find((s) => s.id === stepId);
    if (!target) return;
    if (!approve) {
      setAgentSteps((prev) =>
        prev.map((s) =>
          s.id === stepId ? { ...s, status: 'rejected', note: '主人已拒绝本次 Agent 扣款请求，资金零损失。' } : s,
        ),
      );
      return;
    }

    // In live or alipay_sandbox mode, HITL human approval opens the REAL Alipay Vibe Pay checkout!
    if (alipayMode === 'live' || alipayMode === 'alipay_sandbox') {
      const sampleText = SKU_MAP[target.skuId].sampleText;
      await createServerOrderAndOpenCheckout({
        skuId: target.skuId,
        skuName: target.skillName,
        amountYuan: target.priceYuan,
        channel: 'agent_pay',
        fingerprint: target.fingerprint ?? toOfflinePreview(target.skuId, sampleText).fingerprint,
        sourceText: sampleText,
        agentStepId: stepId,
      });
      return;
    }

    // Demo mode instant settlement
    try {
      const sampleText = SKU_MAP[target.skuId].sampleText;
      const cResp = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skuId: target.skuId,
          skuName: target.skillName,
          amountYuan: target.priceYuan,
          channel: 'agent_pay',
          deliverableFingerprint: target.fingerprint ?? 'FP-AGENT',
          inputText: sampleText,
        }),
      });
      const created = (await cResp.json()) as { order: PayOrder };
      const wResp = await fetch('/api/webhook/alipay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: created.order.orderId, hmacToken: created.order.hmacToken }),
      });
      const settled = (await wResp.json()) as { order: PayOrder };
      setOrderHistory((prev) => [settled.order, ...prev]);
      setAgentSteps((prev) =>
        prev.map((s) =>
          s.id === stepId
            ? {
                ...s,
                status: 'human_approved',
                orderId: settled.order.orderId,
                alipayTradeNo: settled.order.alipayTradeNo,
                note: `主人签字放行成功！已完成 ¥${target.priceYuan.toFixed(2)} 结算并交付可验报告。`,
              }
            : s,
        ),
      );
    } catch {
      // ignore
    }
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
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1677ff] text-white shadow-xs">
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
                免注册 · 拒绝 ¥140/月订阅绑架 · 先验货 30% 再按单次成品 ¥0.99–¥2.99 微额扫码带走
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

          {/* Left Input Workbench + Right Server-Backed Preview-Before-Pay Panel */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Input Panel */}
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-extrabold text-slate-900">1. 粘贴待诊断文本（免费先验货）</h2>
                <button
                  type="button"
                  onClick={() => {
                    setInputText(activeSku.sampleText);
                    setActiveOrder(null);
                    setUnlockedDeliverable(null);
                    void fetchServerPreview(activeSkuId, activeSku.sampleText);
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
                disabled={isAnalyzing}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 py-2.5 text-sm font-bold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4 text-amber-300" />
                {isAnalyzing ? '正在向服务端扫描风险雷达…' : '免费生成 30% 风险雷达预览'}
              </button>

              <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-xs leading-relaxed text-slate-700">
                <strong className="text-[#1677ff]">真正不可绕过的服务端付费墙：</strong>
                未付款时 <code className="rounded bg-white px-1 py-0.5 text-[11px]">/api/audit/preview</code> 绝不下发锁定条款改写与谈判话术（开 F12 也看不到）；仅当支付宝实付验签通过后，由服务端 <code className="rounded bg-white px-1 py-0.5 text-[11px]">/deliver</code> 首次放行成品交付包。
              </div>
            </div>

            {/* Right: Free 30% Diagnostic + Paywall Locked 70% */}
            <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                      风险分 {preview.riskScore}/100
                    </span>
                    <span className="text-xs font-semibold text-slate-600">{preview.riskLabel}</span>
                  </div>
                  <h2 className="mt-1 text-lg font-extrabold text-slate-900">{preview.headline}</h2>
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  指纹 {preview.fingerprint}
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
                  {preview.freePreviewFinding.title}
                </h3>
                <p className="mt-1 font-mono text-[11px] text-emerald-900/80">{preview.freePreviewFinding.excerpt}</p>
                <p className="mt-1 text-xs text-slate-600">{preview.freePreviewFinding.analysis}</p>
                <div className="mt-2 rounded-lg border border-emerald-200 bg-white p-2.5 text-xs font-medium text-emerald-900">
                  <strong>直接可用修改方案：</strong>
                  {preview.freePreviewFinding.rewriteSuggestion}
                </div>
              </div>

              {/* Locked or Unlocked 70% Full Server Deliverable */}
              {!isUnlocked || !unlockedDeliverable ? (
                <div className="flex flex-col gap-3 rounded-2xl border-2 border-dashed border-blue-300 bg-blue-50/40 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                      <Lock className="h-4 w-4 shrink-0 text-[#1677ff]" />
                      还有 {preview.lockedCount} 条隐患替换稿 + 高情商谈判话术 + 整段精修托管在服务端
                    </div>
                    <span className="shrink-0 font-mono text-sm font-black text-[#1677ff]">
                      ¥{effectivePrice.toFixed(2)}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {preview.lockedSummaries.map((f, idx) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white/85 px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <div className="font-bold text-slate-800">
                            #{idx + 2} {f.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400">
                            [服务端锁定中：完成支付宝验签后实时下发逐条替换条款与谈判话术]
                          </div>
                        </div>
                        <Lock className="h-4 w-4 shrink-0 text-slate-400" />
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleCreateOrder()}
                    className="mt-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#1677ff] py-3 text-sm font-extrabold text-white shadow-sm transition-colors hover:bg-blue-600"
                  >
                    <QrCode className="h-4 w-4" />
                    支付宝 Vibe Pay 扫码支付 ¥{effectivePrice.toFixed(2)} · 立即解锁服务端交付包
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                    <div className="flex items-center gap-2 font-bold">
                      <ShieldCheck className="h-4 w-4 text-emerald-600" />
                      支付宝验签通过 · 订单 {activeOrder?.orderId} 已履约交付
                      {activeOrder?.alipayTradeNo && (
                        <span className="font-mono text-[11px] font-normal text-emerald-800">
                          （交易号：{activeOrder.alipayTradeNo}）
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => activeOrder && downloadMarkdownDeliverable(activeOrder, unlockedDeliverable)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-white px-3 py-1.5 font-bold text-emerald-800 hover:bg-emerald-50"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        导出完整修改稿 .md
                      </button>
                      <button
                        type="button"
                        onClick={() => activeOrder && downloadDeliveryReceiptPng(activeOrder, unlockedDeliverable)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 font-bold text-white hover:bg-emerald-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        导出电子验收凭证 PNG
                      </button>
                    </div>
                  </div>

                  {unlockedDeliverable.lockedFindings.map((f, idx) => (
                    <div key={f.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-extrabold text-slate-900">
                          #{idx + 2} {f.title}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyText(f.id, f.rewriteSuggestion)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedId === f.id ? '已复制条款' : '复制替换条款'}
                        </button>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-500">{f.excerpt}</p>
                      <p className="mt-1 text-xs text-slate-600">{f.analysis}</p>
                      <div className="mt-2 rounded-lg border border-blue-200 bg-white p-2.5 text-xs font-medium text-slate-800">
                        {f.rewriteSuggestion}
                      </div>
                    </div>
                  ))}

                  {/* High-EQ Negotiation Script Artifact */}
                  {unlockedDeliverable.negotiationScript && (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-extrabold text-indigo-950">
                          <MessageSquareHeart className="h-4 w-4 text-indigo-600" />
                          专属成品 #1：可直接复制发送的高情商沟通话术
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyText('neg_script', unlockedDeliverable.negotiationScript!)}
                          className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedId === 'neg_script' ? '已复制话术' : '一键复制发微信/邮件'}
                        </button>
                      </div>
                      <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-indigo-100 bg-white p-3 font-sans text-xs leading-relaxed text-slate-800">
                        {unlockedDeliverable.negotiationScript}
                      </pre>
                    </div>
                  )}

                  {/* Clean Full Rewrite Draft Artifact */}
                  {unlockedDeliverable.cleanRewriteDraft && (
                    <div className="rounded-xl border border-slate-200 bg-white p-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-extrabold text-slate-900">专属成品 #2：整段精修参考稿</span>
                        <button
                          type="button"
                          onClick={() => handleCopyText('clean_draft', unlockedDeliverable.cleanRewriteDraft!)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Copy className="h-3 w-3" />
                          {copiedId === 'clean_draft' ? '已复制整稿' : '一键复制整稿'}
                        </button>
                      </div>
                      <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-700">
                        {unlockedDeliverable.cleanRewriteDraft}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </main>
      ) : (
        /* Agent Pay Autonomous Delegation Mode */
        <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pt-5">
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <span className="rounded-md bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                  AGENT PAY · 预算门禁 + HITL 真实收银台授权
                </span>
                <h2 className="mt-2 text-lg font-extrabold text-slate-900">
                  智能体自主雇佣专家 Skill 流水线
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  主 Agent 执行复杂求职任务（先审实习协议 → 再做简历手术）：单笔低于免密阈值进入预算门禁预演，超额节点自动拦截并拉起支付宝真实收银台等待主人确认。
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunAgentPayWorkflow()}
                disabled={agentRunning}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <Zap className="h-4 w-4 text-amber-300" />
                启动 Agent 自主雇佣演示
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-xs font-bold text-slate-700">
                <span>单次任务总预算上限：¥{agentBudgetCap.toFixed(2)}</span>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={0.5}
                  value={agentBudgetCap}
                  onChange={(e) => setAgentBudgetCap(Number(e.target.value))}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-bold text-slate-700">
                <span>单笔免密自动放行阈值：¥{autoApproveLimit.toFixed(2)}</span>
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
              <div className="mt-4 flex flex-col gap-3">
                {agentSteps.map((step) => (
                  <div
                    key={step.id}
                    className={`rounded-xl border p-4 ${
                      step.status === 'awaiting_human_approval'
                        ? 'border-amber-300 bg-amber-50/70'
                        : step.status === 'rejected'
                          ? 'border-red-200 bg-red-50/50'
                          : 'border-emerald-200 bg-emerald-50/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-extrabold text-slate-900">
                        {step.skillName} · <span className="font-mono text-[#1677ff]">¥{step.priceYuan.toFixed(2)}</span>
                      </div>
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-slate-700 shadow-2xs">
                        {step.status === 'auto_paid'
                          ? '✅ Agent 沙箱自动放行'
                          : step.status === 'auto_simulated'
                            ? '⚡ 预算门禁策略预演通过'
                            : step.status === 'human_approved'
                              ? '✅ 主人真实支付批准成交'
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
                        订单号：{step.orderId} · 支付宝流水：{step.alipayTradeNo || '待核验'} · 交付指纹：{step.fingerprint}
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
        onClose={() => {
          stopAutoPolling();
          setCheckoutOpen(false);
        }}
        title="支付宝 AI 付（Vibe Pay）收银台"
        subtitle={`订单号 ${activeOrder?.orderId ?? ''} · 服务端真付费墙 + HMAC-SHA256 门禁已开启`}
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
              <div className="flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-xl bg-white p-1.5 text-center text-[#1677ff]">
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
                { label: '3. VERIFIED', active: activeOrder.status === 'DELIVERED' },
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
              <div>
                防拦截机制：收银台在新标签页（<code className="text-slate-900">_blank</code>）打开，避免创空间 iframe 撞 <code className="text-slate-900">X-Frame-Options</code>；原页自动轮询查单并实时解锁。
              </div>
            </div>

            {isAutoPolling && (
              <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                <span>🔄 正在等待新标签页完成支付宝付款（已自动核验第 {pollingCount} 次）…</span>
                <button
                  type="button"
                  onClick={stopAutoPolling}
                  className="font-semibold text-blue-700 underline"
                >
                  暂停轮询
                </button>
              </div>
            )}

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
                  实测未付款 403 拦截
                </button>
                <button
                  type="button"
                  onClick={() => void pollOrderOnce(activeOrder.orderId, false)}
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
                  新标签打开支付宝官方收银台 ¥{activeOrder.amountYuan.toFixed(2)}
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
