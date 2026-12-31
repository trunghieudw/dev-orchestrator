# 05 — Troubleshooting & Xuất Diagnostics Bundle sạch

Bảng tra nhanh các lỗi phổ biến theo từng lớp kết nối và cách xuất gói chẩn đoán lỗi **100% Zero-Leak**.

---

## Bảng tra nhanh lỗi theo từng lớp kết nối

| Lớp kết nối | Triệu chứng / Mã lỗi | Nguyên nhân gốc | Cách xử lý |
|---|---|---|---|
| **Jira / Confluence** | `HTTP 401` / `403` | PAT hết hạn, thu hồi hoặc thiếu quyền project | Tạo lại PAT trong Jira/Confluence Profile → cập nhật lại ở **Kết nối & Repos** |
| **Jira / TLS** | `unable to verify the first certificate` | Máy chủ nội bộ dùng chứng chỉ tự ký | Bật `ALLOW_SELF_SIGNED_SSL=true` trong `%USERPROFILE%\.dev-orchestrator\.env` |
| **Git / Worktree** | `git merge-tree` lỗi hoặc `WORKTREE_INSIDE_REPO_FORBIDDEN` | Git `< 2.38` hoặc đặt `worktreeBaseDir` bên trong repo chính | Nâng cấp Git `>= 2.38`; để trống `worktreeBaseDir` hoặc chọn thư mục ngoài repo chính |
| **Git Worktree** | `WORKTREE_DIRTY` khi dọn worktree | Worktree còn file sửa dở/untracked (cấm `--force`) | Commit, stash hoặc xóa thủ công file tạm trong worktree rồi bấm **Dọn Worktree sạch** |
| **GitLab** | `Host-Origin Guard` chặn lưu URL mới | Đổi domain GitLab nhưng giữ nguyên `GITLAB_PAT` cũ | Nhập lại `GITLAB_PAT` tương ứng với domain GitLab mới khi lưu |
| **GitLab / Staging** | `STG Freeze` chặn thao tác Staging | Có ticket Hotfix đang mở kích hoạt đóng băng Staging | Hoàn tất Hotfix hoặc nhờ Tech Lead override có lý do trong **Release & Hotfix** |
| **Google OAuth** | `redirect_uri_mismatch` | Tạo nhầm OAuth Client loại `Web application` | Tạo lại Client ID loại **`Desktop app`** trên Google Cloud Console |
| **Google OAuth** | `Error 403: access_denied` hoặc `invalid_grant` | Email chưa nằm trong *Test users* hoặc token *Testing* quá 7 ngày | Thêm email vào *Test users*; bấm **`Kết nối lại Google (PKCE)`** |
| **Google Vault** | `VAULT_ENCRYPTION_UNAVAILABLE` (`503`) | Electron DPAPI `safeStorage` không khả dụng (app fail-closed) | Kiểm tra dịch vụ mã hóa người dùng Windows hoặc chạy lại từ bản Desktop chuẩn |
| **Provider Guard** | `403 CROSS_PROVIDER_SYNC_BLOCKED` | Workspace đang gắn `Atlassian` nhưng gọi thao tác Google Cloud | Chuyển **Workspace Provider** sang `Google Workspace` trong **Cài đặt → Google Bridge** (chỉ cho dự án độc lập) |
| **Cloud Sanitizer** | `CLOUD_SANITIZER_BLOCKED` (`422`) | Nội dung đẩy lên Cloud còn sót secret / PEM Private Key | Xóa đoạn chứa key/token khỏi ghi chú hoặc nội dung sync trước khi thử lại |
| **MCP Bridge** | `ECONNREFUSED` hoặc lỗi loopback URL | Server `127.0.0.1:3456` chưa chạy hoặc URL không phải loopback | Mở Dev Orchestrator trước; giữ `DEV_ORCHESTRATOR_URL=http://127.0.0.1:3456` |
| **Storage Guard** | `HTTP 409 SCHEMA_VERSION_TOO_NEW` | Dữ liệu trong `%USERPROFILE%\.dev-orchestrator\data\` được tạo bởi bản app mới hơn | Nâng cấp Dev Orchestrator lên phiên bản mới nhất qua nút **Cập nhật ngay** trên màn hình khóa |

---

## Cách xuất Diagnostics Bundle sạch (Zero-Leak)

Khi cần báo lỗi cho team bảo trì hoặc mở GitHub Issue:

1. Ở góc dưới Sidebar, bấm vào thẻ phiên bản / biểu tượng ứng dụng để mở **Thông tin ứng dụng (`AboutModal`)**.
2. Bấm nút **`Gói chẩn đoán lỗi (Sạch PAT)`** (tương ứng `GET /api/diagnostics`).
3. Hệ thống tự động gom thông tin phiên bản, trạng thái kết nối, số liệu workspace và log gần nhất, đồng thời chạy qua **bộ lọc che secret nhiều lớp** (che mọi `JIRA_PAT`, `CONFLUENCE_PAT`, `GITLAB_PAT`, `GOOGLE_OAUTH_CLIENT_SECRET`, `POSTMAN_API_KEY`, Bearer token, email và đường dẫn `%USERPROFILE%`).
4. Dán nội dung vừa copy vào báo cáo sự cố (vẫn nên đọc lướt một lần để xác nhận sạch hoàn toàn trước khi gửi).
