import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  evaluateWireSafety,
  hostAllowed,
  isPoliticalDigest,
  isSensitiveDigest,
} from '../src/server/wireSafety.ts';
import { ALWAYS_ON_TOPIC_SOURCE_IDS, WIRE_FEED_SOURCES } from '../src/server/wireIngest.ts';

describe('wire safety', () => {
  test('only curated reputable desks are configured', () => {
    assert.ok(WIRE_FEED_SOURCES.length >= 3);
    for (const s of WIRE_FEED_SOURCES) {
      assert.equal(s.reputable, true);
      assert.ok(s.allowedHosts.length > 0);
      assert.ok(s.tier === 'L1' || s.tier === 'L2' || s.tier === 'L3', `missing tier on ${s.id}`);
      assert.ok(s.language === 'en' || s.language === 'zh', `missing language on ${s.id}`);
    }
    assert.equal(
      WIRE_FEED_SOURCES.some((s) => /hacker news|solidot|google news/i.test(s.name)),
      false
    );
    const ids = WIRE_FEED_SOURCES.map((s) => s.id);
    assert.equal(ids[0], 'openai-news');
    for (const id of [
      'anthropic-news',
      'deepmind-blog',
      'arxiv-cs-ai',
      'arxiv-cs-cl',
      'arxiv-cs-ar',
      'huggingface-daily-papers',
      'mcp-releases',
      'a2a-releases',
      'vllm-releases',
      'sglang-releases',
      'semianalysis',
      'chipsandcheese',
      'nextplatform',
      'morethanmoore',
      'simonwillison',
      'cloudflare',
      'servethehome',
      'eetimes',
      'mit-tr',
      'ieee-spectrum-ai',
      'ieee-spectrum-semiconductors',
      'ieee-spectrum-robotics',
      'quanta',
      'ars-ai',
      'google-research',
      'ms-research',
      'bair',
      'semiengineering',
      'nvidia-devblog',
      'huggingface-blog',
      'lil-log',
      'interconnects',
    ]) {
      assert.ok(ids.includes(id), `missing source ${id}`);
    }
    const byId = new Map(WIRE_FEED_SOURCES.map((s) => [s.id, s]));
    assert.equal(byId.get('anthropic-news')?.tier, 'L1');
    assert.equal(byId.get('semianalysis')?.tier, 'L2');
    assert.equal(byId.get('qbitai')?.tier, 'L3');
    assert.equal(byId.get('cloudflare')?.requireTopicFilter, true);
    assert.equal(byId.get('ithome')?.requireTopicFilter, true);
    assert.equal(byId.get('qbitai')?.requireTopicFilter, true);
    assert.equal(byId.get('mit-tr')?.requireTopicFilter, true);
    const names = WIRE_FEED_SOURCES.map((s) => s.name);
    assert.equal(new Set(names).size, names.length);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('quanta'), false);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('mit-tr'), false);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('cloudflare'), false);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('ieee-spectrum-ai'), true);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('vllm-releases'), true);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('interconnects'), true);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('llama-cpp-releases'), false);
    assert.equal(ALWAYS_ON_TOPIC_SOURCE_IDS.has('nature-electronics'), false);
    assert.equal(
      WIRE_FEED_SOURCES.some((s) => s.id === 'llama-cpp-releases'),
      false,
      'llama.cpp CI build feed must stay retired'
    );
    assert.equal(
      WIRE_FEED_SOURCES.some((s) => s.id === 'nature-electronics'),
      false,
      'Nature Electronics feed must stay retired'
    );
  });

  test('host allowlist accepts desk domains only', () => {
    assert.equal(hostAllowed('https://www.technologyreview.com/2026/ai/', ['technologyreview.com']), true);
    assert.equal(hostAllowed('https://random.blog/post', ['technologyreview.com']), false);
    assert.equal(hostAllowed('not-a-url', ['openai.com']), false);
  });

  test('rejects political digests', () => {
    assert.equal(isPoliticalDigest('Election polling and AI ads', 'campaign trail'), true);
    assert.equal(isPoliticalDigest('两会代表谈人工智能监管', '政治议题'), true);
    assert.equal(isPoliticalDigest('OpenAI releases a new model API', 'benchmarks and latency'), false);
  });

  test('rejects sensitive digests', () => {
    assert.equal(isSensitiveDigest('Leaked password dump online', 'credentials'), true);
    assert.equal(isSensitiveDigest('DeepSeek open-sources a new LLM', 'weights on GitHub'), false);
  });

  test('evaluateWireSafety combines topical + domain + politics', () => {
    const ok = evaluateWireSafety({
      title: 'Anthropic ships Claude update for coding agents',
      summary: 'New tools for developers.',
      link: 'https://www.anthropic.com/news/claude-update',
      allowedHosts: ['anthropic.com'],
      topical: true,
    });
    assert.equal(ok.ok, true);

    const politics = evaluateWireSafety({
      title: 'White House AI executive order fight',
      summary: 'Congress and sanctions debate',
      link: 'https://www.anthropic.com/news/x',
      allowedHosts: ['anthropic.com'],
      topical: true,
    });
    assert.equal(politics.ok, false);
    if (!politics.ok) assert.equal(politics.reason, 'politics');

    const domain = evaluateWireSafety({
      title: 'AI chip news',
      summary: 'NVIDIA GPU',
      link: 'https://spam.example/ai',
      allowedHosts: ['anthropic.com'],
      topical: true,
    });
    assert.equal(domain.ok, false);
    if (!domain.ok) assert.equal(domain.reason, 'domain');
  });
});
