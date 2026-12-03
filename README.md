# Dev Orchestrator `v1.0.0`

**Dev Orchestrator** là công cụ làm việc **Local-First** cho developer, gom trọn quy trình hằng ngày với **Jira Data Center**, **Confluence**, **Git**, **Swagger / Postman**, **Daily Logwork**, và **Quick Task Audit** vào một giao diện thống nhất (Grok Dashboard Monochrome theme).

> **Zero-Leak Architecture:** Toàn bộ token (`JIRA_PAT`, `CONFLUENCE_PAT`, `POSTMAN_API_KEY`), cấu hình workspace (`workspace.config.json`) và dữ liệu runtime (`data/`) được lưu tách biệt hoàn toàn ngoài mã nguồn tại `%USERPROFILE%\.dev-orchestrator\` (`~/.dev-orchestrator/`).

---

## Tính năng nổi bật (v1.0.0)

1. **Welcome Onboarding & Hot-Reload PAT:**
   - Khởi chạy lần đầu tự tạo cấu trúc `%USERPROFILE%\.dev-orchestrator\`, mở wizard kết nối Jira / Confluence và nạp lại token ngay mà không cần restart server.
2. **Task Workspace (4 chế độ trên cùng 1 task):**
   - **Task Pack & Git:** Đọc Jira Description + ảnh đính kèm + dán ảnh `Ctrl+V` + Confluence + Figma, xuất `spec.md` & `kickoff-prompt.md` và tạo nhánh Git an toàn.
   - **API Test & Postman (Local-First):** Quét `swagger.json` khớp theo `git diff` BE, quản lý môi trường `Local / Staging`, nút **Lấy Token nhanh**, proxy test không dính CORS (hỗ trợ `ALLOW_SELF_SIGNED_SSL=true`), cảnh báo ghi/xóa trên Staging, Copy cURL, Import/Export **Postman Collection v2.1** (kèm Saved Examples, không bao giờ lọt token thật).
   - **Logwork & Handoff:** Tự sinh phiếu bàn giao QA từ `git diff` + kết quả API Test, Pre-Push Conflict Check chỉ đọc (`git merge-tree`), tự động đặt Original Estimate khi còn trống, và tự chuyển trạng thái (`Sub-task → Done`, `Bug/US/Task → Chờ kiểm + assign người tạo`).
   - **Soát nhanh Task đã làm (Quick Task Audit):** Toggle `Đang làm / Đã làm` ngay trong `Task Inbox` với 4 chấm điểm chốt (`Staging · Logwork · QA · API`), kiểm tra vào `origin/staging` (có `git fetch`), chạy lại API Test trên Staging, mở lại làm tiếp gợi ý `bugfix`, và dọn nhánh local an toàn (`git branch -d`).
3. **Morning Daily Report & Triage:** Tổng hợp việc hôm qua từ Jira + Git + Notes và chọn task hôm nay, hỗ trợ copy dán mượt sang Confluence.
4. **Daily Logwork (9h), Sprint Report & Activity Heatmap:** Cân giờ theo block làm việc, lịch tuần/sprint, heatmap 52 tuần, batch submit + undo an toàn.
5. **Trợ lý Ghi chú ngữ cảnh (`Floating Note Assistant` & `Dev Notes`):** Tự nhận diện task đang mở, Smart Paste tách tiêu đề/code, slash commands, nhắc việc & chuyển nhanh sang worklog.
6. **Emergency Context Switch & End-of-Day Shutdown Check:** Cất/khôi phục WIP snapshot (branch + stash + timer) và rà soát 1 chạm trước khi tắt máy.

---

## Kiến trúc lưu trữ & Single-Server Mode

### 1. Tách dữ liệu người dùng ra khỏi mã nguồn (`schemaVersion: 1`)
Mọi dữ liệu riêng tư được lưu mặc định tại `%USERPROFILE%\.dev-orchestrator\` (có thể đổi qua biến môi trường `DEV_ORCHESTRATOR_HOME`):

```text
%USERPROFILE%\.dev-orchestrator\
├── .env                     # PATs, PORT, ALLOW_SELF_SIGNED_SSL
├── workspace.config.json    # Jira/Confluence URLs, repo paths, schemaVersion: 1
└── data/                    # Notes, timers, worklog history, WIP snapshots, API tests (schemaVersion: 1)
```

- Khi nâng cấp từ bản cũ (còn `.env`, `workspace.config.json`, `data/` trong thư mục repo), ứng dụng tự động di dời sang `%USERPROFILE%\.dev-orchestrator\` mà không ghi đè dữ liệu đã có.
- Các file nhạy cảm (`.env`, `workspace.config.json`, `data/`, `.ai/`, `*.postman_collection.json`) được khóa chặt trong `.gitignore`.

### 2. Chạy Single-Server Mode (1 cổng duy nhất)

```bash
# Cài đặt dependencies
npm install

# Build cả server (server/dist) và client (client/dist)
npm run build

# Chạy Single-Server Mode (phục vụ cả API + Web UI tại http://127.0.0.1:3456)
npm start
```

Hoặc chạy gộp build + start:

```bash
npm run start:prod
```

### 3. Chế độ Development (Hot Reload)

```bash
npm run dev
```

- API Server: `http://127.0.0.1:3456`
- Vite Client Dev Server: `http://127.0.0.1:5173`

### 4. Chạy Unit Tests

```bash
npm test
```

---

## Cấu hình mẫu

Xem file tham khảo trong repo:
- [.env.example](./.env.example)
- [workspace.config.example.json](./workspace.config.example.json)
