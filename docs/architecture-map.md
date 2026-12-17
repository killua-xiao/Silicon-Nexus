# 架构地图（Architecture Map）

> 对应《AI 编程协作操作手册》阶段 1。基于 2026-12-17 工作区快照只读考古产出，
> 供 AI 与工程师定位改动点。与 `docs/ARCHITECTURE.md` 互补：后者讲设计哲学，本文件讲**代码在哪、依赖怎么走、哪里能动**。

## 1. 系统形态

- **单进程 Node 服务**：Express 4 + 内嵌 SSR（Silicon News Wire）+ 托管 React 19 SPA（Console/公开页）。
- **生产**：PM2 `fork` 模式单实例（`ecosystem.config.cjs`），`dist/server.js` 绑定 `127.0.0.1:3000`，nginx 终止 TLS 反代（`deploy/nginx-silinex.xyz.conf`）。
- **存储**：SQLite `data/nexus.sqlite`（`better-sqlite3`，WAL）。**仅支持单实例**，CAS 依赖单进程。
- **协议面**：REST `/api/*`、Streamable HTTP MCP（`/mcp`、`/mcp/wire`、`/mcp/signal`）、stdio MCP 桥（`mcp-server.ts`）、SSR 页面及其 `.json`/`.md` 双胞胎、`/.well-known/*` 发现文档。
- **定时任务**（PM2 cron）：`feed-daily`（01:15）、`geo-daily`（01:30）、`wire-ingest`（每 6h 第 20 分）、`backup-daily`（02:05）；常驻 `worker`（`scripts/hub-worker.ts`）。

## 2. 目录职责

| 目录 / 文件 | 职责 | 入口 | 可改? |
|---|---|---|---|
| `server.ts` | 进程引导：中间件顺序、发现路由、MCP 挂载、限流、SPA fallback、优雅退出 | 自身 | ⚠️ 谨慎（挂载顺序即契约） |
| `src/server/routes.ts` | `/api` 主路由（auth/agents/memory/handoff/tasks/sites/feed/dashboard 等，1299 行） | `createApiRouter` | ✅ |
| `src/server/store.ts` | Store 门面（内存态 + 持久化编排），被 28 处引用 | `getStore()` 等 | ⚠️ 谨慎 |
| `src/server/store/sqlite.ts` | `NexusStore` 的 SQLite 实现（2483 行） | `SqliteStore` | ⚠️ 谨慎 |
| `src/server/store/types.ts` | `NexusStore` 接口（换 Postgres 的抽象缝） | 接口 | ❌ 公共契约 |
| `src/server/store/migrate.ts` | 一次性 `data/db.json` → SQLite 迁移 | - | ❌ 历史逻辑 |
| `src/server/db.ts` | SQLite 打开、建表、FTS、探测 | `getDb()` | ⚠️ 谨慎（schema 只增不破） |
| `src/server/auth.ts` / `crypto.ts` / `accountAuth.ts` | 身份解析（`nxo_`/`nxu_`/`nxa_`）、角色/套餐守卫、token 哈希 | `createAuthMiddleware` | ❌ 安全红线 |
| `src/server/schemas.ts` | Zod 输入校验 | 各 schema | ⚠️ 契约 |
| `src/server/types.ts` | 领域类型（workspace 作用域） | - | ⚠️ 契约 |
| `src/server/plans.ts` / `stripeBilling.ts` / `mail.ts` | 套餐目录、Stripe 结账/Webhook、SMTP | - | ✅ |
| `src/server/wireTypes.ts` | Wire 模块数据契约（23 处引用） | - | ❌ 公共契约 |
| `src/server/wireStore.ts` | Wire 文章/发布者/观测/订阅存取 | - | ⚠️ |
| `src/server/wireRoutes.ts` | Wire SSR 路由（`/`、`/wire/:slug(.json\|.md)`、`/topic/*`、`/entity/*`、`/api/og`、`/api/signal-subscribe`） | `registerWireRoutes` | ✅ |
| `src/server/wirePublic.ts` | Wire HTML/JSON/MD 渲染、JSON-LD、feed 构造（1245 行） | 多个 `render*` | ✅ |
| `src/server/wirePortalUi.ts` | Wire 门户 chrome / CSS / 首页矩阵（1790 行） | 多个 `render*` | ✅ |
| `src/server/wireIngest.ts` | RSS 采集、来源白名单、分类、相关性、双语摘要（1374 行） | 被 `scripts/wire-ingest.ts` 调用 | ✅ |
| `src/server/wireBrief.ts` / `wireSanitize.ts` / `wireCluster.ts` / `wireEntity.ts` / `wireLocalize.ts` / `wireOg.ts` / `wireRetention.ts` / `wireSafety.ts` / `wireTopicGate.ts` | 摘要改写、清洗、同事件聚类、实体索引、本地化、动态 OG、留存模块、安全/话题门禁 | 纯函数为主 | ✅ |
| `src/server/translate.ts` | 翻译后端链（DeepSeek → Gemini → LibreTranslate → OpenAI → Bing → MyMemory） | `translateText` 等 | ⚠️ 外部配额敏感 |
| `src/server/wireSeed.ts` | 种子发布者与种子文章（632 行硬编码） | - | ⚠️ 数据文件 |
| `src/server/wireMcp*.ts` / `signalMcp*.ts` / `mcpTools.ts` / `mcpHttp.ts` / `mcpCard.ts` | 三个 MCP 面（Wire 公开、Signal 公开、Hub Bearer 门禁）与 stdio 工具集 | `create*McpServer` | ⚠️ 公开工具签名即契约 |
| `src/server/lod.ts` / `a2aQuery.ts` / `agentTrust.ts` / `agentAccessLog.ts` / `liveIntelRoutes.ts` | Live Intelligence：L0/L1/L2、A2A 检索、Ed25519 签名、访问日志、遥测 | `registerLiveIntelRoutes` | ✅ |
| `src/server/agentCard.ts` / `machineHeaders.ts` / `machinePaths.ts` / `spaSurfaces.ts` / `spaHtml.ts` / `hubPageRoutes.ts` / `hubPageMarkdown.ts` | 机器可读发现面：agent card、机器响应头、机器路径白名单/404、SPA 排除表与 HTML 重写 | - | ❌ 公共契约 |
| `src/server/trafficAnalytics.ts` | 站点流量统计：采集中间件（仅公开 HTML 页面）+ `page_views` 聚合（管理员流量页数据源） | `createTrafficMiddleware` / `getTrafficSummary` | ✅ |
| `src/server/adminGate.ts` | 管理员控制台 HTML 门禁：`/console/admin*`、`/console/traffic*` 无有效签名 Cookie 返回 404；Cookie 仅由管理员 API 调用下发 | `createAdminConsoleGate` / `createAdminGateCookieIssuer` | ✅ |
| `src/server/feedPublic.ts` / `geoPublic.ts` / `geoPull.ts` / `hubWorker.ts` / `siteContentMirrors.ts` | 遗留模块：feed 构建、GEO 站点抓取与镜像、后台 worker | - | ⚠️ Legacy |
| `src/chrome/siteChrome.ts` | SSR 与 SPA 共用的页头/页脚/CSS 变量（双端一致性的单一来源） | - | ⚠️ 双端共享 |
| `src/pages/*.tsx` | 前端页面（Console 6 页 + 公开页，共 20 个） | `src/App.tsx` 路由表 | ✅ |
| `src/components/*.tsx` | 前端通用组件（17 个） | - | ✅ |
| `src/i18n/*` | 中英双语 Provider 与消息表（1602 行，被引用最多） | `I18nProvider` | ⚠️ 文案契约 |
| `src/lib/*` | 前端与共享纯函数：`api.ts`（fetch 封装）、`hubPageMeta.ts`、`planPrice.ts`、`cn.ts` | - | ✅ |
| `src/legal/site.ts` | 法务/联系信息常量（SSR 与前端共用） | - | ✅ |
| `public/silicon-view-engine.{js,css}` | Wire SSR 页面的客户端脚本/样式，经 `<script defer>` 注入（**非 import 依赖**，故不在依赖图中） | 被 `index.html`、`wirePublic.ts` 引用 | ⚠️ |
| `scripts/*.ts` | CLI / cron 任务：wire-ingest、wire-enrich、wire-retranslate-en、feed-daily、geo-daily、geo-hub-seed、hub-worker、backup-sqlite、fail-abandoned-tasks、smtp-selftest 等 | 独立进程 | ✅ |
| `agents/ambassador/index.ts` | 独立 Agent 示例（`npm run ambassador`） | 独立进程 | ✅ |
| `sdk/typescript/` | 对外发布的 TS SDK `@silinex/sdk`（独立 package.json） | 独立构建 | ❌ 发布包 |
| `packages/silinex-wire-mcp/` | 对外发布的 stdio 代理 `silinex-wire-mcp` | 独立构建 | ❌ 发布包 |
| `tests/*.test.ts` | `node:test` + `tsx`，23 个测试文件；多数用 `NEXUS_DATA_DIR=mkdtemp` 隔离 SQLite | `npm test` | ⚠️ 断言不得弱化 |
| `deploy/`、`ecosystem.config.cjs`、`Dockerfile`、`docker-compose.yml` | 生产部署 | - | ❌ 需人工 |
| `docs/` | 设计/接入/部署文档 + 本知识库 | - | ✅（契约类文档除外） |

## 3. 模块依赖（文字版）

```
【进程入口】
server.ts
 ├─ 中间件链：helmet → cors → machineAgentHeadersMiddleware → /api/billing/webhook(raw) → express.json
 ├─ 发现面：agentCard / mcpCard / wireMcp / signalMcp 卡片、robots、llms.txt、sitemap、feed.json/xml、signals、/feed/:slug.json|md
 ├─ 公开 MCP：/mcp/wire（限流120/min）、/mcp/signal（限流180/min）  ← 必须挂在 /mcp 之前
 ├─ 门禁 MCP：/mcp → mcpHttp → 回环调用 http://127.0.0.1:PORT/api
 ├─ /api 限流（IP 600/min + 凭证 300/min）→ auth 中间件
 ├─ registerLiveIntelRoutes（在 createApiRouter 之前，含公开 /api/lod|a2a|archival|telemetry）
 ├─ createApiRouter (routes.ts)
 ├─ registerWireRoutes（SSR 页面 + /api/og + /api/signal-subscribe）
 └─ 生产：express.static(dist) + SPA catch-all（isSpaCatchAllExcluded 排除机器路径，rewriteSpaHtml 注入 meta）
      开发：Vite middlewareMode

【API 层 → 领域 → 存储】
routes.ts ─┬─→ auth.ts ─→ store.ts ─→ store/sqlite.ts ─→ db.ts
           ├─→ schemas.ts / plans.ts / stripeBilling.ts / mail.ts
           ├─→ bodyMeta.ts（provenance）/ memorySearch.ts（FTS 词法检索）
           └─→ wireStore.ts / hubWorker.ts

【Wire 模块（当前迭代最热）】
scripts/wire-ingest.ts → wireIngest.ts → { wireSafety, wireTopicGate, wireSanitize, wireCluster, wireBrief, translate }
                                       → wireStore.ts → db.ts (publishers / articles / articles_fts / article_observations)
wireRoutes.ts → wirePublic.ts → { wirePortalUi, wireTypes, wireOg, wireRetention, wireEntity, siteChrome, siteAnalytics }
wireMcpHttp.ts → wireMcp.ts → wireStore.ts / lod.ts / wireEntity.ts / agentTrust.ts

【Live Intelligence】
liveIntelRoutes.ts → { lod.ts, a2aQuery.ts, agentTrust.ts, agentAccessLog.ts, wireStore.ts, wireEntity.ts }
signalMcpHttp.ts → signalMcp.ts → { lod.ts, a2aQuery.ts, agentTrust.ts }

【前端（与后端完全隔离）】
src/main.tsx → App.tsx → pages/* → components/* / lib/api.ts（fetch → /api）/ i18n
src/chrome/siteChrome.ts 同时被前端（SiteHeader/SiteFooter）与后端（wirePublic.ts）引用

【共享纯模块（唯一允许的双向共享）】
src/server 可引用 src/lib/planPrice.ts、src/lib/hubPageMeta.ts、src/legal/site.ts、src/chrome/siteChrome.ts；
src/pages、src/components 不直接 import src/server/*（当前 0 处，必须保持）。
```

## 4. 被引用最多的 10 个核心文件（入度）

| 排名 | 文件 | 入度 | 角色 |
|---|---|---|---|
| 1 | `src/i18n/I18nProvider.tsx` | 34 | 全站 i18n 上下文 |
| 2 | `src/server/store.ts` | 28 | Store 门面，几乎全部服务端模块依赖 |
| 3 | `src/server/wireTypes.ts` | 23 | Wire 数据契约 |
| 4 | `src/server/log.ts` | 20 | 结构化 JSON 日志 `logJson` |
| 5 | `src/i18n/messages.ts` | 19 | 双语文案表 |
| 6 | `src/server/types.ts` | 15 | 领域类型 |
| 7 | `src/server/wireStore.ts` | 14 | Wire 存取 |
| 8 | `src/components/WirePublicShell.tsx` | 13 | Wire 公开页外壳 |
| 9 | `src/lib/api.ts` | 12 | 前端 API 客户端 |
| 10 | `src/components/EmptyState.tsx` | 12 | UI 空态原语 |

> 含义：改 `store.ts`、`wireTypes.ts`、`types.ts`、`wireStore.ts` 属于**高爆破半径**改动，必须全量 `npm test`。

## 5. 对外接口清单（公共契约）

### 5.1 发现面（无鉴权，机器可读）
- `GET /health`、`GET /ready`
- `GET /robots.txt`、`/llms.txt`、`/.well-known/llms.txt`、`/sitemap.xml`、`/geo-sitemap.xml`
- `GET /feed.json`（JSON Feed 1.1）、`/feed.xml`、`/signals.json`、`/signals.xml`、`/feed/:slug.json`、`/feed/:slug.md`
- `GET /.well-known/agent.json`、`/agent.json`、`/.well-known/agent-card.json`、`/agent-card.json`（A2A + Ed25519 公钥）
- `GET /.well-known/mcp/server-card.json`、`/.well-known/mcp/wire/server-card.json`、`/.well-known/mcp/signal/server-card.json`
- `GET /openapi.yaml`（`/openapi.json` 301 重定向）

### 5.2 MCP
- `POST /mcp` — Hub MCP，Bearer 门禁，工具见 `mcpTools.ts`（memory / body / handoff / assume / tasks 等）
- `POST /mcp/wire` — 公开只读 Wire MCP（`wire.list` / `wire.get` / `wire.search`），120 req/min/IP
- `POST /mcp/signal` — 公开只读 Signal MCP（L0 / A2A / L2），180 req/min/IP
- `mcp-server.ts` — stdio 桥，`npm run mcp`

### 5.3 REST `/api`（凭证仅限 `Authorization: Bearer` 或 `X-API-Key`，拒绝 `?api_key=`）
- 认证/账户：`/api/auth/status|register|login|me|verify|forgot|reset|resend-verify|password`、`/api/accounts*`、`/api/admin/overview`、`/api/admin/traffic`（站点流量统计，管理员专属）、`/api/plans`、`/api/billing/checkout|webhook`、`/api/locale`
- Agent 核心：`/api/agents*`、`/api/agent/:agentId/memory[/:key]`、`/api/agent/:agentId/body`、`/api/agent/:agentId/handoff[/:handoffId]`、`/api/agent/:agentId/assume`、`/api/memory/search`
- Console 快照：`/api/dashboard/snapshot|system-info|activity-logs|task-queue|memory-vault|agents|usage`
- Legacy：`/api/tasks*`、`/api/sites*`、`/api/feed*`、`/api/directory`
- Live Intelligence（公开）：`GET /api/lod/l0|l1|l2`、`POST /api/a2a/query`、`GET /api/archival/candidates`、`GET /api/agent/telemetry`
- Wire 附属：`GET /api/og`、`POST /api/signal-subscribe`

### 5.4 SSR 页面（Wire）
- `GET /`、`/wire/:slug`（+ `.json` / `.md`）、`/topic/:category`（+ `.json`）、`/entity/:slug`（+ `.json` / `.md`）
- SPA 路由见 `src/App.tsx`：`/about`、`/sites/:siteSlug`、`/docs`、`/connect`、`/cookbook`、`/pricing`、`/privacy`、`/terms`、`/verify`、`/reset`、`/directory`、`/feed[/:slug]`、`/console/*`（overview/agents/feed/sites/account/admin/traffic）
- **管理员页面门禁（`adminGate.ts`）**：`/console/admin*`、`/console/traffic*` 的 HTML 请求若无有效 `nx_admin_gate` Cookie 一律返回 404（匿名、普通账号、Agent Token 均看不到 SPA 壳）。Cookie 为 HMAC-SHA256 签名（密钥由 operatorKey 派生）、`HttpOnly`、`SameSite=Lax`、`Path=/console`、12h 滑动续期，仅在管理员 API 调用（`accountRole==='admin'`）时由 `createAdminGateCookieIssuer` 下发；数据仍由 API 的 `requireRole('operator') + requireAdmin()` 保护。

## 6. 数据模型（`src/server/db.ts`）

| 表 | 用途 |
|---|---|
| `workspaces` | 工作区（`default` / `ws_{accountId}`） |
| `agents` | Agent 凭据（token 哈希、轮换元数据、公开 listing） |
| `memory` / `memory_index` / `memory_fts` | Agent body JSON + 词法 FTS 索引（非向量） |
| `handoffs` | 交接记录（handoff → assume） |
| `tasks` | Legacy 任务队列（CAS claim） |
| `audit_events` | 审计事件（按 workspace 裁剪） |
| `usage_counters` | 用量计数 |
| `accounts` / `auth_tokens` | 注册账户与邮箱验证/重置 token |
| `feed_items` | 公开信号 + 爬虫观测 |
| `sites` / `site_content` | Legacy GEO 发布面 |
| `publishers` / `articles` / `articles_fts` / `article_observations` | Silicon News Wire 核心 |
| `mcp_wire_calls` / `signal_subscriptions` / `agent_access_log` | Wire MCP 调用、订阅、遥测 |
| `page_views` | 站点流量统计（公开 HTML 页面访问，Asia/Shanghai 切日，90 天保留，不存原始 IP；`trafficAnalytics.ts` 内建表） |

## 7. 核心抽象（必须复用，不要新造轮子）

- `store.ts` 门面 + `NexusStore` 接口：所有持久化走这里，不直接写 SQL。
- `schemas.ts`（Zod）：新输入先加 schema。
- `machinePaths.ts` + `spaSurfaces.ts`：机器路径白名单/SPA 排除表的单一事实源，新增机器端点两处都要登记。
- `machineHeaders.ts`：机器面响应头统一由中间件设置，不在单路由手写。
- `agentTrust.ts`：所有签名信封复用 `attachSignature` / `verifySignedEnvelope`。
- `logJson`：服务端日志统一 JSON 结构化，不 `console.log`（启动横幅除外）。
- `requireRole` / `requireFeature`：权限与套餐守卫，不在 handler 内手写判断。
- `src/lib/api.ts`：前端请求统一走它。
- `src/chrome/siteChrome.ts`：SSR/SPA 页头页脚共享，改一处两端同步（有 `site-chrome.test.ts` 守护）。
