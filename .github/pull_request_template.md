## 变更说明
<!-- 一句话说明改了什么、为什么 -->

## 改动文件
<!-- 列出所有改动文件（或粘贴 git diff --name-only 输出） -->

## 任务白名单（可选）
<!-- 需要 Diff Guard 强制校验时填写，逗号分隔；例：ALLOW: src/server/wireCluster.ts, tests/wire-cluster.test.ts -->
ALLOW:

## AI 协作信息（如适用）
- [ ] 已按 AGENTS.md §8 四段式流程执行（探索 → 确认 → 实现 → 自审）
- [ ] 改动在声明的文件白名单内，无白名单外改动
- [ ] 未触碰 `data/`、`deploy/`、`dist/`、`docs/investors/`、`.env*`（禁止路径）
- [ ] 未擅自修改公共契约（`wireTypes.ts`、`schemas.ts`、`machinePaths.ts`、`openapi.yaml` 等）；如涉及已说明兼容性
- [ ] 未新增依赖（或已说明理由）

## 验证
- [ ] `npm run check` 本地通过（或粘贴原始输出）
- [ ] CI 通过
- [ ] 相关测试已补 / 已更新（未弱化断言）
- [ ] 已核对 `docs/known-debt.md`：未顺手修复无关历史包袱

## 风险与回滚
<!-- 风险点、影响面、回滚方式 -->
