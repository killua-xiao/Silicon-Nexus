/**
 * Site-wide analytics head snippet (Baidu Tongji).
 * Install once here; wire SSR + SPA shells inject before </head>.
 */
export const BAIDU_TONGJI_ID = '310689aa46badfcc6b1471500a40c254';

/** HTML to place immediately before </head> on every page. */
export const SITE_ANALYTICS_BEFORE_HEAD_CLOSE = `    <meta name="referrer" content="strict-origin-when-cross-origin" />
    <script>
    var _hmt = _hmt || [];
    (function() {
      var hm = document.createElement("script");
      hm.src = "https://hm.baidu.com/hm.js?${BAIDU_TONGJI_ID}";
      var s = document.getElementsByTagName("script")[0];
      s.parentNode.insertBefore(hm, s);
    })();
    </script>`;

/** Idempotent: ensure the Tongji snippet sits just before </head>. */
export function ensureSiteAnalyticsBeforeHeadClose(html: string): string {
  if (!html || html.includes(`hm.baidu.com/hm.js?${BAIDU_TONGJI_ID}`)) {
    return html;
  }
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${SITE_ANALYTICS_BEFORE_HEAD_CLOSE}\n  </head>`);
  }
  return `${html}\n${SITE_ANALYTICS_BEFORE_HEAD_CLOSE}`;
}
