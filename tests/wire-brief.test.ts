import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { composeWireBrief } from '../src/server/wireBrief.ts';
import {
  joinEditorialClause,
  lowercaseSentenceLead,
  needsBodyExtract,
  repairBrokenAcronymCase,
  sanitizeRssSummary,
  stripLeadingUiChrome,
} from '../src/server/wireSanitize.ts';

describe('wire brief rewrite', () => {
  test('produces structured paraphrased body with one-line source desk footer', async () => {
    const brief = await composeWireBrief({
      title: 'Open lab ships a new robotics benchmark',
      rssSummary:
        'Researchers released a public robotics benchmark covering manipulation tasks. The suite includes success rates and failure logs. Teams can compare agents under the same protocol. Additional protocol notes describe reset conditions and scoring windows for long-horizon trials across multiple robot embodiments.',
      sourceName: 'MIT Technology Review',
      link: 'https://www.technologyreview.com/example',
      lang: 'en',
    });
    assert.match(brief.bodyMd, /## Wire brief/);
    assert.match(brief.bodyMd, /Source desk: \*\*MIT Technology Review\*\* · \[origin link\]/);
    assert.doesNotMatch(brief.bodyMd, /## Source & notice/);
    assert.doesNotMatch(brief.bodyMd, /not a verbatim full-text reprint/i);
    assert.match(brief.bodyMd, /technologyreview\.com\/example/);
    assert.ok(brief.bodyMd.length > 180);
    assert.ok(brief.keyFacts.length >= 2);
    assert.ok(brief.tldr.length >= 2);
    assert.ok(brief.briefBody.length > 40);
    assert.ok(brief.impactScore >= 0);
    assert.ok(brief.summary.length > 40);
    assert.ok(brief.keyFacts.every((f) => !/verbatim|reprint|origin page/i.test(f)));
    assert.doesNotMatch(brief.bodyMd, /首页|RSS订阅|软媒魔方/);
  });

  test('Chinese brief uses 电讯正文 and single 来源台 line', async () => {
    const brief = await composeWireBrief({
      title: '开源具身评测集发布',
      rssSummary:
        '研究团队公开了一套机器人操作评测。评测包含成功率与失败记录。各方可按同一协议比较智能体表现。团队表示将持续更新任务集，便于社区对齐评测口径。公开材料还给出了若干操作任务的基线分数与失败模式分类。',
      sourceName: '量子位',
      link: 'https://www.qbitai.com/example',
      lang: 'zh',
      pageExtract:
        '首页 IT圈 最会买 设置 日夜间 研究团队公开了一套机器人操作评测。评测包含成功率与失败记录。各方可按同一协议比较智能体表现。',
    });
    assert.match(brief.bodyMd, /## 电讯正文/);
    assert.match(brief.bodyMd, /来源台：\*\*量子位\*\* · \[原文链接\]/);
    assert.doesNotMatch(brief.bodyMd, /## 来源与声明/);
    assert.doesNotMatch(brief.bodyMd, /不是原文全文转载/);
    assert.doesNotMatch(brief.bodyMd, /IT圈|最会买|日夜间/);
    assert.ok(brief.bodyMd.length > 120);
    assert.ok(brief.tldr.every((f) => !/全文转载|原文为准/.test(f)));
  });

  test('sanitizer strips junk RSS and repairs lVMH casing', () => {
    assert.equal(sanitizeRssSummary('Brought to you by Acme. Sign up for our newsletter.'), '');
    assert.equal(needsBodyExtract('Read more at example.com'), true);
    assert.equal(repairBrokenAcronymCase("lVMH's AI lab opens"), "LVMH's AI lab opens");
    assert.equal(lowercaseSentenceLead("LVMH's AI lab opens"), "LVMH's AI lab opens");
    assert.equal(lowercaseSentenceLead('Researchers released a suite'), 'researchers released a suite');
  });

  test('strips Share UI chrome without clipping Safeguards', () => {
    assert.equal(stripLeadingUiChrome('Share Safeguards for frontier models'), 'Safeguards for frontier models');
    assert.equal(stripLeadingUiChrome('ShareSafeguards for frontier models'), 'Safeguards for frontier models');
    assert.equal(lowercaseSentenceLead('ShareSafeguards for frontier models'), 'safeguards for frontier models');
    assert.match(
      joinEditorialClause('According to public reporting via Desk, ', 'ShareSafeguards for frontier models'),
      /^According to public reporting via Desk, safeguards for frontier models$/
    );
    const joined = joinEditorialClause(
      'According to public reporting via Desk, ',
      'Safeguards for frontier models'
    );
    assert.match(joined, /\bsafeguards for frontier models$/);
    assert.doesNotMatch(joined, /\bafeguards\b/);
  });
});
