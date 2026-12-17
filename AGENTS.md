# AGENTS.md — Silicon Nexus 工程规则（AI 与人类共同遵守）

> 本文件是仓库唯一主规则来源。开始任何任务前必须完整阅读。
> 配套知识库：`docs/architecture-map.md`（目录地图）、`docs/sensitive-paths.md`（禁止/谨慎目录）、`docs/known-debt.md`（历史包袱）、`docs/ai-baseline.md`（健康基线）。

## 1. 项目概览

- **产品**：Silicon Nexus（silinex.xyz）— 面向 AI Agent 的"可携带身体"平台：可引用记忆体（agent body）、会话交接（handoff/assume）、诚实观测面，以及 Silicon News Wire（SSR 新闻门户）。
- **技术栈**：Node.js 20（生产 `dist/server.js`，开发 `tsx`）· Express 4 · React 19 + Vite 6 + Tailwind 4 + React Router 7 · SQLite（`better-sqlite3`，WAL）· MCP SDK · TypeScript 5.8（`strict` 未开，但新增代码须类型正确）。
- **运行形态**：**单进程单实例**（PM2 fork），nginx 终止 TLS 反代 `127.0.0.1:3000`。
- **双受众**（`docs/DUAL_AUDIENCE.md`）：每个能力同时提供人类 UI 与机器契约（REST / MCP / JSON / Markdown / `llms.txt`）。

## 2. 目录地图

完整职责表、依赖图、对外接口清单见 **`docs/architecture-map.md`**，此处只给速查：

```
server.ts                 进程引导 + 中间件/路由挂载顺序（契约，谨慎改）
src/server/               服务端（62 文件）：routes.ts / store.ts / auth.ts / db.ts / schemas.ts / types.ts
  ├─ wire*.ts             Silicon News Wire 模块（当前迭代主战场，模块最大）
  ├─ lod.ts a2aQuery.ts agentTrust.ts agentAccessLog.ts liveIntelRoutes.ts   Live Intelligence
  ├─ signalMcp*.ts wireMcp*.ts mcpTools.ts mcpHttp.ts                         MCP 三面
  ├─ machinePaths.ts spaSurfaces.ts machineHeaders.ts agentCard.ts            机器发现面（契约）
  └─ geoPull.ts geoPublic.ts hubWorker.ts                                      Legacy GEO/worker
src/pages/ src/components/ src/i18n/ src/lib/ src/chrome/ src/legal/         前端与双端共享
public/silicon-view-engine.*   Wire SSR 页客户端脚本（<script> 注入，非 import）
scripts/                  CLI / cron 任务（wire-ingest、feed-daily、backup-sqlite…）
tests/                    node:test + tsx（23 文件，148 用例）
sdk/typescript/           对外 SDK @silinex/sdk（独立发布包）
packages/silinex-wire-mcp 对外 stdio MCP 代理（独立发布包）
deploy/ ecosystem.config.cjs Dockerfile docker-compose.yml   部署（禁止改）
docs/                     设计文档 + 本规则配套知识库
```

## 3. 架构边界（必须遵守）

1. **分层**：`路由 (routes*/server.ts)` → `领域模块 (wireStore/auth/plans/…)` → `store.ts 门面` → `store/sqlite.ts` → `db.ts`。路由不直接写 SQL；领域模块不直接 `getDb()`（除非既有代码已如此）。
2. **前后端隔离**：`src/pages`、`src/components` **禁止** import `src/server/*`；`src/server` **禁止** import `src/pages`、`src/components`。唯一允许的共享是纯模块：`src/lib/planPrice.ts`、`src/lib/hubPageMeta.ts`、`src/legal/site.ts`、`src/chrome/siteChrome.ts`。
3. **机器路径单一事实源**：新增/修改机器可读端点必须同时登记 `src/server/machinePaths.ts`（白名单/404 判定）与 `src/server/spaSurfaces.ts`（SPA 排除表），并确保响应头由 `machineHeaders.ts` 统一设置。
4. **输入校验**：新端点输入先加 `schemas.ts` Zod schema；鉴权/套餐守卫用 `requireRole` / `requireFeature`，不在 handler 内手写。
5. **持久化**：所有存储走 `store.ts` 门面 / `NexusStore` 接口；`db.ts` schema 只允许追加（新表/新列/新索引），不得改坏既有表与 FTS 定义。
6. **日志**：服务端统一 `logJson(level, msg, meta)`，不新增 `console.log`（启动横幅除外）。
7. **SSR/SPA 双端一致**：页头/页脚/主题 token 只在 `src/chrome/siteChrome.ts` 改，改后跑 `tests/site-chrome.test.ts`。
8. **每个新能力**：同时提供 REST（或 MCP）与必要的人类入口；MCP 新工具要更新对应 server card；对外发现面变更要同步 `docs/openapi.yaml` 与 `agentCard.ts`。

## 4. 编码规范

- TypeScript ESM，相对导入**带 `.ts` 扩展名**（`allowImportingTsExtensions`）；路径别名 `@/*` 指向仓库根。
- 判别联合收窄用 `in` 或显式 `if/else` 分支，不依赖 truthiness（项目未开 `strictNullChecks`，`!x.ok` 窄化不可靠）。
- 复用现有抽象（见 `docs/architecture-map.md` §7），不新造轮子；不新增依赖，如必需先停下说明。
- 不顺手重构无关代码、不改无关文件格式、不重命名既有导出。
- 新逻辑保持纯函数优先（`wireBrief`/`wireCluster`/`wireEntity`/`lod` 风格），便于测试。
- 注释写"为什么"，不写"做了什么"；不提交被注释掉的大段代码。
- 面向用户的文案走 `src/i18n/messages.ts`（中英双语），不硬编码单语。
- 不提交 `.env`、`data/**`、`logs/**`、`dist/**`、`docs/investors/**`。

## 5. 禁止事项（红线）

1. **禁止改动** `data/**`、`.env*`、`logs/**`、`dist/**`、`docs/investors/**`、`deploy/**`、`ecosystem.config.cjs`、`package-lock.json`。
2. **禁止在生产目录直接 `npm run build`**（会覆盖线上 `dist/server.js`）；构建一律在 `/tmp` 副本执行（见 `docs/ai-baseline.md` §4）。
3. **禁止修改**公共契约：`wireTypes.ts`、`types.ts`、`store/types.ts`、`schemas.ts`、`auth.ts`、`crypto.ts`、`agentTrust.ts`、`machinePaths.ts`、`spaSurfaces.ts`、`machineHeaders.ts`、`agentCard.ts`、`docs/openapi.yaml`、`sdk/**`、`packages/**` —— 任务必须涉及时先停下向人类确认。
4. **禁止放宽安全规则**：`wireSafety.ts`、`wireTopicGate.ts`、`wireSanitize.ts`、`server.ts` 中间件顺序、`tests/` 中的安全断言。
5. **禁止为通过测试而弱化/删除断言**，禁止 `skip`/`only` 残留。
6. **禁止顺手修复** `docs/known-debt.md` 登记的既有历史包袱（过期文档、疑似死代码、超大文件重构），除非任务明确要求。注：`docs/ai-baseline.md` §2 的 13 处类型错误与 3 个失败用例已于 2026-12-17 修复，当前 `npm run check` 全绿，**不得回退**。
7. **禁止擅自删除/重构 Legacy 模块**（tasks / sites-GEO / directory / feed），它们是可用功能。
8. **禁止把 token、密钥、`.env` 内容、`data/secrets.json` 输出到聊天、日志、提交或公开文档**。
9. **禁止扩大范围**：只改任务白名单内的文件；发现方案有问题立即停下说明。

## 6. 常用命令（在 `~/Silicon-Nexus` 下执行）

```bash
npm run lint          # tsc --noEmit（只读，约 18s）
npm test              # tsx --test tests/*.test.ts（只读，约 16s；测试用 NEXUS_DATA_DIR 临时目录）
npm run check         # lint && test（健康检查，当前全绿）
git config core.hooksPath .githooks   # 每个克隆执行一次：启用 pre-commit（零依赖，暂存 TS/JS/JSON 时跑 tsc）
npx tsx --test tests/wire-safety.test.ts   # 单文件测试（已验证可用，约 0.3s）
npm run dev           # tsx server.ts（开发，Vite 中间件，端口 3000）
# 生产构建请用副本，勿在生产目录执行：
B=/tmp/sn-build && mkdir -p $B && rsync -a --exclude node_modules --exclude dist --exclude data --exclude logs --exclude '.env*' --exclude .git ./ $B/ && ln -s ~/Silicon-Nexus/node_modules $B/node_modules && (cd $B && npm run build)
```

## 7. 验证要求

- 每次实现完成后**必须运行 `npm run check` 并贴出原始输出**（可先跑相关单文件测试，但收尾必须全量）。
- 基线现状（2026-12-17 修复后复测）：`npm run check` **全绿**（`tsc --noEmit` 0 errors，`npm test` 148/148）。要求：**保持全绿**；任何新增错误或失败都视为未完成。
- 涉及 UI/SSR 的改动至少跑 `tests/site-chrome.test.ts`、`tests/news-wire.test.ts`、`tests/spa-identity.test.ts`。
- 涉及 Wire 的改动至少跑 `tests/wire-*.test.ts` 全部。
- 交付时按"每文件变更摘要 + 原始命令输出"格式汇报。

## 8. 任务流程（四段式）

1. **探索（只读）**：列相关文件与作用（引用 `docs/architecture-map.md`）→ 现有逻辑与可复用抽象 → 不确定点（不猜测）→ 方案：改哪些文件、为什么、风险、回滚方式。输出后停下等确认。
2. **确认**：由人类确定文件白名单、复用抽象、砍掉超需求部分。
3. **实现**：只改白名单文件；不新增依赖；每文件输出变更摘要；完成后贴原始 check 输出；方案有问题立即停。
4. **自审**：按 严重/中等/建议 分级审查 diff：是否违反本文件条款、是否架构越界、是否缺测试、是否多余复杂度、是否改白名单外文件。

## 9. 模块级规则

`.cursor/rules/` 下按路径生效：`dual-audience.mdc`、`platform-narrative.mdc`（既有）、`legacy-protection.mdc`、`wire-module.mdc`、`public-contracts.mdc`、`test-conventions.mdc`（本次新增）。

## 10. 自动化护栏

- pre-commit：`.githooks/pre-commit`（`core.hooksPath` 指向；暂存含 TS/JS/JSON 时执行 `tsc --noEmit`）。
- CI：`.github/workflows/ci.yml`（PR + main push：`npm ci` → `lint` → `test`）。
- Diff Guard：`.github/workflows/diff-guard.yml`（禁止路径拦截 + PR 描述 `ALLOW:` 任务白名单 + 公共契约变更提示）。
- PR 模板：`.github/pull_request_template.md`。
- 分支保护（main 禁直推 + CI 必过 + ≥1 review）：**待管理员在 GitHub 后台开启**。
