# Trạng thái công việc

Nguồn duy nhất theo dõi tiến độ. Định nghĩa task và tiêu chí nghiệm thu (AC) nằm ở
`docs/plan.md` mục 5; file này chỉ ghi trạng thái, quyết định phát sinh và handoff.

- Cập nhật lần cuối: 2026-12-16
- Người cập nhật: session Phase 6 (TUI tối giản hoàn thành)

## 1. Tổng quan

| Hạng mục | Giá trị |
|---|---|
| Mốc hiện tại | **MVP + V1 + TUI tối giản hoàn thành** — tiếp theo V2 |
| Giai đoạn | V2 — mở rộng (chưa chia task chi tiết) |
| Task hoàn thành | T0.1–T0.5, T1.1–T1.8, T2.1–T2.6, T3.1–T3.6, T4.1–T4.6, T5.1–T5.10, T6.1–T6.5 |
| Task đang làm | Không có |
| Task tiếp theo | Lên kế hoạch V2: F2.5 đổi provider, F3.10 tool nền, F3.11 web, F5.5 memory, F8.4 chen chỉ dẫn, F8.6 non-interactive, F10.1–F10.5 |
| Blocker | Không có; smoke test provider thật/eval live pass 7/7; TUI đã smoke thủ công trên tmux TTY; non-interactive/CI mode là V2 (hiện non-TTY báo lỗi) |
| Git | Nhánh `master` (working tree sạch), đã push lên `origin/master`; commit Phase 6 (TUI) xem `git log` |

## 2. Bảng trạng thái công việc

Quy ước: `Todo` → `In Progress` → `Done` (hoặc `Blocked`). Chỉ đánh `Done` khi AC trong
`docs/plan.md` mục 5 đã được kiểm chứng (test/build/lint hoặc bằng chứng cụ thể).

| GĐ | Task | Nội dung | Trạng thái | Ghi chú |
|---|---|---|---|---|
| 0 | T0.1 | Chốt câu hỏi mở, cập nhật quyết định | Done | Q1–Q13 đã chốt (`docs/plan.md` mục 9) |
| 0 | T0.2 | `package.json`, `tsconfig` strict, ESLint/Prettier, vitest | Done | build/test/lint/format:check chạy được |
| 0 | T0.3 | `config/default.json` + schema zod + loader gộp tầng | Done | Schema strict + loader env/user/project/core + test |
| 0 | T0.4 | Cấu trúc thư mục + module rỗng theo 3.1 | Done | Placeholder module + test import boundary |
| 0 | T0.5 | CI: build + test + lint | Done | `.github/workflows/ci.yml` (thêm format:check) |
| 1 | T1.1 | `model/`: kiểu trung lập + `FakeModelClient` | Done | `src/model/types.ts`, `fake.ts` |
| 1 | T1.2 | `tools/`: registry + executor + `echo` tool | Done | Validate zod, truncate, envelope, authorizer hook |
| 1 | T1.3 | `agent/loop`: vòng lặp, context, dừng khi end/limit/abort | Done | Hội thoại nhiều lượt qua `ConversationContext` |
| 1 | T1.4 | Xử lý lỗi validate/execute/unknown tool | Done | Luôn trả `ToolResult(error)`, loop tiếp tục |
| 1 | T1.5 | Giới hạn bước + phát hiện lặp (N=3) | Done | Cấu hình từ `limits` |
| 1 | T1.6 | Event stream | Done | `turn_start/model_start/model_end/tool_call/tool_result/turn_end` |
| 1 | T1.7 | Nối config vào loop + `usage/cost` | Done | `UsageTracker`, dừng khi vượt cost/turn hoặc cost/session |
| 1 | T1.8 | Adapter Anthropic Messages API (DeepSeek `/anthropic`) | Done | Mock HTTP test pass; smoke thật chờ key |
| 2 | T2.1 | `workspace/`: root, path an toàn, ignore | Done | Chặn `..`, absolute ngoài root, symlink thoát root; `.gitignore` cơ bản |
| 2 | T2.2 | `read_file`, `list_dir`, `find_files`, `grep` | Done | Giới hạn kết quả + ignore + glob cơ bản |
| 2 | T2.3 | `write_file`, `edit_file` (khớp duy nhất) | Done | Lỗi khi 0 hoặc >1 khớp |
| 2 | T2.4 | `bash`: timeout, kill process group, capture output | Done | Timeout cap, kill process group, capture stdout/stderr, abort |
| 2 | T2.5 | Truncate output + ghi chú cho model | Done | `truncateOutput` + test read_file bị cắt |
| 2 | T2.6 | Test tích hợp sửa file + chạy `bash` kiểm tra | Done | `test/integration/tools-integration.test.ts` |
| 3 | T3.1 | Permission engine + rule matching | Done | Defaults + rule specificity + deny>ask>allow |
| 3 | T3.2 | Nối executor với permission; `ask` không callback ⇒ deny | Done | `requestApproval` callback, thiếu callback ⇒ denied |
| 3 | T3.3 | Preview diff/nội dung trong `permission_request` | Done | `simpleDiff` cho write/edit; payload redacted |
| 3 | T3.4 | Path confinement cho toàn bộ thao tác file | Done | Test cả 6 tool file từ chối path ngoài root |
| 3 | T3.5 | Redaction secret + system prompt chống prompt-injection | Done | `redactSecrets`/`redactValue`/`withRedaction`; prompt test |
| 3 | T3.6 | Abort giữa tool đang chạy | Done | Tool cancelled + các call còn lại cancelled, đủ result |
| 4 | T4.1 | REPL `readline`: nhập yêu cầu, render event, hiển thị cost | Done | `src/ui/{render,repl,cli}.ts`; hiển thị turn + session cost |
| 4 | T4.2 | Prompt permission trên terminal (y/n, preview) | Done | Prompt summary + preview, trả allow/deny |
| 4 | T4.3 | Ctrl+C: hủy turn; lần 2 khi idle thoát | Done | Test tự động; chưa test thủ công terminal thật |
| 4 | T4.4 | Lệnh `/help`, `/exit` | Done | Thêm `/quit` alias |
| 4 | T4.5 | Kịch bản demo: repo mẫu có lỗi → sửa → chạy test | Done | `examples/demo-project` + test tích hợp CLI với FakeModel |
| 4 | T4.6 | Tài liệu sử dụng + cấu hình mẫu | Done | README (quick start/config/demo) + `examples/mini-agent.config.json` |
| 5 | T5.1 | Stream + retry/backoff + phân loại lỗi provider | Done | SSE stream + Fake streaming; retry lỗi tạm thời; config `model.maxRetries` |
| 5 | T5.2 | Context: ngưỡng, lược bỏ tool result cũ, tóm tắt | Done | `compaction.ts`; event `context_compacted`; `/summarize` |
| 5 | T5.3 | Session lưu/mở/tách nhánh (JSONL) | Done | `SessionStore` + `/save`, `/sessions`, `/open`, `/branch`; auto-save sau turn |
| 5 | T5.4 | Workspace info + đọc file chỉ dẫn dự án | Done | `workspace/info.ts`; system prompt gồm OS/git/AGENTS.md/CLAUDE.md; `/add` |
| 5 | T5.5 | Todo list + plan mode | Done | `todo_write` + `/todos`; plan mode read-only qua `/plan on|off` |
| 5 | T5.6 | Chạy test/build/lint sau khi sửa | Done | Detect scripts `npm test/build/lint` đưa vào system prompt Verification |
| 5 | T5.7 | Checkpoint/rollback file agent ghi/sửa | Done | `CheckpointManager` + capture trong executor + `/rollback`; không rollback shell |
| 5 | T5.8 | Lệnh CLI: xóa, tóm tắt, chọn model, xem chi phí | Done | `/clear`, `/summarize`, `/model`, `/cost` (+ session/add/todo/plan/rollback) |
| 5 | T5.9 | Log JSONL đầy đủ + redaction | Done | `JsonlLogger`, log startup/model events/permission; redaction; test CLI log |
| 5 | T5.10 | Bộ eval + runner + chỉ số (mục 8) | Done | `eval/run.ts`, tasks E1–E7, `--fake` 7/7 pass, metrics JSONL + summary |
| 6 | T6.1 | TUI screen buffer/layout thuần ANSI | Done | `src/ui/tui/screen.ts`; snapshot 80x24/60x12, scroll, approval panel |
| 6 | T6.2 | TUI input raw mode + key handling | Done | `src/ui/tui/keys.ts`; UTF-8, history, cursor, Ctrl/scroll keys |
| 6 | T6.3 | Render AgentEvent vào TUI (stream/spinner/tool/cost/scroll) | Done | `src/ui/tui/tui.ts`; streaming, spinner, tool result, header cost/context |
| 6 | T6.4 | Permission panel + preview diff + y/n/Ctrl+C | Done | Panel preview, y/Y allow, n/Esc/other deny, Ctrl+C deny+abort |
| 6 | T6.5 | Wiring CLI (`--plan`), cleanup terminal, reuse session/logger/commands | Done | `src/ui/cli.ts`, `src/index.ts`; test CLI TUI; smoke tmux TTY |
| 6 | T6.6 | Bỏ REPL, TUI mặc định duy nhất; non-TTY báo lỗi | Done | Xóa `src/ui/repl.ts`, `render.ts`, `test/unit/ui.test.ts`; command type sang `src/ui/command.ts`; 129 test pass |
| 6 | T6.7 | Render markdown tối giản sang ANSI trong TUI | Done | `src/ui/tui/markdown.ts`; heading/list/code/table/link/inline; streaming thay raw tại `model_end`; ANSI-aware wrap/fit |
| 6 | T6.8 | Gợi ý lệnh `/...` trong ô input | Done | Panel lọc prefix, Up/Down chọn, Tab complete, Enter chạy, Esc ẩn; test screen + TuiApp |
| — | V2 | MCP, skill, hook, subagent, web tool, memory, non-interactive | Todo | Chưa chia task chi tiết |

## 3. Quyết định phát sinh

Quyết định kiến trúc/công nghệ chính thức nằm ở `docs/plan.md` mục 4, 6, 9.
Chỉ ghi ở đây các quyết định nhỏ phát sinh trong quá trình làm việc:

| Ngày | Quyết định | Lý do |
|---|---|---|
| 2026-12-16 | Commit gắn mã task theo plan trong ngoặc vuông (vd `[T2.1]`, range `[T2.1-T2.6]`); không dùng `[NO-TICKET]`; chỉ commit tài liệu đầu tiên không có mã | Yêu cầu người dùng (cập nhật sau Phase 1) |
| 2026-12-16 | Theo dõi tiến độ trong `docs/status.md`, không nhân bản định nghĩa task | Tránh lệch với `docs/plan.md` |
| 2026-12-16 | Package ESM (`type: module`), TS strict + NodeNext, zod schema `.strict()`, env override `MINI_AGENT_*` | Nhất quán với Node >= 22, bắt lỗi cấu hình sớm |
| 2026-12-16 | Adapter Anthropic gửi cả `x-api-key` và `Authorization: Bearer`; `ToolSpec`/`ToolCall`/`ToolResult` đặt ở `tools/types.ts` để tools không import model | Tương thích DeepSeek Anthropic endpoint; giữ đúng import boundary |
| 2026-12-16 | Permission matching: actionClass weight 1, tool/path/commandPrefix weight 2; specificity cao thắng, cùng specificity thì deny > ask > allow | Đáp ứng “rule cụ thể hơn thắng rule chung hơn” + thứ tự ưu tiên |
| 2026-12-16 | `turn_end` event mang thêm `sessionUsage`; REPL terminal mode bật khi cả input/output là TTY; test dùng terminal=false | Hiển thị cost phiên trên CLI; test ổn định |
| 2026-12-16 | Quy ước comment code: tiếng Việt; mọi function/method/class có summary ngắn; comment theo nhịp logic, chỗ rối comment sâu hơn; test chỉ comment phần khó hiểu | Yêu cầu người dùng |
| 2026-12-16 | Retry cấu hình trong `model.maxRetries`/`retryBaseDelayMs`/`retryMaxDelayMs`; env `MINI_AGENT_MAX_RETRIES` | T5.1 |
| 2026-12-16 | Eval fixture dùng ESM JavaScript + `node:test` (không cần dependency trong workspace tạm) | Runner eval chạy nhanh, ổn định trên CI |
| 2026-12-16 | Session lưu tại `~/.mini-agent/sessions/<id>.jsonl`, log tại `~/.mini-agent/logs/agent-<date>.jsonl` | T5.3/T5.9 |
| 2026-12-16 | `todo_write` xếp `actionClass: read` vì chỉ sửa metadata phiên, không ghi filesystem | Dùng được trong plan mode |
| 2026-12-16 | Smoke test DeepSeek qua Anthropic endpoint và eval live pass 7/7 (E1–E7); key truyền qua `DEEPSEEK_API_KEY` lúc chạy, không ghi vào config/log/repo | Xác nhận adapter stream/tool use/permission hoạt động thật |
| 2026-12-16 | Ưu tiên làm TUI tối giản (Giai đoạn 6) trước V2; D13 đề xuất ANSI thuần + Node built-ins, `--tui` opt-in, fallback REPL | Yêu cầu người dùng |

## 4. Trạng thái working tree

Sạch sau commit gợi ý lệnh TUI. Cập nhật `screen.ts`, `tui.ts` (panel suggestions),
test screen/app, README, plan, status; giữ markdown TUI từ commit trước.

## 5. Handoff cho session sau

1. Đọc `AGENTS.md`, `docs/spec.md`, `docs/plan.md` (ít nhất mục 1–5, 9), rồi đọc file này.
2. Kiểm tra mục 1 và 2 để biết task hiện tại; nếu có `In Progress`, tiếp tục task đó.
3. Task kế tiếp: **V2** — cần chia task chi tiết trong `docs/plan.md` trước khi code.
4. Lệnh kiểm tra: `npm run build`, `npm test` (134 test), `npm run lint`,
   `npm run format:check`, `npm run eval -- --fake` (7/7 pass). Chưa cần API key.
5. Chạy TUI: `node dist/index.js` (mặc định; cần TTY), thêm `--plan` nếu muốn read-only.
   Non-TTY hiện báo lỗi vì chưa có non-interactive mode (V2).
6. Eval live: `DEEPSEEK_API_KEY=... npm run eval -- --live` (đã pass 7/7); không commit key.
7. Sau khi làm xong task: cập nhật bảng trạng thái, ghi session log, cập nhật mục 4–5.

## 6. Session log

| Ngày | Tóm tắt | Kết quả | File thay đổi |
|---|---|---|---|
| 2026-12-16 | Đọc spec, sinh tài liệu kế hoạch/kiến trúc/công nghệ/ADR/câu hỏi mở; gộp thành `docs/plan.md`; chốt Q1–Q13; tạo `config/default.json`, `README.md`, `AGENTS.md`, `docs/status.md`; init git local; commit đầu; push lên GitHub | Planning xong; đã push `master` lên `origin` | Tất cả file docs/config hiện có |
| 2026-12-16 | Phase 0: khởi tạo package/tooling (TS strict, ESLint/Prettier, vitest), config schema + loader nhiều tầng, cấu trúc module placeholder, CI workflow | T0.2–T0.5 Done; 14 test pass; build/lint/format:check pass | `package.json`, `package-lock.json`, `tsconfig.json`, `eslint.config.js`, `.prettierrc.json`, `.prettierignore`, `.github/workflows/ci.yml`, `src/**`, `test/unit/**`, `docs/plan.md`, `docs/status.md`, `config/default.json`, `README.md` |
| 2026-12-16 | Phase 1: model types + FakeModelClient + Anthropic adapter, tool registry/executor/echo, agent loop (limits, loop detection, abort, cost, events), usage/cost tracker | T1.1–T1.8 Done; 41 test pass; build/lint/format:check pass | `src/model/**`, `src/tools/**`, `src/agent/**`, `src/logging/index.ts`, `test/unit/*.test.ts`, `test/helpers.ts`, `docs/status.md` |
| 2026-12-16 | Phase 2: workspace path safety/ignore/glob, file tools (read/list/find/grep/write/edit), bash tool (timeout/process group/abort), integration test edit+bash | T2.1–T2.6 Done; 58 test pass; build/lint/format:check pass | `src/workspace/**`, `src/tools/{files,bash,index}.ts`, `test/unit/{workspace,files-tools,bash}.test.ts`, `test/integration/tools-integration.test.ts`, `AGENTS.md`, `docs/status.md` |
| 2026-12-16 | Phase 3: permission engine + rules, executor approval flow, diff preview redacted, secret redaction utilities, path confinement tests, abort during tool | T3.1–T3.6 Done; 72 test pass; build/lint/format:check pass | `src/permission/index.ts`, `src/tools/diff.ts`, `src/logging/index.ts`, `src/tools/{types,executor,files,index}.ts`, `src/config/schema.ts`, `test/unit/{permission,logging}.test.ts`, `test/unit/*`, `test/helpers.ts`, `AGENTS.md`, `docs/status.md` |
| 2026-12-16 | Phase 4: CLI REPL, event renderer, permission prompt, Ctrl+C handling, CLI wiring, demo project + scripted demo test, README usage + sample config | T4.1–T4.6 Done; MVP hoàn thành; 81 test pass; build/lint/format:check pass | `src/ui/**`, `src/index.ts`, `src/agent/{events,loop}.ts`, `vitest.config.ts`, `examples/**`, `test/unit/ui.test.ts`, `test/integration/cli.test.ts`, `README.md`, `docs/status.md` |
| 2026-12-16 | Bổ sung quy ước comment tiếng Việt vào AGENTS.md; thêm summary cho toàn bộ function/class/method trong `src/**`, comment theo nhịp logic, comment sâu cho phần khó; thêm summary cho helper test | Comment đã cập nhật toàn bộ; 81 test pass; build/lint/format:check pass | `AGENTS.md`, `docs/status.md`, `src/**/*.ts`, `test/helpers.ts`, `test/unit/*.test.ts`, `test/integration/cli.test.ts` |
| 2026-12-16 | Phase 5 (V1): streaming + retry/backoff, compaction context, session JSONL/branch, workspace info + instructions + verify commands, todo + plan mode, checkpoint/rollback, CLI commands, JSONL logger redaction, eval suite E1–E7 | T5.1–T5.10 Done; V1 hoàn thành; 111 test pass; eval fake 7/7; build/lint/format:check pass | `src/agent/**`, `src/workspace/**`, `src/model/**`, `src/logging/index.ts`, `src/permission/index.ts`, `src/tools/executor.ts`, `src/ui/**`, `config/default.json`, `eval/**`, `package.json`, `test/**`, `README.md`, `AGENTS.md`, `docs/plan.md`, `docs/status.md` |
| 2026-12-16 | Smoke test DeepSeek thật qua `npm run eval -- --live`: chạy đủ E1–E7 (stream + tool use + permission + verify) | 7/7 pass, tổng cost ~$0.011, không có policy violation; key không lưu repo | `docs/status.md` (kết quả ghi ở /tmp/eval-live-all.jsonl, không commit) |
| 2026-12-16 | Lập kế hoạch TUI tối giản (Giai đoạn 6) trước V2: layout, input raw mode, event rendering, permission panel, wiring `--tui`; D13 Proposed | Kế hoạch đã cập nhật; chưa code | `docs/plan.md`, `docs/status.md` |
| 2026-12-16 | Triển khai TUI tối giản: screen buffer ANSI thuần, key reducer, TuiApp, panel xin phép, wiring `--tui`/`--plan`, fallback REPL; D13 chuyển Accepted | T6.1–T6.5 Done; 134 test pass; eval fake 7/7; smoke tạm trên tmux TTY | `src/ui/tui/**`, `src/ui/cli.ts`, `src/ui/index.ts`, `src/index.ts`, `test/unit/tui-*.test.ts`, `test/integration/tui-cli.test.ts`, `README.md`, `docs/plan.md`, `docs/status.md` |
| 2026-12-16 | Cho phép `model.apiKey` trong config user/project (`~/.mini-agent/config.json`, `.mini-agent.json` gitignored); env `DEEPSEEK_API_KEY` vẫn thắng; tạo `~/.mini-agent/config.json` chứa key cục bộ | Không cần export mỗi lần chạy; key không nằm trong repo | `src/config/schema.ts`, `src/model/anthropic.ts`, `test/unit/config.test.ts`, `test/unit/model-anthropic.test.ts`, `README.md`, `AGENTS.md`, `docs/plan.md`, `docs/status.md` |
| 2026-12-16 | Bỏ hoàn toàn REPL; TUI là UI mặc định duy nhất; non-TTY throw lỗi yêu cầu TTY; `--tui` thành no-op tương thích | Yêu cầu người dùng | `src/ui/cli.ts`, `src/ui/tui/tui.ts`, `src/ui/command.ts`, `src/ui/index.ts`, `src/index.ts`, xóa `src/ui/repl.ts`, `render.ts`, `test/unit/ui.test.ts`, cập nhật test CLI sang TUI |
| 2026-12-16 | Thêm markdown renderer tối giản ANSI cho TUI (heading/list/code fence/quote/table/inline/link); wrap/fit ANSI-aware; streaming thay raw bằng markdown khi `model_end` | Yêu cầu người dùng | `src/ui/tui/markdown.ts`, `src/ui/tui/screen.ts`, `src/ui/tui/tui.ts`, `test/unit/tui-markdown.test.ts`, `test/unit/tui-{screen,app}.test.ts`, `README.md`, `AGENTS.md`, `docs/plan.md`, `docs/status.md` |
| 2026-12-16 | Thêm gợi ý lệnh `/...` trong ô input TUI: lọc prefix, panel chọn bằng Up/Down, Tab complete, Enter chạy, Esc ẩn | Yêu cầu người dùng | `src/ui/tui/screen.ts`, `src/ui/tui/tui.ts`, `test/unit/tui-screen.test.ts`, `test/unit/tui-app.test.ts`, `README.md`, `docs/plan.md`, `docs/status.md` |
