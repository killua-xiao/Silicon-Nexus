# 敏感与禁止改动清单（Sensitive Paths）

> 对应《AI 编程协作操作手册》阶段 1。分级：❌ 禁止改动（AI 不得触碰，必须时先停下问人）｜⚠️ 谨慎（需说明理由 + 人工确认）｜✅ 可改。

## 1. ❌ 禁止改动

### 1.1 生产数据与密钥（绝不进 Git、绝不修改/删除）
- `data/**` — 运行时数据：`nexus.sqlite`、`secrets.json`（Operator Key）、`agent-signing.json`（Ed25519 私钥）、`backups/`、`worker-heartbeat.json`
- `.env`、`.env.bak-*` — 生产密钥（DeepSeek/Gemini/Stripe/SMTP 等）；`.env.example` 可改但**只写占位符**
- `docs/investors/**` — `.gitignore` 明确标注 local only，禁止提交、禁止公开引用
- `logs/**` — 运行日志，不提交、不手删

### 1.2 部署与构建产物
- `deploy/**` — nginx 生产配置（改动需人工 + `nginx -t && systemctl reload nginx`）
- `ecosystem.config.cjs`、`Dockerfile`、`docker-compose.yml` — 进程/部署定义
- `dist/**` — 构建产物，只通过 `npm run build` 生成，禁止手改；**禁止在生产目录直接 build**（会覆盖线上正在运行的 `dist/server.js`）

### 1.3 公共契约（改一处即破坏外部调用方）
- `src/server/machinePaths.ts`、`src/server/spaSurfaces.ts`、`src/server/machineHeaders.ts` — 机器路径白名单/SPA 排除/响应头规则
- `src/server/agentCard.ts`、`src/server/mcpCard.ts`、`src/server/wireMcp.ts`（server card）、`src/server/signalMcp.ts`（server card）— 对外发现文档
- `src/server/wireTypes.ts`、`src/server/types.ts`、`src/server/store/types.ts`（`NexusStore` 接口）、`src/server/schemas.ts`
- `src/server/auth.ts`、`src/server/crypto.ts`、`src/server/agentTrust.ts` — 认证、令牌、签名
- `src/server/db.ts` — 表结构只允许**追加**（新表/新列/新索引），不得改坏既有表或 FTS 定义
- `docs/openapi.yaml` — 对外 OpenAPI 契约
- `sdk/typescript/**`、`packages/silinex-wire-mcp/**` — 已发布的 npm 包，改动等于对外发版

### 1.4 安全与合规逻辑
- `src/server/wireSafety.ts`、`src/server/wireTopicGate.ts`、`src/server/wireSanitize.ts` — 来源白名单、政治/敏感内容拒绝、清洗规则；**禁止放宽**
- `server.ts` 中间件挂载顺序（webhook raw body 必须在 `express.json` 之前；`/mcp/wire`、`/mcp/signal` 必须在 `/mcp` 之前；`registerLiveIntelRoutes` 必须在 `createApiRouter` 之前）
- `tests/**` 中的安全断言（`wire-safety.test.ts`、`wire-topic-gate.test.ts`、`tenant-isolation.test.ts`、`spa-identity.test.ts`）— 不得为通过而弱化

## 2. ⚠️ 谨慎改动（需说明理由 + 人工确认）

| 路径 | 原因 |
|---|---|
| `src/server/store.ts`、`src/server/store/sqlite.ts`、`src/server/wireStore.ts` | 入度最高的数据层，爆炸半径大；改后必须全量 `npm test` |
| `src/server/routes.ts`、`src/server/wireRoutes.ts`、`src/server/liveIntelRoutes.ts` | 路由/鉴权/套餐守卫集中地 |
| `src/server/wireIngest.ts`、`scripts/wire-*.ts`、`src/server/translate.ts` | 外部抓取与翻译配额敏感（MyMemory 免费额度、Gemini 网关），失败会静默降级 |
| `src/chrome/siteChrome.ts`、`src/components/SiteHeader.tsx`、`src/components/SiteFooter.tsx`、`src/i18n/messages.ts` | SSR 与 SPA 双端共享，改一端会不一致（有 `site-chrome.test.ts` 守护） |
| `src/server/wirePublic.ts`、`src/server/wirePortalUi.ts`、`public/silicon-view-engine.*` | Wire 门户渲染主链路，页面体积大且互相耦合 |
| `package.json` 的 `dependencies` / `package-lock.json` | **不新增依赖**；如必需先停下说明理由 |
| `src/server/wireSeed.ts` | 种子内容数据，改动影响测试与首屏 |
| `.cursor/rules/*.mdc`、`AGENTS.md`、`docs/architecture-map.md` | 规则文件本身；修改需走 review |

## 3. ✅ 可自由改动（在测试守护下）

- `src/pages/*.tsx`、`src/components/*.tsx`（非共享外壳）、`src/lib/*.ts`（`hubPageMeta.ts`、`planPrice.ts` 属契约边缘，谨慎）
- `src/server/wireBrief.ts`、`wireCluster.ts`、`wireEntity.ts`、`wireOg.ts`、`wireRetention.ts`、`wireLocalize.ts`（纯函数模块，均有对应测试）
- `src/server/lod.ts`、`a2aQuery.ts`、`agentAccessLog.ts`
- `scripts/*.ts`（除已列出的抓取/翻译类）
- `docs/*.md`（`openapi.yaml` 除外）、`tests/*.test.ts`（只能增强断言，不能弱化）

## 4. Legacy 模块（可用、可修 bug，但**不要重构、不要扩展**）

- 任务队列：`/api/tasks*`、`src/server/hubWorker.ts`、`scripts/fail-abandoned-tasks.ts`
- GEO 发布面：`src/server/geoPull.ts`、`geoPublic.ts`、`siteContentMirrors.ts`、`scripts/geo-*.ts`、`ConsoleSitesPage.tsx`、`SiteHubPage.tsx`
- 公开名录：`/api/directory`、`DirectoryPage.tsx`
- 公开信号 feed：`/api/feed*`、`feedPublic.ts`、`FeedPage.tsx`、`ConsoleFeedPage.tsx`

> 依据：`README.md` 与 `docs/ARCHITECTURE.md` 均将上述模块标为 Legacy，产品门面是 Agent body / Continuity / Observation / Silicon News Wire。

## 5. 快速自检

```bash
# 查看本次改动是否触碰禁止目录
git diff --name-only | grep -E '^(data/|deploy/|logs/|dist/|docs/investors/|\.env)|^ecosystem\.config\.cjs$|^package-lock\.json$'

# 查看禁止目录是否被改
git diff --name-only | grep -E '^(legacy|migrations)/'
```
