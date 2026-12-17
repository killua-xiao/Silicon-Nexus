# AI 协作复盘记录（ai-retro）

> 对应《AI 编程协作操作手册》阶段 3 / 阶段 5。每次任务记录踩坑，并反哺规则文件。

## 2026-12-17 首次落地（阶段 0–5）

### 任务 1：修复 2 处源码类型错误（四段式试运行 #1）

- **白名单**：`src/server/wireIngest.ts`、`src/server/wireRoutes.ts`
- **探索结论**：
  - `wireIngest.ts` 中 `safety` 为 `SafetyVerdict | null`，原代码在嵌套三元里用 `safety && !safety.ok ? safety.reason` 取 `reason`；项目 `tsconfig` 未开 `strictNullChecks`，判别联合在该写法下不窄化，报 `Property 'reason' does not exist on type 'SafetyVerdict'`。
  - `wireRoutes.ts` 中 `if (!result.ok)` 后访问 `result.error`，同样因 `SubscribeResult` 未窄化报错。
- **实现**：改为显式 `if/else`，并用 `'reason' in safety` / `'error' in result` 做 `in` 窄化；运行时行为完全等价。
- **验证**：`tsc --noEmit` 由 13 errors → 11 errors。
- **踩坑**：未开 strict 的项目里，不要依赖 truthiness 收窄判别联合。

### 任务 2：修复 11 处测试类型错误（四段式试运行 #2）

- **白名单**：`tests/signal-mcp.test.ts`、`tests/wire-mcp.test.ts`、`tests/wire-portal-polish.test.ts`
- **根因**：测试内联类型手写不全——`signature: { alg: string }` 缺 `AgentSignature` 其余字段（2 处）；`fakeArticle` 参数要求完整 `WireObservations`，调用方省略 `lastSeenAt`（8 处）；`names` 在 `assert.deepEqual(names, WIRE_TOOL_NAMES)` 之后被断言函数反向窄化为工具名联合类型，导致后续 `includes('nexus_write_memory')` 报错（1 处）。
- **实现**：引入 `AgentSignature` 类型；`fakeArticle` 参数改为 `observations?: Partial<WireObservations>` 并在合并处补默认值；把 `deepEqual` 移到字符串断言之后并加注释说明。
- **验证**：`tsc --noEmit` 0 errors。

### 任务 3：3 个失败用例对齐新功能（四段式试运行 #3）

- **白名单**：`tests/news-wire.test.ts`、`tests/spa-identity.test.ts`
- **根因**：未提交的新功能先于测试更新——`newsArticleJsonLd` 现在总带动态 OG 图（`/api/og?slug=...`）；`server.ts` 新增 `/agent-card.json` 别名且 `machinePaths.ts` 已登记为已知路径。
- **实现**：JSON-LD 用例改为断言回退 OG 图 URL；把 `/agent-card.json` 从"未实现探针"移出，补充"已知路径 + 不 404 + 不进 SPA"正向断言；HTTP 测试的测试 app 注册别名路由并在"已知发现文档"用例中断言 200 + JSON。
- **验证**：`npm test` 148/148 通过，`npm run check` 全绿。
- **踩坑**：新端点必须**同一 PR** 同步 `machinePaths.ts`、`spaSurfaces.ts`、对应测试与 `openapi.yaml`。

### 阶段 4 护栏落地

- 新增 `.github/workflows/ci.yml`（PR + main push：`npm ci` → `lint` → `test`）、`.github/workflows/diff-guard.yml`（禁止路径 + `ALLOW:` 白名单 + 公共契约提示，已用 4 组样例本地验证）、`.github/pull_request_template.md`、`.github/copilot-instructions.md`。
- 新增零依赖 pre-commit：`.githooks/pre-commit`（暂存区含 TS/JS/JSON 时跑 `tsc --noEmit`），服务器已执行 `git config core.hooksPath .githooks` 启用，未引入 husky。
- 分支保护：服务器 `gh` 未登录、无 GitHub API 凭证，**需人工在仓库 Settings → Branches 开启**（main 禁直推 + CI 必过 + 至少 1 人 review）。

### 周复盘（2026-W51）

- **有效约束**：文件白名单让 3 个任务的 diff 均未越界；`docs/known-debt.md` 先登记再修复，避免了"顺手重构"；禁止路径清单被 Diff Guard 机器化。
- **失效环节**：无（首次落地，尚无拦截记录）。
- **规则更新**：
  1. `AGENTS.md` §4 增加"判别联合收窄用 `in` 或显式分支，不依赖 truthiness"。
  2. `.cursor/rules/test-conventions.mdc` 增加"断言函数（`assert.deepEqual`）会反向窄化变量类型"。
  3. `AGENTS.md` §6/§7、`docs/ai-baseline.md`、`docs/known-debt.md` 更新为 check 全绿状态。

### 遗留待办

- [ ] GitHub 分支保护 + required checks（需管理员）。
- [x] 推送分支 `docs/ai-playbook-stage0-2` 到 `origin`（2026-12-17，commits `9199cdd`、`9ce7ba1`）。
- [ ] 开 PR：服务器 `gh` 未登录无法自动创建，可访问 https://github.com/killua-xiao/Silicon-Nexus/pull/new/docs/ai-playbook-stage0-2 或 `compare/main...docs/ai-playbook-stage0-2`。
- [ ] `docs/AUDIT_REPORT.md`、`docs/openapi.yaml`、README 版本号/License 漂移（见 `docs/known-debt.md`，单独立项）。
- [ ] `LandingPage.tsx`、`LanguageSwitcher.tsx` 死代码确认后删除。
- [ ] 工作区既有 67 项未提交改动分批提交/开 PR（最大流程风险）。

## 2026-12-17 任务 4：管理员专属站点流量统计页（四段式试运行 #4）

- **白名单**：新增 `src/server/trafficAnalytics.ts`、`src/pages/ConsoleTrafficPage.tsx`、`tests/traffic-analytics.test.ts`；修改 `server.ts`、`src/server/routes.ts`、`src/App.tsx`、`src/components/SiteHeader.tsx`、`src/i18n/messages.ts`、`docs/openapi.yaml`、`docs/architecture-map.md`。
- **方案要点**：新建 `page_views` 表（不改 `db.ts`）；仅记录 `GET/HEAD`、`200/304`、`text/html` 的公开页面（排除 `/console`、`/api`、`/mcp`、`/health`、`/openapi*` 与静态资源）；按 `Asia/Shanghai` 切日；不存原始 IP，UV 用「日 + IP + UA」哈希（每日轮换）；90 天保留 + 20 万行上限；`GET /api/admin/traffic?days=7|14|30|90` 走 `requireRole('operator') + requireAdmin()`；页面 `/console/traffic` 与导航入口仅管理员可见，非管理员接口 403、页面显示无权限态。
- **验证**：`npm run check` 全绿（tsc 0 errors，152/152 tests，新增 5 个用例）；`/tmp` 副本真实启动服务冒烟：匿名 401、operator key 200、非法 `days` 400、PV/UV/设备识别正确。
- **踩坑 1**：开发模式 Vite 会把 `req.url` 重写为 `/index.html`，`finish` 时读 `req.path` 会记录错路径 → 改为中间件入口处捕获 path 与请求信息，并补回归测试。
- **踩坑 2**：测试期望值手算错误（访客哈希跨日轮换，7 天真人 UV 应为 3 而非 2）→ 修正断言。
- **踩坑 3**：SQLite 并列排序不确定 → 聚合查询补次级排序（国家维度未知值排末尾）。

## 2026-12-17 任务 5：管理员控制台 URL 门禁（四段式试运行 #5）

- **背景**：流量统计上线后确认管理员接口已由 `requireRole('operator') + requireAdmin()` 保护，但 `/console/admin`、`/console/traffic` 的 SPA 壳对所有访问者返回 200。要求非管理员连 URL 也不可访问。
- **白名单**：新增 `src/server/adminGate.ts`、`tests/admin-gate.test.ts`；修改 `server.ts`、`docs/architecture-map.md`、`docs/ai-retro.md`。
- **方案要点**：前端凭证存于 localStorage、仅在 `apiFetch` 时以 Bearer 头发送，浏览器直接导航不会携带 → 引入 HttpOnly 门禁 Cookie `nx_admin_gate`（HMAC-SHA256 签名，密钥由 operatorKey 派生；`SameSite=Lax`、`Path=/console`、`Secure` 仅在 HTTPS 下附加、12h 滑动续期）。`createAdminGateCookieIssuer` 挂在 `/api` 鉴权之后，仅当 `req.nexus` 为 `role=operator && accountRole=admin` 时下发/续期；`createAdminConsoleGate` 挂在 Wire 路由之后、Vite/SPA 之前，路径命中且 Cookie 无效直接返回纯文本 404。API 层鉴权语义不变（匿名 401、非管理员 403）。
- **验证**：`npm run check` 全绿（tsc 0 errors，159/159 tests，新增 6 个用例覆盖路径判定、签名/过期/篡改/换钥、Cookie 属性、404 隐藏、仅管理员获发 Cookie 与放行）；`/tmp` 副本生产模式隔离启动预检与线上实测：匿名访问两个 URL 返回 404，管理员登录后（`/api/auth/me` 下发 Cookie）返回 200。
- **踩坑 1**：浏览器文档导航不带 `Authorization` 头，无法直接用现有 Bearer 凭证拦截 HTML 请求 → 用签名 Cookie 作为「页面壳门禁」，数据仍由 API 双重校验。
- **踩坑 2**：本地 HTTP 开发环境若强制 `Secure` Cookie 会导致无法回传 → `Secure` 按请求是否 HTTPS（含 `X-Forwarded-Proto`）条件附加。
- **运维记录**：同步重置 `admin@silinex.xyz` 管理员密码并轮换 `token_hash`（旧会话全部失效），生产库仅 1 个 admin 账号。
