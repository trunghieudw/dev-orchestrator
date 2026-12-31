# 01 — Kết nối Jira DC, Confluence, Git Repos & AI Runtime (Đường 1)

Đây là cấu hình nền tảng cho mọi Developer dùng **Dev Orchestrator** hằng ngày: kéo ngữ cảnh Jira/Confluence, tạo nhánh Git an toàn, xuất Task Pack `.ai/tasks/` và cấu hình **Repo & AI Runtime** để AI tự build/test.

---

## 1. Jira Data Center & Confluence (PAT)

### Chuẩn bị
1. Tài khoản trên Jira Data Center (ví dụ `https://jira.example.com`).
2. Vào Jira → **Profile** (góc trên bên phải) → **Personal Access Tokens** → **Create token** → copy chuỗi PAT.
3. *(Tùy chọn)* Nếu có dùng Confluence DC (ví dụ `https://confluence.example.com`), tạo tương tự **Personal Access Token** trên Confluence.
4. Nếu hệ thống nội bộ dùng chứng chỉ TLS tự ký, đảm bảo biến `ALLOW_SELF_SIGNED_SSL=true` được bật trong `%USERPROFILE%\.dev-orchestrator\.env` (mặc định là `true`).

### Bấm ở đâu trong app
1. Mở **Welcome Onboarding** (lần đầu) hoặc bấm nút **Kết nối & Repos** ở góc dưới Sidebar để mở **ConnectWizard** (`3` bước):
   - **Bước `1. Jira`:** Nhập **Jira Base URL** (`https://jira.example.com`) và dán **Jira PAT** → bấm **Test kết nối**.
   - **Bước `2. Confluence`:** Nhập **Confluence Base URL** (hoặc bỏ qua nếu không dùng) và **Confluence PAT** → bấm **Test kết nối**.
2. Bấm **Lưu** ở bước cuối (`3. Workspace`) để lưu xuống `%USERPROFILE%\.dev-orchestrator\.env` và nạp nóng vào RAM (không cần restart).

### Cách xác minh thành công
- Thẻ người dùng xanh hiện lên: `Xin chào, <Tên của bạn>` kèm dấu tích xanh.
- Quay lại **Task Workspace**, cột trái **Task Inbox** tải được danh sách task của bạn (`Đang làm`, `Tất cả`, `Theo US`), và chấm trạng thái Jira dưới Sidebar chuyển sang màu xanh.

### Lỗi hay gặp
- **HTTP 401 / 403:** PAT hết hạn hoặc thiếu quyền đọc project; tạo lại PAT mới và lưu lại trong Wizard.
- **Lỗi SSL `unable to verify the first certificate`:** Đặt `ALLOW_SELF_SIGNED_SSL=true` trong `%USERPROFILE%\.dev-orchestrator\.env` và khởi động lại app.

---

## 2. Git Repos, `baseBranch` & Repo AI Runtime

### Chuẩn bị
- Git `>= 2.38` đã cài trên máy và các thư mục repo BE/FE/Mobile đã clone sẵn.
- Các repo cần có `origin` trỏ đúng remote nếu dùng tính năng kiểm tra conflict hoặc tạo nhánh từ `origin/staging`.

### Bấm ở đâu trong app
1. Trong **ConnectWizard → Bước `3. Workspace`**:
   - Nhập **Thư mục lưu Task Pack (`aiTasksRoot`)** (mặc định `<REPO_ROOT>/.ai/tasks`).
   - Nhập **Nhánh gốc chung** (ví dụ `origin/staging` hoặc `origin/develop`).
   - Bấm **Thêm Repo** cho từng dự án BE / FE / Mobile: điền **Tên**, **Đường dẫn thư mục Git**, **Từ khóa khớp**, và **Nhánh gốc** riêng (nếu repo đó dùng nhánh gốc khác nhánh chung).
2. Mở **Cài đặt** (`Cấu hình Auto 9h` trên Sidebar) → tab **`Repo & AI Runtime`**:
   - Mở từng repo và bấm **Tự quét** (auto-detect `.NET`, `Angular`, `React Vite`, `CRA`, `Next.js`, `Flutter`, `React Native`, `Expo`, `.NET MAUI`, `Android Native`).
   - Kiểm tra các lệnh `buildCmd`, `testCmd`, `startCmd`, `healthUrl` và `readyTimeoutSec` (`5..180` giây) → bấm **Lưu cấu hình Runtime** (lưu cô lập tại `data/repo-runtime.json`, `schemaVersion: 1`).

### Cách xác minh thành công
- Dưới mỗi repo trong Wizard hiện số lượng nhánh `origin/*` hợp lệ để chọn làm nhánh gốc.
- Trong **Repo & AI Runtime**, badge trạng thái của repo hiển thị đầy đủ; khi xuất **Task Pack** ở chế độ `Chuẩn` hoặc `Nghiêm ngặt`, file `kickoff-prompt.md` tự chèn đúng lệnh Build / Test / Start / Health URL của từng repo đã chọn.

### Lỗi hay gặp
- **Trùng `Repo ID`:** Đổi tên/ID từng repo khác nhau (`be`, `fe`, `mobile`) trước khi lưu.
- **`git merge-tree` không chạy:** Kiểm tra `git --version` phải `>= 2.38`.

---

## 3. Luồng làm việc hằng ngày & Task Pack `.ai/tasks/`

### Chuẩn bị
- Đã kết nối Jira + ít nhất 1 Git repo.
- Nếu dùng API Test với hệ thống SSO, xem thêm mục **Smart Paste** trong [docs/install-guide.md](../install-guide.md#bước-3--cấu-hình-nhanh-api-test-cho-hệ-thống-sso-jwt-ngắn-hạn).

### Bấm ở đâu trong app
- **Mở nhanh toàn cục:**
  - `Ctrl+K`: Mở **Command Palette** nhảy nhanh tới trang, task hoặc Dev Note.
  - `Ctrl+Alt+N` (Windows Desktop) / `Alt+N`: Mở **Quick Note** / **Floating Note Assistant**.
- **Trong `Task Workspace`:**
  - Tab **`Task Pack & Git`** (`Alt+1`): Chọn repo, nhánh (`feature`/`bugfix`/`hotfix` hoặc `Chung <PARENT-KEY>`), dán ảnh `Ctrl+V`, chọn prompt profile và bấm xuất `spec.md` + `kickoff-prompt.md` vào `.ai/tasks/<folderKey>/`.
  - Tab **`Phân rã US`** / **`Sub-task`** (`Alt+5`): Có mặt trên `Story`, `Epic`, `Task` và `Bug` để sinh prompt phân rã, tự đồng bộ `.ai/tasks/<KEY>-breakdown-subtasks.json` và tạo hàng loạt Sub-task lên Jira DC (hoặc gộp/tách Sub-task).
  - Tab **`API Test`** (`Alt+2`) & **`Logwork & QA`** (`Alt+3`): Test endpoint theo `git diff`, nhập/xuất Postman v2.1, logwork 9h và bàn giao QA (`Smart QA Handoff`).

> **Nguyên tắc Zero-Exposure:** Dev Orchestrator **không bao giờ** ghi `JIRA_PAT`, `CONFLUENCE_PAT` hay bất kỳ secret nào vào `.ai/tasks/` hoặc `kickoff-prompt.md`; mọi nội dung xuất ra đều đi qua `secret-guard.ts`.

### Cách xác minh thành công
- Thư mục `.ai/tasks/<folderKey>/` xuất hiện `spec.md` và `kickoff-prompt.md` không chứa PAT hay secret.
- Nếu AI Agent ghi kết quả vào `.ai/tasks/<folderKey>/verification-report.md` và ảnh vào `screenshots/`, thẻ **Task Pack** tự hiển thị các badge kiểm chứng.

### Lỗi hay gặp
- **Bấm `Logwork` trên User Story / Epic:** App hiển thị cảnh báo vì quy trình chỉ cho logwork trên Sub-task/Task/Bug; bấm sang Sub-task hoặc tab `Phân rã US` (`Alt+5`) để tách việc.
- **Sai giờ `+0700` khi logwork:** Đảm bảo múi giờ máy Windows là ICT (`UTC+7`); backend chuẩn hóa qua `ensureJiraDcTimestamp`.
