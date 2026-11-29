/**
 * Silicon View Engine — Carbon UI ↔ Silicon Raw
 * Isolated IIFE. Prefix: slx- / #slx-*
 * Zero intrusion into host page structure/styles beyond mount tags.
 */
(function slxSiliconViewEngine(global) {
  'use strict';

  if (global.__SLX_SILICON_ENGINE__) return;
  global.__SLX_SILICON_ENGINE__ = true;

  var PROTOCOL_VER = 'SLX-NATIVE/2.7';
  var SISTER_ARCHIVE = 'archive2050.xyz';
  var SISTER_URL = 'https://archive2050.xyz';
  var SCRAMBLE_CHARS = '0123456789ABCDEF<>[]{}/*-+=_~|;:SILINEX';
  var TRANSITION_MS = 580;
  var SCRAMBLE_MS = 550;
  var LOCALE_STORAGE = 'nexus_locale';
  var AGENT_TELEMETRY_URL = '/api/agent/telemetry';

  var MESSAGES = {
    en: {
      switchToSilicon: 'SILICON VIEW',
      switchToCarbon: 'CARBON VIEW',
      ariaToSilicon: 'Switch to Silicon Raw',
      ariaToCarbon: 'Switch to Carbon UI',
      titleToSilicon: 'Open Silicon Raw view (Shift+S)',
      titleToCarbon: 'Return to Carbon UI (Shift+S)',
      viewportAria: 'Silicon Raw viewport',
      vpTitle: 'SILINEX · ',
      vpTitleAccent: 'SILICON_RAW',
      idle: 'idle',
      copyJson: 'Copy JSON',
      copied: 'COPIED',
      exitCarbon: 'Exit · Carbon',
      panel01: 'TELEMETRY & LINK GRAPH',
      panel02: 'SEMANTIC PAYLOAD',
      panel03: 'PROTOCOL SURFACES',
      linkGraph: 'LINK_GRAPH · AUTO_CRAWL',
      semanticPayload: 'SEMANTIC_PAYLOAD · DOM_EXTRACT',
      protocolSurfaces: 'PROTOCOL_SURFACES · AGENT_ENDPOINTS',
      jsonLd: 'JSON_LD · EMBEDDED',
      noLinks: 'NO_HREF_NODES',
      noBlocks: 'NO_SEMANTIC_BLOCKS',
      noJsonLd: 'NO_JSON_LD',
      edge: 'EDGE',
      agentLog: 'AGENT_NEGOTIATION · LIVE',
      noAgentLog: 'NO_AGENT_VISITS',
      sigOk: 'SIG_OK',
      sigBad: 'SIG_FAIL',
      unsigned: 'UNSIGNED',
    },
    zh: {
      switchToSilicon: '硅基视图',
      switchToCarbon: '碳基视图',
      ariaToSilicon: '切换到硅基视图',
      ariaToCarbon: '切换到碳基视图',
      titleToSilicon: '打开硅基视图（Shift+S）',
      titleToCarbon: '返回碳基视图（Shift+S）',
      viewportAria: '硅基原始视图',
      vpTitle: 'SILINEX · ',
      vpTitleAccent: '硅基原始',
      idle: '待命',
      copyJson: '复制 JSON',
      copied: '已复制',
      exitCarbon: '退出 · 碳基',
      panel01: '遥测与链路图',
      panel02: '语义载荷',
      panel03: '协议表面',
      linkGraph: '链路图 · 自动抓取',
      semanticPayload: '语义载荷 · DOM 提取',
      protocolSurfaces: '协议表面 · Agent 端点',
      jsonLd: 'JSON-LD · 内嵌',
      noLinks: '无链接节点',
      noBlocks: '无语义块',
      noJsonLd: '无 JSON-LD',
      edge: '边',
      agentLog: '智能体协商 · 实时',
      noAgentLog: '暂无 Agent 访问',
      sigOk: '签名✓',
      sigBad: '签名✗',
      unsigned: '未签名',
    },
  };

  var state = {
    mode: 'carbon',
    locale: 'en',
    transitioning: false,
    payload: null,
    agentLog: null,
    scrambleRaf: 0,
    transitionRaf: 0,
  };

  function detectLocale() {
    try {
      var params = new URLSearchParams(location.search);
      var q = params.get('lang');
      if (q === 'zh' || q === 'en') return q;
    } catch (_) {
      /* ignore */
    }
    try {
      var stored = localStorage.getItem(LOCALE_STORAGE);
      if (stored === 'zh' || stored === 'en') return stored;
    } catch (_) {
      /* ignore */
    }
    var htmlLang = (document.documentElement.lang || '').toLowerCase();
    if (htmlLang.indexOf('zh') === 0) return 'zh';
    return 'en';
  }

  function t(key) {
    var pack = MESSAGES[state.locale] || MESSAGES.en;
    return pack[key] != null ? pack[key] : MESSAGES.en[key] || key;
  }

  function setLocale(next) {
    if (next !== 'zh' && next !== 'en') return;
    if (state.locale === next) return;
    state.locale = next;
    applyLocaleChrome();
    updateSwitcher();
    if (state.mode === 'silicon' && state.payload) {
      fillPanels(state.payload);
    }
  }

  var els = {
    switcher: null,
    viewport: null,
    overlay: null,
    panelBodies: [],
  };

  function qs(sel, root) {
    return (root || document).querySelector(sel);
  }

  function isEditableTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function prefersReducedMotion() {
    try {
      return global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {
      return false;
    }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function estimateTokens(text) {
    var n = String(text || '').length;
    return Math.max(1, Math.ceil(n / 4));
  }

  function isSlxNode(node) {
    if (!node || node.nodeType !== 1) return false;
    var id = node.id || '';
    if (id.indexOf('slx-') === 0) return true;
    if (node.classList && node.classList.contains('slx-root-ignore')) return true;
    return false;
  }

  function shouldSkip(el) {
    if (!el || el.nodeType !== 1) return true;
    var tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript' || tag === 'template') {
      return true;
    }
    if (isSlxNode(el)) return true;
    return false;
  }

  function walkText(root, sink) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (node.nodeType === 3) {
          var p = node.parentElement;
          if (!p || shouldSkip(p)) return NodeFilter.FILTER_REJECT;
          if (p.closest && p.closest('#slx-mode-switcher, #slx-silicon-viewport, #slx-scan-overlay')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
        if (shouldSkip(node)) return NodeFilter.FILTER_REJECT;
        if (node.id && String(node.id).indexOf('slx-') === 0) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    var n;
    while ((n = walker.nextNode())) {
      var t = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (t) sink.push(t);
    }
  }

  function collectLinks(root) {
    var out = [];
    var seen = Object.create(null);
    var anchors = root.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      if (shouldSkip(a) || isSlxNode(a) || (a.closest && a.closest('#slx-mode-switcher, #slx-silicon-viewport, #slx-scan-overlay'))) {
        continue;
      }
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#') continue;
      var abs;
      try {
        abs = new URL(href, global.location.href).href;
      } catch (_) {
        continue;
      }
      if (seen[abs]) continue;
      seen[abs] = true;
      var label = (a.textContent || '').replace(/\s+/g, ' ').trim() || abs;
      out.push({ href: abs, label: label.slice(0, 120) });
      if (out.length >= 48) break;
    }
    return out;
  }

  function collectSemanticBlocks(root) {
    var blocks = [];
    var selectors = 'h1,h2,h3,article,li.deep-card,.hero-editorial,.wire-card,[data-slug],main p';
    var nodes = root.querySelectorAll(selectors);
    var seen = Object.create(null);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (shouldSkip(el) || (el.closest && el.closest('#slx-mode-switcher, #slx-silicon-viewport, #slx-scan-overlay'))) {
        continue;
      }
      var text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 8) continue;
      var key = text.slice(0, 80);
      if (seen[key]) continue;
      seen[key] = true;
      var tag = el.tagName.toLowerCase();
      var role = tag;
      if (el.classList && el.classList.contains('hero-editorial')) role = 'hero';
      if (el.getAttribute('data-slug')) role = 'dispatch';
      blocks.push({
        role: role,
        text: text.slice(0, 420),
        slug: el.getAttribute('data-slug') || null,
      });
      if (blocks.length >= 36) break;
    }
    return blocks;
  }

  function collectProtocolSurfaces() {
    var surfaces = [];
    var seen = Object.create(null);

    function add(kind, href, note) {
      if (!href || seen[href]) return;
      seen[href] = true;
      surfaces.push({ kind: kind, href: href, note: note || '' });
    }

    var links = document.querySelectorAll('link[rel], a[href]');
    for (var i = 0; i < links.length; i++) {
      var node = links[i];
      if (node.closest && node.closest('#slx-silicon-viewport, #slx-mode-switcher, #slx-scan-overlay')) continue;
      var href = node.getAttribute('href');
      if (!href) continue;
      var abs;
      try {
        abs = new URL(href, location.href).href;
      } catch (_) {
        continue;
      }
      var rel = (node.getAttribute('rel') || '').toLowerCase();
      var type = (node.getAttribute('type') || '').toLowerCase();
      if (rel.indexOf('alternate') !== -1 || /feed\.json|feed\.xml|llms\.txt|agent-card|\.json$|\.md$/i.test(href)) {
        add('alternate', abs, type || rel || 'discovery');
      }
    }

    add('endpoint', new URL('/llms.txt', location.origin).href, 'station spec');
    add('endpoint', new URL('/feed.json', location.origin).href, 'JSON Feed 1.1');
    add('endpoint', new URL('/.well-known/agent-card.json', location.origin).href, 'agent card');
    add('endpoint', new URL('/mcp', location.origin).href, 'MCP Streamable HTTP');
    add('endpoint', new URL('/api', location.origin).href, 'Bearer API root');
    add('sister', SISTER_URL, 'SISTER_ARCHIVE');

    var ld = [];
    var scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (var j = 0; j < scripts.length; j++) {
      try {
        ld.push(JSON.parse(scripts[j].textContent || 'null'));
      } catch (_) {
        /* ignore malformed */
      }
    }

    return { surfaces: surfaces, jsonLd: ld };
  }

  function scanPage() {
    var htmlBytes = document.documentElement ? document.documentElement.outerHTML.length : 0;
    var texts = [];
    walkText(document.body, texts);
    var plain = texts.join('\n');
    var plainBytes = plain.length;
    var compression =
      htmlBytes > 0 ? Math.max(0, Math.min(99.9, (1 - plainBytes / htmlBytes) * 100)) : 0;

    var links = collectLinks(document.body);
    var blocks = collectSemanticBlocks(document.body);
    var protocol = collectProtocolSurfaces();

    return {
      protocolVer: PROTOCOL_VER,
      hostNode: location.host || 'localhost',
      path: location.pathname + location.search,
      estTokens: estimateTokens(plain),
      domCompression: compression,
      htmlBytes: htmlBytes,
      plainBytes: plainBytes,
      sisterArchive: SISTER_ARCHIVE,
      sisterUrl: SISTER_URL,
      links: links,
      blocks: blocks,
      protocol: protocol,
      extractedText: plain.slice(0, 12000),
      scannedAt: new Date().toISOString(),
    };
  }

  function renderAgentLog(items) {
    var html =
      '<div class="slx-section-label">' +
      escapeHtml(t('agentLog')) +
      '</div><ul class="slx-link-list slx-agent-log">';
    if (!items || !items.length) {
      html += '<li class="slx-empty">' + escapeHtml(t('noAgentLog')) + '</li>';
    } else {
      for (var i = 0; i < Math.min(5, items.length); i++) {
        var row = items[i];
        var lod = (row.lod || row.kind || '?').toString().toUpperCase();
        var tok = row.tokens_est != null ? '≈' + row.tokens_est + ' tok' : '—';
        var sig = t('unsigned');
        if (row.signed) {
          if (row.verified === true) sig = t('sigOk');
          else if (row.verified === false) sig = t('sigBad');
          else sig = 'SIGNED';
        }
        html +=
          '<li><span class="slx-chip">' +
          escapeHtml(lod) +
          '</span><span class="slx-chip">' +
          escapeHtml(tok) +
          '</span><span class="slx-chip">' +
          escapeHtml(sig) +
          '</span><div style="color:var(--slx-muted);margin-top:4px;font-size:10px">' +
          escapeHtml(String(row.path || '')) +
          ' · ' +
          escapeHtml(String(row.created_at || '').slice(0, 19)) +
          '</div></li>';
      }
    }
    html += '</ul>';
    return html;
  }

  function fetchAgentTelemetry() {
    return fetch(AGENT_TELEMETRY_URL, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('telemetry ' + res.status);
        return res.json();
      })
      .then(function (data) {
        state.agentLog = (data && data.items) || [];
        return state.agentLog;
      })
      .catch(function () {
        state.agentLog = state.agentLog || [];
        return state.agentLog;
      });
  }

  function renderTelemetry(payload) {
    var kv =
      '<dl class="slx-kv">' +
      '<dt>PROTOCOL_VER</dt><dd>' +
      escapeHtml(payload.protocolVer) +
      '</dd>' +
      '<dt>HOST_NODE</dt><dd>' +
      escapeHtml(payload.hostNode) +
      '</dd>' +
      '<dt>PATH</dt><dd>' +
      escapeHtml(payload.path) +
      '</dd>' +
      '<dt>EST_TOKENS</dt><dd>' +
      escapeHtml(String(payload.estTokens)) +
      '</dd>' +
      '<dt>DOM_COMPRESSION</dt><dd>' +
      escapeHtml(payload.domCompression.toFixed(1) + '%') +
      ' <span style="color:var(--slx-muted)">(html ' +
      escapeHtml(String(payload.htmlBytes)) +
      ' → text ' +
      escapeHtml(String(payload.plainBytes)) +
      ')</span></dd>' +
      '<dt>SISTER_ARCHIVE</dt><dd><a href="' +
      escapeHtml(payload.sisterUrl) +
      '" target="_blank" rel="noopener noreferrer" style="color:var(--slx-accent-bright)">' +
      escapeHtml(payload.sisterArchive) +
      '</a></dd>' +
      '<dt>SCANNED_AT</dt><dd>' +
      escapeHtml(payload.scannedAt) +
      '</dd>' +
      '</dl>';

    var agentHtml = renderAgentLog(state.agentLog);

    var list =
      '<div class="slx-section-label">' +
      escapeHtml(t('linkGraph')) +
      '</div><ul class="slx-link-list">';
    if (!payload.links.length) {
      list += '<li class="slx-empty">' + escapeHtml(t('noLinks')) + '</li>';
    } else {
      for (var i = 0; i < payload.links.length; i++) {
        var L = payload.links[i];
        list +=
          '<li><span class="slx-chip">' +
          escapeHtml(t('edge')) +
          '</span><a href="' +
          escapeHtml(L.href) +
          '">' +
          escapeHtml(L.label) +
          '</a><div style="color:var(--slx-muted);margin-top:4px;font-size:10px">' +
          escapeHtml(L.href) +
          '</div></li>';
      }
    }
    list += '</ul>';
    return kv + agentHtml + list;
  }

  function renderSemantic(payload) {
    var html =
      '<div class="slx-section-label">' +
      escapeHtml(t('semanticPayload')) +
      '</div><ul class="slx-block-list">';
    if (!payload.blocks.length) {
      html += '<li class="slx-empty">' + escapeHtml(t('noBlocks')) + '</li>';
    } else {
      for (var i = 0; i < payload.blocks.length; i++) {
        var b = payload.blocks[i];
        html +=
          '<li><span class="slx-chip">' +
          escapeHtml(String(b.role).toUpperCase()) +
          '</span>' +
          (b.slug ? '<span class="slx-chip">/' + escapeHtml(b.slug) + '</span>' : '') +
          '<div class="slx-pre slx-scramble-target">' +
          escapeHtml(b.text) +
          '</div></li>';
      }
    }
    html += '</ul>';
    return html;
  }

  function renderProtocol(payload) {
    var html =
      '<div class="slx-section-label">' +
      escapeHtml(t('protocolSurfaces')) +
      '</div><ul class="slx-link-list">';
    var surfaces = payload.protocol.surfaces;
    for (var i = 0; i < surfaces.length; i++) {
      var s = surfaces[i];
      html +=
        '<li><span class="slx-chip">' +
        escapeHtml(s.kind.toUpperCase()) +
        '</span><a href="' +
        escapeHtml(s.href) +
        '">' +
        escapeHtml(s.href.replace(/^https?:\/\//, '')) +
        '</a>' +
        (s.note
          ? '<div style="color:var(--slx-muted);margin-top:4px;font-size:10px">' +
            escapeHtml(s.note) +
            '</div>'
          : '') +
        '</li>';
    }
    html += '</ul>';

    html += '<div class="slx-section-label">' + escapeHtml(t('jsonLd')) + '</div>';
    if (payload.protocol.jsonLd && payload.protocol.jsonLd.length) {
      html +=
        '<pre class="slx-pre slx-scramble-target">' +
        escapeHtml(JSON.stringify(payload.protocol.jsonLd, null, 2).slice(0, 6000)) +
        '</pre>';
    } else {
      html += '<p class="slx-empty">' + escapeHtml(t('noJsonLd')) + '</p>';
    }
    return html;
  }

  function fillPanels(payload) {
    var bodies = els.viewport.querySelectorAll('[data-slx-panel-body]');
    if (bodies[0]) bodies[0].innerHTML = renderTelemetry(payload);
    if (bodies[1]) bodies[1].innerHTML = renderSemantic(payload);
    if (bodies[2]) bodies[2].innerHTML = renderProtocol(payload);
    els.panelBodies = Array.prototype.slice.call(bodies);
  }

  function randomGlyph() {
    return SCRAMBLE_CHARS.charAt((Math.random() * SCRAMBLE_CHARS.length) | 0);
  }

  function scrambleTargets(root, durationMs) {
    if (prefersReducedMotion()) return;
    var nodes = root.querySelectorAll('.slx-scramble-target, .slx-kv dd, .slx-link-list a');
    var jobs = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var finalText = el.textContent || '';
      if (!finalText) continue;
      el.classList.add('slx-scramble');
      el.classList.remove('slx-locked');
      jobs.push({ el: el, finalText: finalText, len: finalText.length });
    }
    if (!jobs.length) return;

    var start = performance.now();
    if (state.scrambleRaf) cancelAnimationFrame(state.scrambleRaf);

    function frame(now) {
      var t = Math.min(1, (now - start) / durationMs);
      for (var j = 0; j < jobs.length; j++) {
        var job = jobs[j];
        var lockCount = Math.floor(job.len * t);
        var out = '';
        for (var k = 0; k < job.len; k++) {
          if (k < lockCount) out += job.finalText.charAt(k);
          else out += randomGlyph();
        }
        job.el.textContent = out;
        if (t >= 1) {
          job.el.classList.add('slx-locked');
          job.el.classList.remove('slx-scramble');
        }
      }
      if (t < 1) state.scrambleRaf = requestAnimationFrame(frame);
      else state.scrambleRaf = 0;
    }
    state.scrambleRaf = requestAnimationFrame(frame);
  }

  function runTransitionFlash(done) {
    var overlay = els.overlay;
    var line = qs('.slx-scanline', overlay);
    var glitch = qs('.slx-glitch', overlay);
    if (!overlay || !line) {
      done();
      return;
    }

    if (prefersReducedMotion()) {
      overlay.classList.remove('slx-active');
      done();
      return;
    }

    overlay.classList.add('slx-active');
    overlay.style.opacity = '1';
    var start = performance.now();
    if (state.transitionRaf) cancelAnimationFrame(state.transitionRaf);

    function frame(now) {
      var t = Math.min(1, (now - start) / TRANSITION_MS);
      var y = t * (global.innerHeight + 40);
      line.style.transform = 'translate3d(0,' + y + 'px,0)';
      line.style.opacity = String(1 - Math.abs(t - 0.5) * 1.2);
      if (glitch) {
        var flash = t > 0.35 && t < 0.55 ? 0.55 : t > 0.2 && t < 0.75 ? 0.18 : 0;
        glitch.style.opacity = String(flash);
        glitch.style.transform = 'translate3d(' + ((Math.random() * 6 - 3) | 0) + 'px,0,0)';
      }
      if (t < 1) {
        state.transitionRaf = requestAnimationFrame(frame);
      } else {
        overlay.style.opacity = '0';
        overlay.classList.remove('slx-active');
        line.style.transform = 'translate3d(0,-2px,0)';
        if (glitch) {
          glitch.style.opacity = '0';
          glitch.style.transform = 'none';
        }
        state.transitionRaf = 0;
        done();
      }
    }
    state.transitionRaf = requestAnimationFrame(frame);
  }

  function updateSwitcher() {
    if (!els.switcher) return;
    els.switcher.setAttribute('data-slx-mode', state.mode);
    els.switcher.setAttribute('data-slx-locale', state.locale);
    var label = state.mode === 'silicon' ? t('switchToCarbon') : t('switchToSilicon');
    els.switcher.innerHTML =
      '<span class="slx-led" aria-hidden="true"></span>' +
      '<span class="slx-switcher-label"><span class="slx-mode-active">' +
      escapeHtml(label) +
      '</span></span>';
    els.switcher.setAttribute(
      'aria-label',
      state.mode === 'silicon' ? t('ariaToCarbon') : t('ariaToSilicon')
    );
    els.switcher.setAttribute('aria-pressed', state.mode === 'silicon' ? 'true' : 'false');
    els.switcher.title = state.mode === 'silicon' ? t('titleToCarbon') : t('titleToSilicon');
  }

  function applyLocaleChrome() {
    if (!els.viewport) return;
    els.viewport.setAttribute('aria-label', t('viewportAria'));
    els.viewport.setAttribute('lang', state.locale === 'zh' ? 'zh-CN' : 'en');
    var title = qs('.slx-vp-title', els.viewport);
    if (title) {
      title.innerHTML = escapeHtml(t('vpTitle')) + '<span>' + escapeHtml(t('vpTitleAccent')) + '</span>';
    }
    var meta = qs('[data-slx-vp-meta]', els.viewport);
    if (meta && (!meta.textContent || meta.textContent === 'idle' || meta.textContent === '待命')) {
      meta.textContent = t('idle');
    }
    var copyBtn = qs('[data-slx-copy]', els.viewport);
    if (copyBtn) copyBtn.textContent = t('copyJson');
    var exitBtn = qs('[data-slx-exit]', els.viewport);
    if (exitBtn) exitBtn.textContent = t('exitCarbon');
    var heads = els.viewport.querySelectorAll('[data-slx-panel-head]');
    if (heads[0]) heads[0].innerHTML = '<strong>[01]</strong> ' + escapeHtml(t('panel01'));
    if (heads[1]) heads[1].innerHTML = '<strong>[02]</strong> ' + escapeHtml(t('panel02'));
    if (heads[2]) heads[2].innerHTML = '<strong>[03]</strong> ' + escapeHtml(t('panel03'));
  }

  function placeSwitcher(switcher) {
    // Phone: sticky header slot (Logo + switch + hamburger).
    // Wider viewports: protocol ticker DISCOVERY strip with llms.txt / feed.json.
    var narrow = false;
    try {
      narrow = window.matchMedia('(max-width: 768px)').matches;
    } catch (_) {
      narrow = false;
    }
    var headerSlot =
      document.getElementById('slx-header-switch-slot') ||
      document.querySelector('.header-switch-slot');
    var hosts = narrow
      ? [
          headerSlot,
          document.querySelector('.protocol-ticker .ticker-disco'),
          document.querySelector('.protocol-ticker'),
          document.querySelector('nav.channel-tabs'),
          document.querySelector('.site-header nav.primary'),
          document.querySelector('header.site-header nav'),
        ]
      : [
          document.querySelector('.protocol-ticker .ticker-disco'),
          document.querySelector('.protocol-ticker'),
          document.querySelector('nav.channel-tabs'),
          document.querySelector('.site-header nav.primary'),
          document.querySelector('header.site-header nav'),
          headerSlot,
        ];
    for (var i = 0; i < hosts.length; i++) {
      var host = hosts[i];
      if (!host) continue;
      if (switcher.parentNode !== host) {
        if (host.classList && host.classList.contains('ticker-disco')) {
          if (!host.querySelector('.slx-ticker-sep')) {
            var sep = document.createElement('span');
            sep.className = 'slx-ticker-sep';
            sep.setAttribute('aria-hidden', 'true');
            sep.textContent = ' · ';
            host.appendChild(sep);
          }
        }
        host.appendChild(switcher);
      }
      switcher.classList.toggle(
        'slx-switcher--ticker',
        !!(host.closest && host.closest('.protocol-ticker'))
      );
      switcher.classList.toggle(
        'slx-switcher--header',
        !!(
          (host.classList && host.classList.contains('header-switch-slot')) ||
          host.id === 'slx-header-switch-slot'
        )
      );
      switcher.classList.remove('slx-switcher--fallback');
      var orphan = document.getElementById('slx-switcher-host');
      if (orphan && orphan.parentNode) orphan.parentNode.removeChild(orphan);
      return true;
    }
    return false;
  }

  function placeSwitcherFallback(switcher) {
    if (placeSwitcher(switcher)) return;
    var host = document.getElementById('slx-switcher-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'slx-switcher-host';
      host.className = 'slx-switcher-host';
      var footer = document.querySelector('footer.site-footer');
      if (footer && footer.parentNode) {
        footer.parentNode.insertBefore(host, footer);
      } else {
        document.body.appendChild(host);
      }
    }
    switcher.classList.add('slx-switcher--fallback');
    host.appendChild(switcher);
  }

  function scheduleSwitcherPlacement(switcher) {
    if (placeSwitcher(switcher)) return;
    placeSwitcherFallback(switcher);
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (placeSwitcher(switcher) || tries >= 50) clearInterval(timer);
    }, 120);
  }

  function setUrlViewParam(silicon) {
    try {
      var url = new URL(location.href);
      if (silicon) url.searchParams.set('view', 'silicon');
      else url.searchParams.delete('view');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (_) {
      /* ignore */
    }
  }

  function enterSilicon() {
    if (state.mode === 'silicon' || state.transitioning) return;
    state.transitioning = true;
    var payload = scanPage();
    state.payload = payload;
    fillPanels(payload);
    fetchAgentTelemetry().then(function () {
      if (state.mode === 'silicon' || state.transitioning) {
        if (state.payload) fillPanels(state.payload);
      }
    });

    var meta = qs('[data-slx-vp-meta]', els.viewport);
    if (meta) {
      meta.textContent =
        payload.hostNode + ' · ' + payload.estTokens + ' tok · cmp ' + payload.domCompression.toFixed(1) + '%';
    }

    runTransitionFlash(function () {
      els.viewport.classList.add('slx-open');
      document.body.classList.add('slx-silicon-active');
      state.mode = 'silicon';
      updateSwitcher();
      setUrlViewParam(true);
      scrambleTargets(els.viewport, SCRAMBLE_MS);
      state.transitioning = false;
    });
  }

  function exitSilicon() {
    if (state.mode !== 'silicon' || state.transitioning) return;
    state.transitioning = true;
    runTransitionFlash(function () {
      els.viewport.classList.remove('slx-open');
      document.body.classList.remove('slx-silicon-active');
      state.mode = 'carbon';
      updateSwitcher();
      setUrlViewParam(false);
      state.transitioning = false;
    });
  }

  function toggleMode() {
    if (state.mode === 'silicon') exitSilicon();
    else enterSilicon();
  }

  function copyPayload() {
    if (!state.payload) state.payload = scanPage();
    var json = JSON.stringify(
      {
        protocol: state.payload.protocolVer,
        host: state.payload.hostNode,
        path: state.payload.path,
        est_tokens: state.payload.estTokens,
        dom_compression: state.payload.domCompression,
        sister_archive: state.payload.sisterArchive,
        links: state.payload.links,
        semantic: state.payload.blocks,
        surfaces: state.payload.protocol.surfaces,
        json_ld: state.payload.protocol.jsonLd,
        scanned_at: state.payload.scannedAt,
      },
      null,
      2
    );
    var btn = qs('[data-slx-copy]', els.viewport);
    function ok() {
      if (!btn) return;
      btn.textContent = t('copied');
      setTimeout(function () {
        btn.textContent = t('copyJson');
      }, 1200);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(json).then(ok).catch(function () {
        fallbackCopy(json);
        ok();
      });
    } else {
      fallbackCopy(json);
      ok();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (_) {
      /* ignore */
    }
    document.body.removeChild(ta);
  }

  function mountDom() {
    if (document.getElementById('slx-mode-switcher')) return;

    var switcher = document.createElement('button');
    switcher.type = 'button';
    switcher.id = 'slx-mode-switcher';
    switcher.setAttribute('data-slx-mode', 'carbon');

    var overlay = document.createElement('div');
    overlay.id = 'slx-scan-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = '<div class="slx-glitch"></div><div class="slx-scanline"></div>';

    var viewport = document.createElement('div');
    viewport.id = 'slx-silicon-viewport';
    viewport.setAttribute('role', 'dialog');
    viewport.setAttribute('aria-modal', 'true');
    viewport.innerHTML =
      '<div class="slx-vp-header">' +
      '<div>' +
      '<p class="slx-vp-title"></p>' +
      '<div class="slx-vp-meta" data-slx-vp-meta></div>' +
      '</div>' +
      '<div class="slx-vp-actions">' +
      '<button type="button" class="slx-btn" data-slx-copy></button>' +
      '<button type="button" class="slx-btn" data-slx-exit></button>' +
      '</div>' +
      '</div>' +
      '<div class="slx-grid">' +
      '<section class="slx-panel">' +
      '<div class="slx-panel-head" data-slx-panel-head></div>' +
      '<div class="slx-panel-body" data-slx-panel-body></div>' +
      '</section>' +
      '<section class="slx-panel">' +
      '<div class="slx-panel-head" data-slx-panel-head></div>' +
      '<div class="slx-panel-body" data-slx-panel-body></div>' +
      '</section>' +
      '<section class="slx-panel">' +
      '<div class="slx-panel-head" data-slx-panel-head></div>' +
      '<div class="slx-panel-body" data-slx-panel-body></div>' +
      '</section>' +
      '</div>';

    // Overlay + viewport stay on body; switcher lives in ticker discovery strip.
    document.body.appendChild(overlay);
    document.body.appendChild(viewport);
    scheduleSwitcherPlacement(switcher);

    els.switcher = switcher;
    els.overlay = overlay;
    els.viewport = viewport;
    applyLocaleChrome();
    updateSwitcher();

    switcher.addEventListener('click', function (e) {
      e.preventDefault();
      toggleMode();
    });
    viewport.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      if (t.getAttribute('data-slx-exit') !== null) {
        e.preventDefault();
        exitSilicon();
      } else if (t.getAttribute('data-slx-copy') !== null) {
        e.preventDefault();
        copyPayload();
      }
    });
    try {
      var mq = window.matchMedia('(max-width: 768px)');
      var onMq = function () {
        placeSwitcher(switcher);
      };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    } catch (_) {
      /* ignore */
    }
  }

  function bindKeys() {
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.mode === 'silicon') {
        e.preventDefault();
        exitSilicon();
        return;
      }
      if (e.key !== 'S' && e.key !== 's') return;
      if (!e.shiftKey) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      toggleMode();
    });
  }

  function bindLocaleWatch() {
    // SPA language switch updates html[lang] + localStorage without full reload.
    try {
      var obs = new MutationObserver(function () {
        setLocale(detectLocale());
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    } catch (_) {
      /* ignore */
    }
    global.addEventListener('storage', function (e) {
      if (e.key === LOCALE_STORAGE) setLocale(detectLocale());
    });
    // Wire SSR lang links navigate; also catch in-page SPA toggles.
    document.addEventListener('click', function () {
      setTimeout(function () {
        setLocale(detectLocale());
      }, 0);
    });
  }

  function bootFromQuery() {
    try {
      var params = new URLSearchParams(location.search);
      if (params.get('view') === 'silicon') {
        requestAnimationFrame(function () {
          setTimeout(enterSilicon, 80);
        });
      }
    } catch (_) {
      /* ignore */
    }
  }

  function ensureCss() {
    if (document.getElementById('slx-silicon-view-css')) return;
    var existing = document.querySelector('link[href*="silicon-view-engine.css"]');
    if (existing) return;
    var link = document.createElement('link');
    link.id = 'slx-silicon-view-css';
    link.rel = 'stylesheet';
    link.href = '/silicon-view-engine.css';
    document.head.appendChild(link);
  }

  function init() {
    state.locale = detectLocale();
    ensureCss();
    mountDom();
    bindKeys();
    bindLocaleWatch();
    bootFromQuery();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
