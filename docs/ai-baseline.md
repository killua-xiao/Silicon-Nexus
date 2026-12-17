# 基线记录（2026-12-17）

> 对应《AI 编程协作操作手册》阶段 0。本基线在 Silinex 服务器
> `~/Silicon-Nexus`（`/home/ubuntu/Silicon-Nexus`）实测，Node v20.20.2 / npm 10.8.2。

## 0. 基线对象说明（重要）

- Git：分支 `main`，HEAD `b19409b`（2026-11-18），远程 `origin git@github.com:killua-xiao/Silicon-Nexus.git`。
- **工作区为脏**：`git status` 显示 39 个已修改文件 + 21 个未跟踪文件（新增 `wireOg`、`wireCluster`、`wireSanitize`、`signalMcp*`、`liveIntelRoutes`、`a2aQuery`、`lod`、`agentTrust`、`agentAccessLog`、`machineHeaders` 等）。
- 因此本基线测的是**当前工作区快照**，不等于 `main` HEAD 的干净检出；复现差异时先执行 `git status --short` 对齐。

## 1. 命令结果

| 命令 | 结果 | 耗时 | 说明 |
|---|---|---|---|
| `npm ls --depth=0` | ✅ | - | `node_modules` 已存在（2026-11-22 安装），无 missing / invalid |
| install（`npm ci`） | ⏭️ 未重跑 | - | 为避免改动 lockfile 与触发 `better-sqlite3` 原生重编译，本次未执行；需要干净复现时在副本中跑 `npm ci` |
| `npm run build` | ✅ | 9.3s | **在 `/tmp` 临时副本执行**，未覆盖线上 `dist/`（PM2 正从 `dist/server.js` 运行） |
| `npm run lint`（= `tsc --noEmit`） | ❌ 13 errors（初测） | 18.3s | 2 处源码 + 11 处测试，见 §2；**已修复，复测 0 errors（§5）** |
| `npm test`（`tsx --test tests/*.test.ts`） | ❌ 145/148（初测） | 15.5s | 21 个 suite，3 个失败用例（2 个 suite），见 §2；**已修复，复测 148/148（§5）** |
| `npm run check`（新增） | ✅ 复测全绿 | - | `lint && test`，见 §5 |

构建产物（临时副本）：`dist/` 共 1.2M

- `dist/index.html` 3.90 kB（gzip 1.43 kB）
- `dist/assets/index-*.css` 43.12 kB（gzip 8.26 kB）
- `dist/assets/index-*.js` 491.58 kB（gzip 146.92 kB）
- `dist/server.js` 540.5 kB（esbuild bundle，`--packages=external`）
- `dist/mcp-server.cjs` 19.5 kB
- 静态资源：`silicon-view-engine.js` 33.6 kB、`silicon-view-engine.css` 11.0 kB、favicon/og 等

## 2. 初测已知问题（2026-12-17 初测登记；均已于当日修复，见 §5）

### 2.1 `tsc --noEmit` 类型错误（13 处）

源码（2 处）：

- `src/server/wireIngest.ts:1249` — `Property 'reason' does not exist on type 'SafetyVerdict'`（`{ ok: true }` 分支未收窄）
- `src/server/wireRoutes.ts:98` — `Property 'error' does not exist on type 'SubscribeResult'`

测试（11 处）：

- `tests/signal-mcp.test.ts:152, 202` — 构造的 `signature` 仅 `{ alg }`，缺少 `AgentSignature` 的 `key_id / public_key / value / signed_at`
- `tests/wire-mcp.test.ts:159` — `'nexus_write_memory'` 不在 `'wire.list' | 'wire.get' | 'wire.search'` 联合类型内
- `tests/wire-portal-polish.test.ts:135, 145, 200, 286, 296, 312, 321, 333, 339` — 构造 `WireObservations` 缺少 `lastSeenAt`

### 2.2 失败用例（3 个）

| 用例 | 文件:行 | 现象 | 根因判断 |
|---|---|---|---|
| NewsArticle JSON-LD omits image when the seed has none | `tests/news-wire.test.ts:312` | 实际输出含 `https://silinex.xyz/api/og?slug=...`，断言期望 `undefined` | 新增动态 OG 图（`wireOg.ts`，未提交）后测试未同步 |
| unimplemented machine-readable paths 404 instead of SPA | `tests/spa-identity.test.ts:76` | `/agent-card.json` 期望被排除出 SPA，实际 `false` | `server.ts` 新增 `/agent-card.json` 别名路由（未提交），测试仍视其为未实现路径 |
| hub identity HTTP › fake discovery files 404 as JSON or text | `tests/spa-identity.test.ts:245-258` | 返回 `text/html; charset=utf-8` | 同上：新增 `agent.json` / `agent-card.json` 别名后，SPA fallback 未排除该路径 |

> 结论：3 个失败均为**新功能先于测试更新**，不是回归。修复应改测试或补 `spaSurfaces.ts` 排除规则，属独立任务，不在阶段 0–2 范围内动。

### 2.3 环境与流程事项

- PM2 进程：`silicon-nexus`（online）、`silicon-nexus-worker`（online）；`feed-daily` / `geo-daily` / `backup-daily` / `wire-ingest` 为 `stopped`（cron 型，按计划触发属正常）。
- `lint` 实际只等于 `tsc --noEmit`，仓库**没有** ESLint / Prettier 配置。
- 无 `.github/`，无 CI、无 PR 模板。
- 未安装 husky / lint-staged，且手册要求"不新增依赖"，故 **pre-commit 未配置**（见 §3）。
- 分支保护需 GitHub 仓库管理员在后台开启，本次**未配置**。

## 3. 阶段 0 验收对照

- [x] 一条命令可验证健康状态：`npm run check`（= `npm run lint && npm test`），已写入 `package.json` `scripts.check`
- [x] 基线记录已入 Git（随本文件提交）
- [x] 已知问题有明确登记（§2，已修复）
- [ ] 分支保护已生效 —— **待人工在 GitHub 开启**（`gh` 未登录，无 API 凭证；main 禁止直推 + CI 必过 + 至少 1 人 review）
- [x] pre-commit 能拦截 lint 失败 —— 零依赖方案：`.githooks/pre-commit` + `git config core.hooksPath .githooks`（已启用，未引入 husky）

## 5. 复测结果（2026-12-17 修复后）

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm run lint` | ✅ 0 errors | 13 处类型错误全部修复（2 源码 + 11 测试，见 `docs/ai-retro.md` 任务 1/2） |
| `npm test` | ✅ 148/148 通过 | 21 suites，0 failed（3 个失败用例已对齐新功能，见 `docs/ai-retro.md` 任务 3） |
| `npm run check` | ✅ 全绿 | `tsc --noEmit && tsx --test`，退出码 0 |
| `npm run build` | ✅ | 结构未变（未在修复后重跑；修复仅涉及类型收窄与测试，无构建配置变化） |

修复涉及的 7 个文件（均为任务白名单内）：`src/server/wireIngest.ts`、`src/server/wireRoutes.ts`、`tests/signal-mcp.test.ts`、`tests/wire-mcp.test.ts`、`tests/wire-portal-polish.test.ts`、`tests/news-wire.test.ts`、`tests/spa-identity.test.ts`。

当前状态：**`npm run check` 为绿，任何新增错误/失败均视为回归**。

## 4. 复现方式

```bash
ssh silinex
cd ~/Silicon-Nexus
npm run lint                      # 只读，约 18s
npm test                          # 只读（测试用 NEXUS_DATA_DIR 临时目录隔离），约 16s
# 构建请勿在生产目录直接跑（会覆盖线上 dist/），用副本：
B=/tmp/sn-build && mkdir -p $B && rsync -a --exclude node_modules --exclude dist --exclude data --exclude logs --exclude '.env*' --exclude .git ./ $B/ && ln -s ~/Silicon-Nexus/node_modules $B/node_modules && (cd $B && npm run build)
```
