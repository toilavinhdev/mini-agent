# Trạng thái công việc

Nguồn duy nhất theo dõi tiến độ. Định nghĩa task và tiêu chí nghiệm thu (AC) nằm ở
`docs/plan.md` mục 5; file này chỉ ghi trạng thái, quyết định phát sinh và handoff.

- Cập nhật lần cuối: 2026-12-16
- Người cập nhật: session Phase 4 (MVP hoàn thành)

## 1. Tổng quan

| Hạng mục | Giá trị |
|---|---|
| Mốc hiện tại | **MVP (P0) hoàn thành** — Giai đoạn 0–4 xong; bắt đầu V1 (Giai đoạn 5) |
| Giai đoạn | Giai đoạn 5 — V1 (chưa bắt đầu) |
| Task hoàn thành | T0.1–T0.5, T1.1–T1.8, T2.1–T2.6, T3.1–T3.6, T4.1–T4.6 |
| Task đang làm | Không có |
| Task tiếp theo | T5.1 — stream + retry/backoff + phân loại lỗi provider |
| Blocker | Chưa smoke test provider thật (chờ `DEEPSEEK_API_KEY`); T4.3 mới test tự động, chưa test thủ công trên terminal thật |
| Git | Nhánh `master` (working tree sạch), đã push lên `origin/master`; commit Phase 4 xem `git log` |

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
| 5 | T5.1 | Stream + retry/backoff + phân loại lỗi provider | Todo | **Next** (V1) |
| 5 | T5.2 | Context: ngưỡng, lược bỏ tool result cũ, tóm tắt | Todo | V1 |
| 5 | T5.3 | Session lưu/mở/tách nhánh (JSONL) | Todo | V1 |
| 5 | T5.4 | Workspace info + đọc file chỉ dẫn dự án | Todo | V1 |
| 5 | T5.5 | Todo list + plan mode | Todo | V1 |
| 5 | T5.6 | Chạy test/build/lint sau khi sửa | Todo | V1 |
| 5 | T5.7 | Checkpoint/rollback file agent ghi/sửa | Todo | V1 |
| 5 | T5.8 | Lệnh CLI: xóa, tóm tắt, chọn model, xem chi phí | Todo | V1 |
| 5 | T5.9 | Log JSONL đầy đủ + redaction | Todo | V1 |
| 5 | T5.10 | Bộ eval + runner + chỉ số (mục 8) | Todo | V1 |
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

## 4. Trạng thái working tree

Sạch sau commit bổ sung comment. Toàn bộ file `src/**` và helper trong `test/**` đã có
comment/summary tiếng Việt theo quy ước mới; cập nhật `AGENTS.md` và `docs/status.md`.

## 5. Handoff cho session sau

1. Đọc `AGENTS.md`, `docs/spec.md`, `docs/plan.md` (ít nhất mục 1–5, 9), rồi đọc file này.
2. Kiểm tra mục 1 và 2 để biết task hiện tại; nếu có `In Progress`, tiếp tục task đó.
3. Task kế tiếp: **T5.1** — stream + retry/backoff + phân loại lỗi provider (V1).
4. Lệnh kiểm tra Phase 4: `npm run build`, `npm test` (81 test), `npm run lint`,
   `npm run format:check`. Chưa cần API key.
5. MVP chạy được: `npm run build` rồi `node dist/index.js` (cần `DEEPSEEK_API_KEY`).
6. Sau khi làm xong task: cập nhật bảng trạng thái, ghi session log, cập nhật mục 4–5.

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
