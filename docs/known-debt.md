# 已知历史包袱（Known Debt）

> 对应《AI 编程协作操作手册》阶段 1。这里登记"已存在的坏"，**不算 AI 新引入的问题，不要求顺手修**；
> 要修必须单独立项、单独确认范围。日期：2026-12-17。

## 1. 质量门禁现状（2026-12-17 修复后复测）

| 项 | 状态 | 说明 |
|---|---|---|
| `tsc --noEmit` | ✅ 0 errors | 初测 13 处（2 源码 + 11 测试）已修复，见 `docs/ai-retro.md` |
| `npm test` | ✅ 148/148 | 初测 3 个失败用例已对齐新功能 |
| `npm run check` | ✅ 全绿 | 新增脚本，作为本地与 CI 的统一健康检查 |
| ESLint / Prettier | 无 | `lint` 仅等于 `tsc --noEmit`，无风格检查（既有现状） |
| CI / PR 模板 / Diff Guard | ✅ 已配置 | `.github/workflows/ci.yml`、`diff-guard.yml`、`pull_request_template.md`、`copilot-instructions.md` |
| pre-commit | ✅ 已配置 | `.githooks/pre-commit` + `core.hooksPath`（零依赖，未引入 husky） |
| 分支保护（main 禁直推 + CI 必过 + ≥1 review） | ❌ 未开启 | 需仓库管理员在 GitHub Settings → Branches 配置（`gh` 未登录，无法 API 设置） |

## 2. 过期 / 漂移的文档

- `docs/AUDIT_REPORT.md` — **已过时**：描述的是早期内存数组版本（"Next Steps: replace memoryStore with Redis/PostgreSQL"、"JWT"），与现状（SQLite + `nxa_*`/`nxo_*` token + Ed25519）不符。不要把它当现状依据。
- `README.md` 标注 `Version 1.5.0`，`package.json` 为 `1.6.0`；README 写 `License Apache-2.0` 但仓库**没有 `LICENSE` 文件**。
- `docs/openapi.yaml` 仅 30 个 path，**未覆盖** Live Intelligence（`/api/lod/*`、`/api/a2a/query`、`/api/archival/candidates`、`/api/agent/telemetry`）、`/api/signal-subscribe`、`/api/og`、三个 MCP 端点及全部发现面。
- `docs/HEALTH.md` 只有 3 行注释式说明。
- `docs/ARCHITECTURE.md` 的 API 列表未包含 Live Intelligence 与 Signal MCP 等新增模块。

## 3. 超大文件（单文件职责过载，重构需立项）

| 文件 | 行数 | 问题 |
|---|---|---|
| `src/server/store/sqlite.ts` | 2483 | 全表存取 + 业务查询混在一起 |
| `src/server/wirePortalUi.ts` | 1790 | HTML 模板 + CSS + 排序/分栏逻辑混写 |
| `src/server/wireIngest.ts` | 1374 | 来源配置 + 抓取 + 过滤 + 摘要生成混写 |
| `src/server/routes.ts` | 1299 | 全部 REST 端点集中在一个工厂函数 |
| `src/server/wirePublic.ts` | 1245 | 渲染 + JSON-LD + feed 构造 |
| `src/server/wireBrief.ts` | 998 | 摘要改写长流程 |
| `src/server/wireStore.ts` | 761 | — |
| `src/server/wireSeed.ts` | 632 | 种子文章硬编码 |

## 4. 疑似死代码 / 未接线文件（需人工确认后再删，AI 不得自行清理）

| 文件 | 证据 | 建议 |
|---|---|---|
| `src/pages/LandingPage.tsx` | `src/App.tsx` 未注册该路由；全仓 grep 无其他引用 | 人工确认后删除或接线 |
| `src/components/LanguageSwitcher.tsx` | 全仓无 import | 同上 |
| `src/server/routes.ts:945` 附近 | `// router.get('/dashboard/events', ...)` 被注释的 SSE 预留 | 保留占位，勿删 |
| `agents/ambassador/index.ts` | 仅 `npm run ambassador` 入口，独立示例 | 非死代码，独立进程 |

> 注：`public/silicon-view-engine.js` 与 `scripts/*`、`mcp-server.ts`、`ecosystem.config.cjs` 虽然不在 import 图中，但分别通过 `<script>`、CLI、PM2 被引用，**不是死代码**。

## 5. 架构性包袱

- **单实例限制**：SQLite + 进程内状态，PM2 只能 fork 单实例；横向扩容需先实现 `PostgresStore`（`NexusStore` 接口已预留）。
- **Dashboard 轮询**：Console 靠 `/api/dashboard/snapshot` 轮询，SSE 路由被注释。
- **翻译链多后端降级**：`translate.ts` 串联 6 个后端（DeepSeek/Gemini/LibreTranslate/OpenAI/Bing/MyMemory），配额与网络敏感，失败静默降级；`tests/translate.test.ts` 只覆盖纯逻辑。
- **Wire 模块与 Legacy 模块共享 `routes.ts` / `store.ts`**：Legacy（tasks/sites/feed/directory）与核心 Agent body 共用同一路由工厂和 store 门面，删除 Legacy 成本高。
- **未提交改动堆积**：工作区仍有大量既有未提交改动（39 个已修改 + 21 个未跟踪文件中的绝大部分，含 Wire OG、聚类、Signal MCP、Live Intel 等新功能源码），是最大的流程风险——建议优先分批提交/开 PR。
- **`machinePaths.ts` 与 `spaSurfaces.ts` 双表需要同步维护**：新增机器端点若漏登记，SPA fallback 会返回 HTML 而非 404/JSON（正是 `spa-identity` 测试失败的原因之一）。
