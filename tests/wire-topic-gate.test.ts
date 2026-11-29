import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  filterGithubReleaseItems,
  isGithubCiBuildRelease,
  isGithubPrerelease,
  parseRssItems,
  summarizeReleaseNotes,
} from '../src/server/wireIngest.ts';
import { evaluateTopicGate, passesTopicGate } from '../src/server/wireTopicGate.ts';

describe('topic gate', () => {
  test('whitelist admits core AI / chips / robotics signals', () => {
    assert.equal(passesTopicGate('vLLM 0.8 ships faster LLM inference', 'GPU batching'), true);
    assert.equal(passesTopicGate('新款人形机器人发布', '具身智能与 VLA 控制'), true);
    assert.equal(passesTopicGate('TSMC expands HBM packaging', 'semiconductor capacity'), true);
    assert.equal(passesTopicGate('MCP server for agent tools', 'Model Context Protocol'), true);
  });

  test('blacklist blocks consumer / auto sales / retail noise', () => {
    const phone = evaluateTopicGate('iPhone 厚度再降 0.5mm', '手机外观超薄配色');
    assert.equal(phone.ok, false);
    if (!phone.ok) assert.equal(phone.reason, 'blacklist');

    const auto = evaluateTopicGate('电动车 3 月销量创新高', '电驱量产交付破纪录');
    assert.equal(auto.ok, false);

    const retail = evaluateTopicGate('双十一电商 GMV 再创新高', '零售额统计');
    assert.equal(retail.ok, false);
  });

  test('whitelist miss rejects off-brief tech without core terms', () => {
    const miss = evaluateTopicGate('Office suite UI refresh', 'new ribbon icons and themes');
    assert.equal(miss.ok, false);
    if (!miss.ok) assert.equal(miss.reason, 'whitelist_miss');
  });
});

describe('GitHub Releases Atom helpers', () => {
  test('parses Atom entry / updated / link href and strips HTML entities', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/1/Release/2</id>
    <updated>2026-03-01T12:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/vllm-project/vllm/releases/tag/v0.9.0"/>
    <title>v0.9.0</title>
    <content type="html">&lt;p&gt;Stable release with faster inference.&lt;/p&gt;&amp;lt;code&amp;gt;demo&amp;lt;/code&amp;gt;</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/Release/3</id>
    <updated>2026-03-02T12:00:00Z</updated>
    <link href="https://github.com/vllm-project/vllm/releases/tag/v0.9.1-rc1" rel="alternate"/>
    <title>v0.9.1-rc1</title>
    <content type="html">Release candidate</content>
  </entry>
</feed>`;
    const items = parseRssItems(xml);
    assert.equal(items.length, 2);
    assert.equal(items[0].title, 'v0.9.0');
    assert.equal(items[0].link, 'https://github.com/vllm-project/vllm/releases/tag/v0.9.0');
    assert.match(items[0].published, /2026-03-01/);
    assert.match(items[0].summary, /faster inference/i);
    assert.ok(!items[0].summary.includes('<'), 'no HTML tags');
    assert.ok(!items[0].summary.includes('&lt;'), 'no entity residue');
    assert.match(items[0].summary, /demo/);
  });

  test('filters prereleases and summarizes changelog', () => {
    assert.equal(isGithubPrerelease('v0.9.1-rc1'), true);
    assert.equal(isGithubPrerelease('v1.0.0-beta.2'), true);
    assert.equal(isGithubPrerelease('nightly-2026-03-01'), true);
    assert.equal(isGithubPrerelease('v0.9.0'), false);

    const long = `# Changelog\n\n## Features\n\n- Faster decode path for LLM inference on H100.\n- Better continuous batching.\n- Docs refresh and CI tweaks.\n\n## Fixes\n\n- Memory leak in scheduler.\n` + 'x'.repeat(800);
    const brief = summarizeReleaseNotes(long, 200);
    assert.ok(brief.length <= 210);
    assert.ok(!brief.includes('<'), 'no HTML residue');
    assert.ok(!/#\s*Changelog/.test(brief));

    const filtered = filterGithubReleaseItems([
      {
        title: 'v0.9.0',
        link: 'https://github.com/vllm-project/vllm/releases/tag/v0.9.0',
        summary: long,
        guid: '1',
        published: '2026-03-01T00:00:00Z',
      },
      {
        title: 'v0.9.1-rc1',
        link: 'https://github.com/vllm-project/vllm/releases/tag/v0.9.1-rc1',
        summary: 'rc',
        guid: '2',
        published: '2026-03-02T00:00:00Z',
      },
    ]);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].title, 'v0.9.0');
    assert.ok(filtered[0].summary.length < long.length);
  });

  test('filters llama.cpp-style CI build tags', () => {
    assert.equal(isGithubCiBuildRelease('b12651'), true);
    assert.equal(
      isGithubCiBuildRelease(
        'b12653: ggml : update cmake MATH_LIBRARY check (#32864)',
        'https://github.com/ggml-org/llama.cpp/releases/tag/b12653'
      ),
      true
    );
    assert.equal(isGithubCiBuildRelease('v0.9.0'), false);
    assert.equal(
      isGithubCiBuildRelease('v0.9.0', 'https://github.com/vllm-project/vllm/releases/tag/v0.9.0'),
      false
    );

    const filtered = filterGithubReleaseItems([
      {
        title: 'b12651',
        link: 'https://github.com/ggml-org/llama.cpp/releases/tag/b12651',
        summary: 'github-actions build',
        guid: '1',
        published: '2026-11-23T00:00:00Z',
      },
      {
        title: 'v0.9.0',
        link: 'https://github.com/vllm-project/vllm/releases/tag/v0.9.0',
        summary: 'Stable release',
        guid: '2',
        published: '2026-03-01T00:00:00Z',
      },
    ]);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].title, 'v0.9.0');
  });
});
