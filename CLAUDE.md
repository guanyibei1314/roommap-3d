# roommap-3d

- 用 bun。相关测试：`bun test test/<文件>`。全套：`bun run typecheck && bun run test`，合计约 8 秒。
- 测试日志里的 `workers_ai_run_error` 和 `capacity temporarily exceeded` 不代表失败，以最后的 pass/fail 计数为准。
- `scripts/blind-test.mjs` 会把 `/api/*` 转发到线上 Worker，占用真实额度。只在改了界面或识别流程时跑一次，先 `bun run build`，需要 Python 版 Playwright。
- 任何更新正式版的操作都先问我，包括 `npx wrangler deploy`、`npx wrangler versions deploy` 和 `npx wrangler rollback`。`npx wrangler versions upload --preview-alias <名称>` 只更新预览地址，不影响正式版。
