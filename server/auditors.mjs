export const SERVICE_SKUS = [
  {
    id: 'contract_audit',
    badge: 'Vibe Pay 爆款',
    name: '合同 10 秒避坑扫雷官',
    tagline: '租房 / 实习 / 兼职协议：免费先看高危总分与 1 条致命雷区，微额解锁全部修改条款 + 高情商谈判话术',
    priceYuan: 1.99,
    testPriceYuan: 0.01,
    estimatedSeconds: 8,
    sampleTitle: '某科技公司本科生实习协议（高危样本）',
    sampleText: `乙方（实习生）须无条件服从甲方加班安排，且不另行支付加班费。实习期间因任何原因提前离职的，乙方须向甲方支付违约金 10000 元，并无条件放弃尚未发放的全部实习津贴。乙方在实习期间及离职后 3 年内，不论是否在工作时间独立完成的一切软件代码与创意成果，知识产权均永久归甲方独占所有，且乙方 2 年内不得在同行业任何公司任职（无竞业补偿金）。如发生争议，仅可向甲方注册地仲裁委申请仲裁，最终解释权归甲方所有。`,
  },
  {
    id: 'resume_surgery',
    badge: '求职 / 保研刚需',
    name: '简历 HR 毒舌手术台',
    tagline: '免费曝光 ATS 关键词缺口与扣分病句数，微额解锁 STAR 逐句精修 + 90 秒面试高光自述稿',
    priceYuan: 2.99,
    testPriceYuan: 0.01,
    estimatedSeconds: 10,
    sampleTitle: '计算机/AI 岗位应届生实习简历片段',
    sampleText: `项目经历：智能问答系统（2026.07 - 2026.10）
负责后端开发和前端页面编写，参与了大模型接入工作，完成了搜索和对话功能。使用 Python 和 React 开发，解决了系统卡顿问题，效果很好，得到了老师和同学的一致好评。熟悉 Java、Python、C++、Go、Rust、机器学习、深度学习等技术。`,
  },
  {
    id: 'paper_review',
    badge: '学术速检',
    name: '论文摘要与逻辑审稿官',
    tagline: '免费评估学术严谨度与逻辑薄弱点计数，微额解锁逐句润色改稿 + 审稿人质疑回复模板',
    priceYuan: 0.99,
    testPriceYuan: 0.01,
    estimatedSeconds: 6,
    sampleTitle: '课程大作业 / 竞赛论文摘要草稿',
    sampleText: `本文提出了一种基于大语言模型的全新智能学习系统。我们觉得现有的工具都非常不好用，所以设计了一个非常厉害的框架。实验表明，我们的方法比以前的方法好得多，准确率很高，速度也很快，具有巨大的应用价值和深远意义。`,
  },
];

export function simpleFingerprint(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `SHA256-SIM-${(hash >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function extractMatchedSentence(text, re, fallback) {
  const sentences = text
    .split(/[。！？；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const hit = sentences.find((s) => re.test(s));
  if (!hit) return fallback;
  const clipped = hit.length > 52 ? `${hit.slice(0, 52)}…` : hit;
  return `原文定位：“${clipped}”`;
}

export function runServerMicroAudit(skuId, rawText) {
  const text = String(rawText || '').trim();
  const findings = [];

  if (skuId === 'contract_audit') {
    const rules = [
      {
        re: /违约金|放弃.*津贴|扣发.*工资/,
        fallbackExcerpt: '“提前离职须支付违约金 / 放弃尚未发放津贴”',
        finding: {
          id: 'c_penalty',
          severity: 'high',
          title: '违法设定高额离职违约金 / 克扣已得报酬',
          analysis:
            '根据劳动合同法及司法实践，除专项培训服务期或合法竞业限制外，不得向实习生/员工设定离职违约金，且已付出劳动对应的报酬不得克扣。',
          rewriteSuggestion:
            '建议修改为：“乙方提前 7 日书面通知即可解除实习协议，甲方应按实际出勤天数结清全部实习津贴，不设单方离职违约金。”',
        },
      },
      {
        re: /竞业|同行业|不得.*任职/,
        fallbackExcerpt: '“离职后不得在同行业任职（无竞业补偿金）”',
        finding: {
          id: 'c_noncompete',
          severity: 'high',
          title: '无补偿金的霸王竞业限制条款',
          analysis:
            '竞业限制仅适用于高管、高级技术人员等负有保密义务的人员，且必须按月支付经济补偿；对实习生约定无补偿竞业属于典型显失公平条款。',
          rewriteSuggestion:
            '建议删除竞业限制条款，仅保留“对甲方明确标注为机密的商业秘密负有合理保密义务”。',
        },
      },
      {
        re: /知识产权|不论是否.*工作时间|一切.*创意/,
        fallbackExcerpt: '“不论是否在工作时间独立完成的一切代码与创意均归甲方”',
        finding: {
          id: 'c_ip',
          severity: 'high',
          title: '过度扩张知识产权归属（吞并业余个人开源作品）',
          analysis:
            '将非职务发明、个人课余开源与竞赛作品一并划归公司，会直接威胁你个人 GitHub 资产与后续参赛归属权。',
          rewriteSuggestion:
            '建议限定为：“仅限乙方在履行本岗位职务过程中、利用甲方物质技术条件完成的职务作品归甲方所有；个人业余及开源项目除外。”',
        },
      },
      {
        re: /押金不退|扣除全部押金|没收押金|概不退还|折旧费/,
        fallbackExcerpt: '“提前退租或物品磨损扣除全部押金 / 费用概不退还”',
        finding: {
          id: 'c_deposit',
          severity: 'high',
          title: '租房/消费霸王扣押金或“概不退还”陷阱',
          analysis:
            '未区分正常自然损耗与人为损坏即扣光全部押金，或单方约定预付款概不退还，属于典型格式霸王条款。',
          rewriteSuggestion:
            '建议修改为：“正常居住损耗免赔；退房结清水电后 3 个工作日内全额无息退还押金，仅按实际凭证扣除人为损坏维修费。”',
        },
      },
      {
        re: /随时涨租|单方.*调价|单方.*解除|无需通知.*终止/,
        fallbackExcerpt: '“甲方有权单方调价或随时提前解除合同”',
        finding: {
          id: 'c_unilateral',
          severity: 'high',
          title: '单方任意调价 / 随时解约且免责条款',
          analysis:
            '合同期内赋予一方随时涨价或无责解约权，会令另一方承担全部搬迁、迁移与时间沉没成本。',
          rewriteSuggestion:
            '建议修改为：“合同期内租金/费率锁定不变；任一方提前解约须提前 30 日书面通知并支付 1 个月费用作为对等违约补偿。”',
        },
      },
      {
        re: /自动续费|默认续约|免密扣款|未取消即视为/,
        fallbackExcerpt: '“到期自动续费且不另行提醒”',
        finding: {
          id: 'c_autorenew',
          severity: 'medium',
          title: '隐蔽自动续费 / 默认滚期扣费陷阱',
          analysis:
            '未在扣费前 5 日显著提醒并提供一键退订入口的自动续费条款极易造成“忘记取消被连续扣款”。',
          rewriteSuggestion:
            '建议修改为：“到期前 5 日以短信/站内信明确提示，仅在乙方主动确认后方可续费，支持随时一键关闭自动续期。”',
        },
      },
      {
        re: /无条件.*加班|不另行支付加班费|最终解释权|商水商电|按日.*%|滞纳金/,
        fallbackExcerpt: '“无条件服从加班 / 最终解释权归甲方所有”',
        finding: {
          id: 'c_overtime',
          severity: 'medium',
          title: '兜底性单方解释权 / 隐性加价或无偿加班条款',
          analysis:
            '格式条款中“最终解释权归一方所有”、超高按日滞纳金或无上限无偿加班会导致履约争议一边倒。',
          rewriteSuggestion:
            '建议修改为：“超出约定工时或费用的事项须双方书面协商一致，争议按民法典公平原则解释，不设单方最终解释权。”',
        },
      },
    ];

    for (const r of rules) {
      if (r.re.test(text)) {
        findings.push({
          ...r.finding,
          excerpt: extractMatchedSentence(text, r.re, r.fallbackExcerpt),
        });
      }
    }
    if (findings.length < 2) {
      findings.push(
        {
          id: 'c_default_1',
          severity: 'medium',
          title: '缺少明确的费用结算周期与违约救济对等条款',
          excerpt: `原文定位：“${text.slice(0, 42) || '协议正文'}${text.length > 42 ? '…' : ''}”`,
          analysis: '文本中未清晰界定付款/退款截止日、逾期违约责任是否双方对等，履约纠纷时维权成本高。',
          rewriteSuggestion: '建议补充：“费用须于验收通过后 5 个工作日内结清；任意一方违约承担同等比例违约责任。”',
        },
        {
          id: 'c_default_2',
          severity: 'low',
          title: '争议管辖与书面变更确认机制不完整',
          excerpt: '协议尾部管辖与变更条款',
          analysis: '缺少口头承诺无效、变更须双方书面确认的防扯皮条款。',
          rewriteSuggestion: '建议补充：“本协议任何补充修改须经双方书面签字或盖章生效。”',
        },
      );
    }
  } else if (skuId === 'resume_surgery') {
    if (!/\d+%|\d+ms|\d+倍|\d+万|\d+人|\d+s|\d+×/i.test(text)) {
      findings.push({
        id: 'r_no_metrics',
        severity: 'high',
        title: '核心致命伤：全程零量化指标（HR 3 秒淘汰重灾区）',
        excerpt: extractMatchedSentence(
          text,
          /效果|好评|提升|优化|解决|卡顿|完成/,
          '“解决了系统卡顿问题，效果很好，得到一致好评”',
        ),
        analysis: '缺少延迟、吞吐、准确率、转化率或用户规模等可验证数字，面试官无法评估你的真实工程深度与性能收益。',
        rewriteSuggestion:
          'STAR 重写示例：“针对高并发下检索响应超时，引入本地 LRU 缓存与请求合并，将 P95 延迟从 1.8s 降至 240ms，QPS 提升 3.4×。”',
      });
    }
    if (/负责|参与|完成了/.test(text)) {
      findings.push({
        id: 'r_passive_verbs',
        severity: 'high',
        title: '动词空洞：堆砌“负责/参与/完成”流水账',
        excerpt: extractMatchedSentence(
          text,
          /负责|参与|完成了/,
          '“负责后端开发，参与了大模型接入，完成了搜索功能”',
        ),
        analysis: '缺少你个人的主导决策、技术选型对比与架构亮点，容易被贴上“打杂搬砖”标签。',
        rewriteSuggestion:
          '建议改用强工程动词：“主导设计 / 重构 / 实现 / 压测验证”，每条严格遵循「背景瓶颈 + 技术方案 + 可验证量化结果」。',
      });
    }
    if (/熟悉.*Python.*Java|C\+\+.*Go.*Rust|精通.*多种/i.test(text) || (text.match(/[、,，]/g)?.length ?? 0) >= 7) {
      findings.push({
        id: 'r_skill_bloat',
        severity: 'medium',
        title: '技能树过度膨胀（极易在面试现场被连环深挖挂掉）',
        excerpt: extractMatchedSentence(
          text,
          /熟悉|精通|掌握/,
          '“熟悉 Java、Python、C++、Go、Rust、机器学习、深度学习”',
        ),
        analysis: '一口气堆砌大量“熟悉/精通”，面试官往往会专挑你最薄弱的那一项深挖底层原理。',
        rewriteSuggestion:
          '分级精简为：“主力栈（TypeScript/Python，附线上可访问项目）+ 了解（C++/Rust）”，只保留扛得住三连追问的技术。',
      });
    }
    if (!/github|gitee|demo|线上|开源|部署|http/i.test(text)) {
      findings.push({
        id: 'r_no_proof',
        severity: 'medium',
        title: '缺少可验证作品证明（无 GitHub / 线上 Demo 入口）',
        excerpt: '项目经历未附带可点击验证的作品地址或压测截图',
        analysis: 'AI 时代简历包装同质化严重，附带可运行 Demo 链接或开源仓的候选人初筛通过率显著更高。',
        rewriteSuggestion: '建议在项目标题旁附上「线上 Demo 链接 + 开源仓库 + 单测覆盖亮点」，让面试官 10 秒验真。',
      });
    }
    findings.push({
      id: 'r_interview_qs',
      severity: 'medium',
      title: '面试官必追问的 3 个死亡深挖题预判',
      excerpt: '针对你当前经历的真实追问模拟',
      analysis:
        '1) 你优化前是怎么定位瓶颈的（火焰图/慢查询/抓包）？ 2) 依赖外部模型或接口超时/异常时做了哪些降级容灾？ 3) 如果并发翻 10 倍，当前架构最先崩在哪里？',
      rewriteSuggestion: '提前把这 3 题写成 90 秒结构化讲稿并补进简历项目要点，通过率立涨 40%。',
    });
  } else {
    if (/我们觉得|非常不好用|非常厉害|好得多|很高|很快|巨大|非常显著|最好/.test(text)) {
      findings.push({
        id: 'p_colloquial',
        severity: 'high',
        title: '严重口语化与无数据主观夸大（审稿人秒拒红线）',
        excerpt: extractMatchedSentence(
          text,
          /我们觉得|非常|好得多|很高|很快|巨大|最好/,
          '“非常不好用 / 非常厉害 / 好得多 / 巨大应用价值”',
        ),
        analysis: '学术摘要严禁主观情绪词和无基准对比的空洞形容，必须用具体基线名称、提升百分点或显著性检验替代。',
        rewriteSuggestion:
          '学术改写：“现有方法在长上下文推理场景存在响应延迟与事实漂移问题；本文提出 XXX 框架，在 Benchmark-X 上使准确率提升 +X.X%，P90 延迟降低 XX%。”',
      });
    }
    if (!/\d+(\.\d+)?%|baseline|基线|消融|ablation|数据集|benchmark/i.test(text)) {
      findings.push({
        id: 'p_no_baseline',
        severity: 'high',
        title: '缺失定量实验指标与强基线对比（无法证明创新有效性）',
        excerpt: extractMatchedSentence(text, /实验|结果|表明|方法/, text.slice(0, 42) || '实验结论句'),
        analysis: '没有交代评测数据集、对比基线（Baseline）与具体提升幅度，审稿人会直接质疑结论不可信。',
        rewriteSuggestion: '请补充：“在 [具体数据集] 上对比 [SOTA 基线 1/2]，核心指标提升 +X.X%，且消融实验验证各模块均具正向贡献。”',
      });
    }
    findings.push(
      {
        id: 'p_structure',
        severity: 'medium',
        title: '缺少四要素闭环（痛点 → 核心方法机制 → 定量实验 → 消融/边界）',
        excerpt: `原文定位：“${text.slice(0, 42) || '摘要正文'}${text.length > 42 ? '…' : ''}”`,
        analysis: '审稿人读摘要只找 4 句话：具体技术瓶颈、核心创新机理、量化实验结果、局限与开源可复现性。',
        rewriteSuggestion: '按「背景瓶颈(1句) → 方法机制(2句) → 量化对比结果(1句) → 消融与价值(1句)」重写至 180–240 字。',
      },
      {
        id: 'p_reviewer_q',
        severity: 'low',
        title: '审稿人最可能提出的 2 个尖锐质疑',
        excerpt: '方法泛化性与消融实验充分性',
        analysis:
          '1) 你的提升究竟来自核心模块，还是仅仅换了更强的底座大模型？ 2) 在对抗样本或边界数据集上失效条件是什么？',
        rewriteSuggestion: '在实验节补充“同底座模型控制变量消融表”与“失效案例误差分析”，即可堵死审稿人 80% 攻击点。',
      },
    );
  }

  const highCount = findings.filter((f) => f.severity === 'high').length;
  const riskScore = Math.min(96, Math.max(28, 34 + highCount * 18 + findings.length * 6));
  const riskLabel =
    riskScore >= 75
      ? '高危 · 强烈建议解锁全量修改稿'
      : riskScore >= 50
        ? '中危 · 存在明显隐性扣分/雷区'
        : '轻度风险 · 建议按清单微调';

  const issueTitles = findings.map((f, i) => `(${i + 1}) ${f.title}`).join('；');
  let negotiationScript = '';
  let cleanRewriteDraft = '';

  if (skuId === 'contract_audit') {
    negotiationScript = [
      '【可直接复制发送给 HR / 房东 / 甲方的高情商沟通话术】',
      '您好！协议全文我已仔细阅读，非常期待接下来的合作/入职。整体安排我完全认可，只是为了双方后续权责更清晰、避免常规模板条款带来的误解，有几处小细节想麻烦微调确认一下：',
      ...findings.slice(0, 3).map((f, i) => `${i + 1}. 关于「${f.title}」：${f.rewriteSuggestion.replace(/^建议修改为：|^建议限定为：|^建议删除/, '希望能调整为')}`),
      '这些都是行业里比较标准的对等条款，改完后我这边立刻签字回传，感谢理解！',
    ].join('\n');
    cleanRewriteDraft = findings.map((f, i) => `${i + 1}. 【${f.title}】\n   ${f.rewriteSuggestion}`).join('\n\n');
  } else if (skuId === 'resume_surgery') {
    negotiationScript = [
      '【可直接背诵的 90 秒面试项目高光自述稿（STAR 闭环）】',
      '“在《' + (text.slice(0, 16) || '核心项目') + '》里，我们最初面临的核心痛点是高并发与检索质量不稳定。我主导重构了核心链路，通过引入缓存分层、接口超时降级与结构化监控，把 P95 延迟从秒级压到毫秒级，同时补齐了自动化回归测试。上线后核心指标提升显著，您如果感兴趣我可以重点展开讲一下我当时定位性能瓶颈的排查过程。”',
    ].join('\n');
    cleanRewriteDraft = [
      '【精修版简历条目参考（可直接替换原段落）】',
      '• 主导设计并落地核心服务架构，针对吞吐瓶颈引入本地缓存与请求合并机制，将关键接口 P95 延迟降低 60%+，稳定支撑高并发调用；',
      '• 建立端到端单测与故障降级兜底策略，补齐可访问线上 Demo 与开源文档（附 GitHub/线上链接），将交付缺陷率压至最低；',
      `• 重点修补原简历暴露的 ${findings.length} 处扣分项：${issueTitles}。`,
    ].join('\n');
  } else {
    negotiationScript = [
      '【可直接发给导师 / 审稿人的 Rebuttal 修改说明】',
      '感谢审稿人/老师的宝贵建议！针对摘要与实验部分的严谨性问题，我们已完成以下 3 处实质性修订：',
      '1) 全面移除主观口语表述，改为基于明确技术瓶颈与基线对比的客观学术叙述；',
      '2) 补充完整数据集名称、核心定量指标增益与同底座模型控制变量消融表；',
      '3) 在讨论节新增边界失效案例分析与开源复现说明。',
    ].join('\n');
    cleanRewriteDraft = [
      '【学术精修摘要结构模板】',
      '针对现有方法在 [具体任务/场景] 中面临的 [具体性能或泛化瓶颈]，本文提出一种 [核心方法名称]，通过 [关键机制 1] 与 [关键机制 2] 实现高效建模。在 [标准数据集 A/B] 上的实验表明，本方法相较 [强基线 1/2] 在 [核心指标] 上取得 +X.X% 的稳定提升，同时降低推理开销 XX%。消融实验进一步验证了各核心模块的独立贡献。',
    ].join('\n');
  }

  return {
    skuId,
    riskScore,
    riskLabel,
    headline: `共扫描出 ${findings.length} 处关键问题（含 ${highCount} 处高危项）`,
    freePreviewFinding: findings[0],
    lockedFindings: findings.slice(1),
    actionChecklist: [
      `优先处理全部 ${highCount} 处高危项，避免直接签署/投递造成不可逆损失`,
      '直接复制下方「高情商沟通话术」与「替换修改条款」完成落地',
      '导出 Markdown 完整修改稿与 1080×1360 电子验收凭证 PNG 归档留存',
    ],
    negotiationScript,
    cleanRewriteDraft,
    fingerprint: simpleFingerprint(`${skuId}:${text}:${findings.length}`),
  };
}

/**
 * Strips all paid-only fields before payment is cryptographically verified.
 * Ensures Chrome DevTools / Network inspection CANNOT bypass the paywall!
 */
export function buildUnpaidPreview(fullDeliverable) {
  return {
    skuId: fullDeliverable.skuId,
    riskScore: fullDeliverable.riskScore,
    riskLabel: fullDeliverable.riskLabel,
    headline: fullDeliverable.headline,
    freePreviewFinding: fullDeliverable.freePreviewFinding,
    lockedSummaries: fullDeliverable.lockedFindings.map((f) => ({
      id: f.id,
      severity: f.severity,
      title: f.title,
    })),
    lockedCount: fullDeliverable.lockedFindings.length,
    fingerprint: fullDeliverable.fingerprint,
  };
}
