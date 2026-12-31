# Hướng dẫn cài đặt nhanh Dev Orchestrator (1 trang)

Trang chủ onboarding giúp bạn cài đặt, chọn đúng **Đường kết nối** theo vai trò, và bắt đầu chạy trên máy cục bộ trong **3–5 phút**.

---

## Chọn nhanh Đường kết nối của bạn

| Đường kết nối | Dành cho ai | Thời gian | Trạng thái kiểm chứng | Tài liệu chi tiết |
|---|---|---|---|---|
| **Đường 0 — Demo Mode** | Dùng thử nhanh không cần PAT/Jira thật | ~1 phút | **Stable** (dữ liệu mẫu `ACME-*`) | Chạy `npm run demo:start` hoặc xem [README.md](../README.md) |
| **Đường 1 — Developer cơ bản** | Jira DC + Confluence + Git Repos + AI Runtime + Task Pack | ~3 phút | **Stable** (`v1.2.16` verified) | [01 — Core Atlassian, Git & AI Runtime](./guides/01-core-atlassian-git.md) |
| **Đường 2 — Tech Lead** | Team Hub (`Leader Mode`), Capacity, Compliance 9h, Triage | ~5 phút | **Stable** (**ST-07** PASS trên Jira DC `9.17.5`) | [02 — Leader Mode & Enterprise GitLab](./guides/02-leader-and-enterprise-gitlab.md#1-leader-mode-team-hub) |
| **Đường 3 — Enterprise & GitLab** | Git Guardrails (`-dev`/`-staging`), GitLab MR 5.6, `Release & Hotfix`, `Theo dõi Task` | ~10 phút | **Beta / Chờ smoke-test** (`ST-18..24`) | [02 — Leader Mode & Enterprise GitLab](./guides/02-leader-and-enterprise-gitlab.md#2-quy-trình-enterprise--gitlab) |
| **Đường 4 — Google Bridge & MCP** | PO/PM Hub (Sheets/Docs OAuth PKCE) + Antigravity MCP (`6 tools`, Worktree) | ~10 phút | **Chờ smoke-test thực tế** (`ST-26`, `ST-09`) | [03 — Google Bridge](./guides/03-google-bridge-oauth.md) & [04 — Antigravity MCP Loop](./guides/04-antigravity-mcp-loop.md) |

> Gặp lỗi khi kết nối? Tra nhanh tại [05 — Troubleshooting & Diagnostics](./guides/05-troubleshooting.md).

---

## Yêu cầu tối thiểu (Windows)

- **Hệ điều hành:** Windows 10 / Windows 11 (64-bit).
- **Git:** phiên bản `>= 2.38` (hỗ trợ kiểm tra conflict chỉ đọc bằng `git merge-tree`).
- **Node.js:** **không cần cài** khi dùng bộ cài `.exe` (ứng dụng đã đóng gói sẵn runtime cục bộ); cần **Node.js `>= 20`** nếu chạy từ source hoặc dùng MCP server từ repo dev.

---

## Bước 1 — Tải bộ cài & Xác thực an toàn (1 phút)

1. Mở trang tải chính thức tại **[Dev Orchestrator Website](https://trunghieudw.github.io/dev-orchestrator/)** hoặc **[GitHub Releases — Latest](https://github.com/trunghieudw/dev-orchestrator/releases/latest)** và tải 3 tệp sau về cùng một thư mục (ví dụ `Downloads`):
   - `Dev-Orchestrator-Setup-<version>.exe` (bộ cài Windows NSIS)
   - `SHA256SUMS.txt` (mã kiểm toàn vẹn)
   - `LeTrungHieu-CodeSign.cer` *(tùy chọn — kèm `install-cert.ps1` để tin cậy chữ ký tác giả)*
2. Mở PowerShell tại thư mục vừa tải và chạy lệnh đối chiếu SHA-256 trước khi cài:

```powershell
Get-FileHash .\Dev-Orchestrator-Setup-*.exe -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path -Leaf $_.Path)" }; Get-Content .\SHA256SUMS.txt
```

3. *(Khuyến nghị — chỉ làm 1 lần)* Cài chứng chỉ `LeTrungHieu-CodeSign.cer` vào **Current User → Trusted Root Certification Authorities**:
   - **Cách nhanh (PowerShell):** chạy `powershell -ExecutionPolicy Bypass -File .\install-cert.ps1` trong thư mục chứa tệp `.cer`.
   - **Cách thủ công:** click đúp `LeTrungHieu-CodeSign.cer` → **Install Certificate** → **Current User** → **Place all certificates in the following store** → chọn **Trusted Root Certification Authorities** → **Finish**.
4. Chạy tệp `Dev-Orchestrator-Setup-<version>.exe` vừa tải và hoàn tất cài đặt.

---

## Bước 2 — Mở Wizard & Lưu trữ dữ liệu cô lập

Ở lần mở đầu tiên, màn hình **Welcome Onboarding** tự hiện ra (hoặc mở lại bất kỳ lúc nào qua Sidebar → **Kết nối & Repos**).

> **Cam kết bảo mật & sơ đồ lưu trữ (`%USERPROFILE%\.dev-orchestrator\`):**
> - **100% Local-First · 0 Telemetry:** ứng dụng chỉ lắng nghe `127.0.0.1:3456`, không gửi dữ liệu ra ngoài.
> - **Tách biệt hoàn toàn khỏi Git repo:** cài đè hoặc nâng cấp `.exe` không làm mất cấu hình hay ghi chú của bạn.

```text
%USERPROFILE%\.dev-orchestrator\
├── .env                         # JIRA_PAT, CONFLUENCE_PAT, GITLAB_PAT, GOOGLE_OAUTH_CLIENT_SECRET
├── workspace.config.json        # Danh sách Git repos, aiTasksRoot, leaderMode (schemaVersion: 2)
├── secure_storage\
│   └── google-oauth-vault.enc   # Token Google OAuth mã hóa DPAPI (chỉ khi bật Đường 4)
├── worktrees\                   # Git worktree cô lập theo task (chỉ khi bật Đường 4 MCP)
└── data\                        # Toàn bộ JSON cục bộ (schemaVersion: 1/2), Dev Notes, attachments, backups
```

---

## Bước 3 — Chạy ngầm, Tự cập nhật & Xuất gói lỗi sạch

- **System Tray & Phím tắt:** Đóng cửa sổ (`X`) sẽ thu gọn xuống System Tray để giữ đồng hồ bấm giờ, **Quick Note** (`Ctrl+Alt+N` / `Alt+N`), và nhắc **Logwork 9h**. Chuột phải icon khay hệ thống → **Thoát** để tắt hẳn.
- **Tự cập nhật (`Stable` | `Beta`):** Mở **Thông tin ứng dụng (`AboutModal`)** ở góc dưới Sidebar để kiểm tra, tải và cài bản mới (tự sao lưu `data/` trước khi nâng cấp).
- **Chẩn đoán sự cố an toàn:** Bấm **`Gói chẩn đoán lỗi (Sạch PAT)`** trong **Thông tin ứng dụng** — mọi PAT, token, email và đường dẫn cá nhân đều được tự động che ẩn trước khi bạn gửi báo lỗi.

---

## Phụ lục — Chạy từ Source (Windows / macOS)

Yêu cầu **Node.js `>= 20`** và **Git `>= 2.38`**:

```bash
git clone https://github.com/trunghieudw/dev-orchestrator.git
cd dev-orchestrator
npm ci
npm run build
npm start
```

Mở trình duyệt tại `http://127.0.0.1:3456` (hoặc chạy `npm run demo:start` để xem ngay Demo Mode `ACME-*`).
