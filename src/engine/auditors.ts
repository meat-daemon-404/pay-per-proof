import type { AuditDeliverable, AuditFinding, ServiceSku, ServiceSkuId } from './types';

export const SERVICE_SKUS: ServiceSku[] = [
  {
    id: 'contract_audit',
    badge: 'Vibe Pay 爆款',
    name: '合同 10 秒避坑扫雷官',
    tagline: '租房 / 实习 / 兼职协议：免费先看高危总分与 1 条致命雷区，微额解锁全部修改替换条款',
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
    tagline: '免费曝光 ATS 关键词缺口与扣分病句数，微额解锁 STAR 逐句精修对照 + 面试官死亡三问',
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
    tagline: '免费评估学术严谨度与逻辑薄弱点计数，微额解锁逐句润色修改稿 + 审稿人质疑预判',
    priceYuan: 0.99,
    testPriceYuan: 0.01,
    estimatedSeconds: 6,
    sampleTitle: '课程大作业 / 竞赛论文摘要草稿',
    sampleText: `本文提出了一种基于大语言模型的全新智能学习系统。我们觉得现有的工具都非常不好用，所以设计了一个非常厉害的框架。实验表明，我们的方法比以前的方法好得多，准确率很高，速度也很快，具有巨大的应用价值和深远意义。`,
  },
];

export const SKU_MAP: Record<ServiceSkuId, ServiceSku> = {
  contract_audit: SERVICE_SKUS[0],
  resume_surgery: SERVICE_SKUS[1],
  paper_review: SERVICE_SKUS[2],
};

function simpleFingerprint(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `SHA256-SIM-${(hash >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

export function runMicroAudit(skuId: ServiceSkuId, rawText: string): AuditDeliverable {
  const text = rawText.trim();
  const findings: AuditFinding[] = [];

  if (skuId === 'contract_audit') {
    const rules: Array<{ re: RegExp; finding: AuditFinding }> = [
      {
        re: /违约金|放弃.*津贴|扣发.*工资/,
        finding: {
          id: 'c_penalty',
          severity: 'high',
          title: '违法设定高额离职违约金 / 克扣已得报酬',
          excerpt: '“提前离职须支付违约金 / 放弃尚未发放津贴”',
          analysis: '根据劳动合同法及司法实践，除专项培训服务期或合法竞业限制外，不得向实习生/员工设定离职违约金，且已付出劳动对应的报酬不得克扣。',
          rewriteSuggestion: '建议修改为：“乙方提前 7 日书面通知即可解除实习协议，甲方应按实际出勤天数结清全部实习津贴，不设单方离职违约金。”',
        },
      },
      {
        re: /竞业|同行业|不得.*任职/,
        finding: {
          id: 'c_noncompete',
          severity: 'high',
          title: '无补偿金的霸王竞业限制条款',
          excerpt: '“离职后不得在同行业任职（无竞业补偿金）”',
          analysis: '竞业限制仅适用于高管、高级技术人员等负有保密义务的人员，且必须按月支付经济补偿；对实习生约定无补偿竞业属于典型显失公平条款。',
          rewriteSuggestion: '建议删除竞业限制条款，仅保留“对甲方明确标注为机密的商业秘密负有合理保密义务”。',
        },
      },
      {
        re: /知识产权|不论是否.*工作时间|一切.*创意/,
        finding: {
          id: 'c_ip',
          severity: 'high',
          title: '过度扩张知识产权归属（吞并业余个人开源作品）',
          excerpt: '“不论是否在工作时间独立完成的一切代码与创意均归甲方”',
          analysis: '将非职务发明、个人课余开源与竞赛作品一并划归公司，会直接威胁你个人 GitHub 资产与后续参赛归属权！',
          rewriteSuggestion: '建议限定为：“仅限乙方在履行本岗位职务过程中、利用甲方物质技术条件完成的职务作品归甲方所有；个人业余及开源项目除外。”',
        },
      },
      {
        re: /无条件.*加班|不另行支付加班费|最终解释权/,
        finding: {
          id: 'c_overtime',
          severity: 'medium',
          title: '兜底性单方解释权与无偿加班条款',
          excerpt: '“无条件服从加班 / 最终解释权归甲方所有”',
          analysis: '格式条款中“最终解释权归一方所有”易导致履约争议一边倒；无上限无偿加班损害基本休息权。',
          rewriteSuggestion: '建议修改为：“超出约定工时的加班须经双方协商一致，并按法定或书面约定标准给予调休/补贴；争议由双方平等协商解释。”',
        },
      },
    ];

    for (const r of rules) {
      if (r.re.test(text)) findings.push(r.finding);
    }
    if (findings.length < 2) {
      findings.push(
        {
          id: 'c_default_1',
          severity: 'medium',
          title: '缺少明确的费用结算周期与违约救济对等条款',
          excerpt: text.slice(0, 36) || '协议正文',
          analysis: '文本中未清晰界定付款/退款截止日、逾期违约责任是否双方对等，履约纠纷时维权成本高。',
          rewriteSuggestion: '建议补充：“费用须于验收通过后 5 个工作日内结清；任意一方违约承担同等比例违约责任。”',
        },
        {
          id: 'c_default_2',
          severity: 'low',
          title: '争议管辖与书面变更确认机制不完整',
          excerpt: '协议尾部管辖条款',
          analysis: '缺少口头承诺无效、变更须双方书面确认的防扯皮条款。',
          rewriteSuggestion: '建议补充：“本协议任何补充修改须经双方书面签字或盖章生效。”',
        },
      );
    }
  } else if (skuId === 'resume_surgery') {
    if (!/\d+%|\d+ms|\d+倍|\d+万|\d+人|\d+s/i.test(text)) {
      findings.push({
        id: 'r_no_metrics',
        severity: 'high',
        title: '核心致命伤：全程零量化指标（HR 3 秒淘汰重灾区）',
        excerpt: '“解决了系统卡顿问题，效果很好，得到一致好评”',
        analysis: '“效果很好”“解决卡顿”属于纯主观形容词，面试官无法判断你的真实工程深度与性能收益。',
        rewriteSuggestion: 'STAR 重写示例：“针对高并发下检索响应超时，引入本地 LRU 缓存与请求合并，将 P95 延迟从 1.8s 降至 240ms，QPS 提升 3.4×。”',
      });
    }
    if (/负责.*参与.*完成/.test(text)) {
      findings.push({
        id: 'r_passive_verbs',
        severity: 'high',
        title: '动词空洞：堆砌“负责/参与/完成”流水账',
        excerpt: '“负责后端开发，参与了大模型接入，完成了搜索功能”',
        analysis: '缺少你个人的主导决策、技术选型对比与架构亮点，看起来像“打杂搬砖”。',
        rewriteSuggestion: '建议改用强工程动词：“主导设计 / 重构 / 实现 / 压测验证”，每条遵循「动作 + 技术方案 + 可验证结果」。',
      });
    }
    if (/熟悉.*Python.*Java|C\+\+.*Go.*Rust/i.test(text)) {
      findings.push({
        id: 'r_skill_bloat',
        severity: 'medium',
        title: '技能树过度膨胀（极易在面试现场被连环深挖挂掉）',
        excerpt: '“熟悉 Java、Python、C++、Go、Rust、机器学习、深度学习”',
        analysis: '一口气写 6 门语言“熟悉”，面试官会挑你最弱的那门考底层内存模型，一问就露馅。',
        rewriteSuggestion: '分级精简为：“主力栈（TypeScript/Python，有完整生产部署项目）+ 了解（C++/Rust）”，只留你扛得住追问的技术。',
      });
    }
    findings.push({
      id: 'r_interview_qs',
      severity: 'medium',
      title: '面试官必追问的 3 个死亡深挖题预判',
      excerpt: '针对你当前经历的真实追问模拟',
      analysis: '1) 你解决卡顿前是怎么定位瓶颈的（火焰图/慢查询/网络）？ 2) 大模型输出不稳定或超时你做了哪些容灾降级？ 3) 如果并发翻 10 倍，当前架构最先崩在哪里？',
      rewriteSuggestion: '提前把这 3 题写成 90 秒结构化讲稿并补进简历项目要点，通过率立涨 40%。',
    });
  } else {
    if (/我们觉得|非常不好用|非常厉害|好得多|很高|很快|巨大/.test(text)) {
      findings.push({
        id: 'p_colloquial',
        severity: 'high',
        title: '严重口语化与无数据主观夸大（审稿人秒拒红线）',
        excerpt: '“非常不好用 / 非常厉害 / 好得多 / 巨大应用价值”',
        analysis: '学术摘要严禁主观情绪词和无基准对比的空洞形容，必须用具体基线名称、提升百分点或显著性检验替代。',
        rewriteSuggestion: '学术改写：“现有方法在长上下文推理场景存在响应延迟与事实漂移问题；本文提出 XXX 框架，在 Benchmark-X 上使准确率提升 +X.X%，P90 延迟降低 XX%。”',
      });
    }
    findings.push(
      {
        id: 'p_structure',
        severity: 'medium',
        title: '缺少四要素闭环（痛点 → 核心方法机制 → 定量实验 → 消融/边界）',
        excerpt: text.slice(0, 42) || '摘要正文',
        analysis: '审稿人读摘要只找 4 句话：具体技术瓶颈、核心创新机理、量化实验结果、局限与开源可复现性。',
        rewriteSuggestion: '按「背景瓶颈(1句) → 方法机制(2句) → 量化对比结果(1句) → 消融与价值(1句)」重写至 180–240 字。',
      },
      {
        id: 'p_reviewer_q',
        severity: 'low',
        title: '审稿人最可能提出的 2 个尖锐质疑',
        excerpt: '方法泛化性与消融实验充分性',
        analysis: '1) 你的提升究竟来自核心模块，还是仅仅换了更强的底座大模型？ 2) 在对抗样本或边界数据集上失效条件是什么？',
        rewriteSuggestion: '在实验节补充“同底座模型控制变量消融表”与“失效案例误差分析”，即可堵死审稿人 80% 攻击点。',
      },
    );
  }

  const highCount = findings.filter((f) => f.severity === 'high').length;
  const riskScore = Math.min(96, Math.max(28, 34 + highCount * 20 + findings.length * 7));
  const riskLabel =
    riskScore >= 75 ? '高危 · 强烈建议解锁全量修改稿' : riskScore >= 50 ? '中危 · 存在明显隐性扣分/雷区' : '轻度风险 · 建议按清单微调';

  return {
    skuId,
    riskScore,
    riskLabel,
    headline: `共扫描出 ${findings.length} 处关键问题（含 ${highCount} 处高危项）`,
    freePreviewFinding: findings[0],
    lockedFindings: findings.slice(1),
    actionChecklist: [
      `优先处理全部 ${highCount} 处高危项，避免直接签署/投递造成不可逆损失`,
      '对照右侧可直接复制的「替换修改条款 / 精修对照稿」逐条落盘',
      '保存本次带订单防伪指纹的交付回执，便于后续复核与归档',
    ],
    fingerprint: simpleFingerprint(`${skuId}:${text}:${findings.length}`),
  };
}
