export type ServiceSkuId = 'contract_audit' | 'resume_surgery' | 'paper_review';

export type OrderStatus = 'CREATED' | 'QR_ISSUED' | 'PAID_VERIFIED' | 'DELIVERED';

export interface AuditFinding {
  id: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
  excerpt: string;
  analysis: string;
  rewriteSuggestion: string;
}

export interface LockedFindingSummary {
  id: string;
  severity: 'high' | 'medium' | 'low';
  title: string;
}

export interface AuditPreview {
  skuId: ServiceSkuId;
  riskScore: number; // 0 - 100
  riskLabel: string;
  headline: string;
  freePreviewFinding: AuditFinding;
  lockedSummaries: LockedFindingSummary[];
  lockedCount: number;
  fingerprint: string;
}

export interface AuditDeliverable {
  skuId: ServiceSkuId;
  riskScore: number; // 0 - 100
  riskLabel: string;
  headline: string;
  freePreviewFinding: AuditFinding;
  lockedFindings: AuditFinding[];
  actionChecklist: string[];
  negotiationScript?: string;
  cleanRewriteDraft?: string;
  llmEnhanced?: boolean;
  fingerprint: string;
}

export interface ServiceSku {
  id: ServiceSkuId;
  badge: string;
  name: string;
  tagline: string;
  priceYuan: number;
  testPriceYuan: number;
  estimatedSeconds: number;
  sampleTitle: string;
  sampleText: string;
}

export interface PayOrder {
  orderId: string;
  skuId: ServiceSkuId;
  skuName: string;
  amountYuan: number;
  channel: 'vibe_pay' | 'agent_pay';
  status: OrderStatus;
  createdAt: string;
  paidAt?: string;
  deliveredAt?: string;
  hmacToken: string;
  alipayTradeNo?: string;
  deliverableFingerprint: string;
  inputText?: string;
}

export interface AgentPayStep {
  id: string;
  skillName: string;
  skuId: ServiceSkuId;
  priceYuan: number;
  status: 'pending' | 'auto_simulated' | 'auto_paid' | 'awaiting_human_approval' | 'human_approved' | 'rejected';
  orderId?: string;
  alipayTradeNo?: string;
  fingerprint?: string;
  note: string;
}
