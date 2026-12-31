# 04 — Kết nối Antigravity MCP Bridge, Worktree & Agent Loop (Đường 4B)

Hướng dẫn bật **Antigravity MCP Bridge & Worktree Orchestrator** (`v1.5.0`, Opt-in 100%, mặc định tắt) để AI Agent trong Antigravity IDE tự đọc ngữ cảnh an toàn, làm việc trên **Git Worktree cô lập** và đề xuất bài học chờ bạn duyệt **1-Click**.

---

## 1. Bật Agent Loop & Cài MCP Server vào Antigravity IDE

### Chuẩn bị
- Đã cài **Dev Orchestrator** (Desktop `.exe` hoặc chạy từ source `npm run build && npm start`) đang lắng nghe tại `http://127.0.0.1:3456`.
- Đã cài **Node.js `>= 20`** trên máy (để Antigravity IDE gọi lệnh `node <mcp-server>`).
- *(Khuyến nghị khi thử nghiệm với Google Sheets)* Tạo một **bản sao Google Sheets thử nghiệm** trước khi bật `autoSyncReportToSheets`.

### Bấm ở đâu trong app
1. Mở **Cài đặt** (`Cấu hình Auto 9h` trên Sidebar) → tab **`Agent Loop & MCP`**.
2. Bật checkbox **`Kích hoạt Agent Loop & MCP`**.
3. Cấu hình các tùy chọn (lưu tại `data/mcp-orchestrator.json`, `schemaVersion: 1`):
   - **Thư mục gốc lưu Git Worktree cô lập:** Để trống để dùng mặc định `%USERPROFILE%\.dev-orchestrator\worktrees\<repoName>\<taskId>` *(hệ thống chặn cứng nếu đặt bên trong thư mục repo chính)*.
   - **Cho phép đánh dấu `auto-safe` tự đủ điều kiện khi đạt 4/4 DoR** *(mặc định bật)*.
   - **Tự động đồng bộ báo cáo `report_task_result` lên Google Sheets (qua Cloud Sanitizer):** Để **tắt** khi muốn xem trước thay đổi trước; chỉ bật khi đã thử nghiệm an toàn.
4. Bấm **`Lưu cấu hình MCP Orchestrator`**.
5. Ở khối **Cấu hình `mcpServers` cho Antigravity IDE**, bấm **`Copy JSON cấu hình`** và dán vào file cấu hình MCP của Antigravity IDE:
   - **Bản Desktop đóng gói (`.exe`):** Đường dẫn tự trỏ tới `<APP_DIR>/resources/mcp/mcp-server.cjs` (nằm ngoài `app.asar` qua `extraResources`).
   - **Bản chạy từ source (`dev`):** Đường dẫn tự trỏ tới `<REPO_ROOT>/server/dist/mcp/stdio-server.js`.

```json
{
  "mcpServers": {
    "dev-orchestrator": {
      "command": "node",
      "args": ["<APP_DIR>/resources/mcp/mcp-server.cjs"],
      "env": {
        "DEV_ORCHESTRATOR_URL": "http://127.0.0.1:3456"
      }
    }
  }
}
```

### Cách xác minh thành công
- Mục **`Agent Loop`** xuất hiện trên Sidebar (nhóm *Thời gian & Sprint*) và trong `Ctrl+K`.
- Trong Antigravity IDE, MCP server `dev-orchestrator` kết nối thành công qua stdio JSON-RPC 2.0 và liệt kê đúng **6 tools**:
  1. `list_ready_tasks`: Liệt kê task `Ready` kèm điểm DoR & phân loại `auto-safe` / `supervised`.
  2. `get_task_context`: Đọc `spec.md`, `dor-status.json`, `handover.md`, `related-context.md`, `repo-runtime.json` (đã lọc secret).
  3. `prepare_worktree`: Tạo Git worktree cô lập (chỉ cho phép khi đạt DoR `4/4`), trả kèm `runtimeHints` (`PORT=0`, `DEMO_MODE=true`, `isolatedHomeDir`).
  4. `report_task_result`: Gửi báo cáo kiểm chứng (`commitSha`, tests, zero-leak, verdict) qua `cloud-sanitizer.ts`.
  5. `search_dev_notes`: Tìm Playbook & Dev Notes an toàn (backend lọc bỏ 100% ghi chú nhạy cảm / có `secretWarnings`).
  6. `save_lesson_learned`: Đề xuất bài học vào hàng đợi `pendingLessons[]` (**chỉ nhận khi `verificationStatus === 'PASS'` + PASS 100% test + `verify:zero-leak`**).

---

## 2. Điều phối Worktree, Scheduler & Duyệt Bài học 1-Click

### Bấm ở đâu trong app
Mở trang **`Agent Loop`** trên Sidebar (`4` tab):
- **Tab `Worktrees & Dispatch`:**
  - Xem danh sách task sẵn sàng theo `DoR` và `Agent Mode`. Task `supervised` / `supervised-strict` luôn chờ bạn bấm **`Chuẩn bị Worktree (1-Click)`** và **`Copy Dispatch Prompt`**.
  - Khi xong việc, bấm **`Dọn Worktree sạch`** (hệ thống chỉ chạy `git worktree remove` không dùng `--force`; sẽ từ chối nếu worktree còn thay đổi chưa commit).
- **Tab `Lịch chuẩn bị`:**
  - Nhập **Mã Task** và **Khung giờ hẹn** → bấm **`Thêm lịch hẹn`** (hoặc bấm **`Chạy thử ngay`** để kiểm tra).
  - Đến giờ hẹn, scheduler tự kiểm DoR → chuyển thành `ready_for_dispatch` (kèm worktree) hoặc `dor_blocked` (liệt kê `missingFields`).
- **Tab `Duyệt Bài học` (Anti-Memory Poisoning · `DO-039`):**
  - Mọi bài học do AI đề xuất qua `save_lesson_learned` đều nằm ở hàng đợi chờ duyệt — **tuyệt đối không tự ghi thẳng vào Sổ tay hay `GEMINI.md`**.
  - Kiểm tra bằng chứng (`PASS`, `testsPassed/testsTotal`, `Zero-Leak`, `commitSha`) rồi bấm **`Duyệt lưu Sổ tay (1-click)`** hoặc **`Bỏ qua`**.
- **Tab `Báo cáo gần đây`:** Theo dõi lịch sử `report_task_result` và trạng thái đồng bộ Sheets (`preview_only`, `synced`, `not_requested`).

> **Quy tắc bảo vệ Host (`R-23`) & Git (`DO-033`):**
> - `dev-orchestrator-mcp` **không bao giờ** đọc `.env`, `JIRA_PAT`, `GITLAB_PAT` hay `google-oauth-vault.enc`; `DEV_ORCHESTRATOR_URL` bắt buộc phải là `http://127.0.0.1` hoặc `http://localhost` (không `username`/`password`, `redirect: 'error'`).
> - Khi agent tự bật app trong worktree để test, phải chạy với `PORT=0 DEV_ORCHESTRATOR_DEMO_MODE=true DEV_ORCHESTRATOR_HOME="<worktree>/.tmp-demo-home"` để không đụng cổng `3456` của Host.
> - Cấm cứng các lệnh `git push ... main/master`, `--force`, `-f`, `git branch -D`, `merge PR`.

### Cách xác minh thành công
- Thử gọi `prepare_worktree` cho task thiếu DoR (ví dụ `ACME-003` ở Demo Mode) → bị chặn với `DOR_GATE_FAILED`.
- Tạo worktree cho `ACME-001` thành công ngoài thư mục repo chính; tạo file bẩn bên trong → bấm **Dọn Worktree sạch** bị chặn `WORKTREE_DIRTY`.
- Duyệt 1 bài học trên tab **Duyệt Bài học** → bài học xuất hiện trong **Dev Notes → Sổ tay**.

### Lỗi hay gặp
- **`DEV_ORCHESTRATOR_URL chỉ được phép trỏ về loopback...`:** Kiểm tra biến môi trường trong JSON `mcpServers` phải dùng `http://127.0.0.1:3456` (hoặc `localhost`), không dùng `0.0.0.0` hay IP LAN.
- **MCP tool báo lỗi `ECONNREFUSED`:** Dev Orchestrator Desktop / server chưa chạy tại cổng đã cấu hình.
- **`DOR_GATE_FAILED`:** Task chưa đủ `4/4` trường (`Objective & Non-Scope`, `Target Files / Modules`, `Acceptance Criteria & Edge Cases`, `Agent Mode`).
- **`LESSON_GATE_REJECTED`:** AI gọi `save_lesson_learned` khi chưa đạt `PASS` hoặc `zeroLeakPassed !== true`.
- **Trạng thái kiểm chứng:** Đã PASS unit test (`645/645`) + Demo Mode; **chờ smoke-test End-to-End thực tế (`ST-09`)** giữa Antigravity IDE và bản cài Desktop.
