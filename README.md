---
title: 微交付雇佣台 · PayPerProof
emoji: 💳
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
domain:
  - llm
tags:
  - PAYATHON
  - VibePay
  - AgentPay
  - AI商业化
---

# 微交付雇佣台 · PayPerProof

[![CI](https://github.com/meat-daemon-404/pay-per-proof/actions/workflows/ci.yml/badge.svg)](https://github.com/meat-daemon-404/pay-per-proof/actions/workflows/ci.yml)
[![Pages](https://img.shields.io/badge/GitHub%20Pages-Live%20Showcase-3b82f6)](https://meat-daemon-404.github.io/pay-per-proof/)

> **2026 支付宝 AI 付 PAYATHON 年度黑客松参赛作品**
> 目标赛道：**Vibe Pay（个人微额收款闭环） + Agent Pay（智能体自主雇佣与预算门禁）**

用 **“先免费验货 30% → ¥0.99–¥2.99 微额扫码 → 服务端 HMAC 验签放行 → 自动履约与电子验收凭证”** 替代动辄 ¥140/月的 AI 会员订阅，跑通真实、丝滑、可防篡改的 AI 商业化收款闭环。

## 核心亮点

- **3 大高频刚需微交付 SKU**：
  - `¥1.99` **合同 10 秒避坑扫雷官**（租房/实习/兼职协议霸王条款扫描 + 可复制替换条款）
  - `¥2.99` **简历 HR 毒舌手术台**（零量化指标/动词空洞诊断 + STAR 精修 + 面试死亡三问）
  - `¥0.99` **论文摘要与逻辑审稿官**（口语化夸大拦截 + 学术润色 + 审稿人质疑预判）
  - 支持顶栏一键切换 **`¥0.01 评委联调档`**，方便实机扫码验收。
- **真实服务端支付门禁（`server/index.mjs`）**：
  - 完整实现 `CREATED → QR_ISSUED → PAID_VERIFIED → DELIVERED` 订单状态机 + `HMAC-SHA256` 订单签名。
  - 未付款越权请求或伪造回调均返回 **HTTP 403** 拦截（界面内置一键实测按钮），预留官方 `npx -y @alipay/alipay-aipay@latest install` 实名个人收款无缝接入位（无需营业执照）。
- **Agent Pay 自主雇佣流水线**：
  - 支持配置「任务总预算上限」与「单笔免密自动支付阈值」：低额 Skill 自动免密结算，超额调用自动触发 **HITL 人类签字门禁**，并产出带交付物指纹的可审计流水。
- **1080×1360 电子验收凭证 PNG 导出**：每笔已履约订单均可导出含订单号、支付宝流水号、交付物指纹与风险修改清单的验收回执。
- **v1.1 重放防护、验签 CLI 与台账导出（`server/security.mjs` + `scripts/verify-receipt.mjs`）**：
  - `createReplayGuard`：支持 `nonce` + 时间戳 TTL / 时钟偏移窗口校验与有界内存自动清理，已接入 `POST /api/webhook/alipay`（重放返回 `HTTP 409`）。
  - `GET /api/orders/export?format=json|csv`：脱敏导出账本（JSON 含 `BigInt` 精确到分汇总；CSV 防公式注入转义）。
  - CLI：`pnpm verify:receipt -- verify --receipt <file.json>` 与 `pnpm export:ledger -- --orders data/orders.json --format csv`。
- **v1.2 批量回执审计与异常检测器（`server/audit.mjs` + `audit-batch`）**：检测重复订单号、重复支付宝流水号、SKU 价格不匹配、非法金额、HMAC/SHA-256 篡改及指纹复用，支持 `pnpm audit:batch -- --orders data/orders.json --format json|md --strict`。

## 本地运行与验证

```bash
pnpm install
pnpm test    # 运行诊断引擎与 HTTP 403 支付门禁/HMAC 验签端到端测试
pnpm build   # TypeScript 严格检查 + Vite 构建
pnpm start   # 启动全栈服务 (http://127.0.0.1:4178)
```
