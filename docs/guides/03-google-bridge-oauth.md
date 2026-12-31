# 03 — Kết nối Google Workspace Bridge & OAuth PKCE (Đường 4A)

Hướng dẫn cấu hình **Google Ecosystem Bridge** (Opt-in 100%, mặc định tắt) để đọc Backlog từ Google Sheets, chấm Cổng DoR 4 trường, kéo Spec từ Google Docs sang `.ai/tasks/` và đồng bộ kết quả qua **Zero-Leak Cloud Sanitizer**.

---

## 1. Tạo OAuth 2.0 Client (`Desktop app`) trên Google Cloud

### Chuẩn bị
- Tài khoản Google cá nhân hoặc Google Workspace để tạo Project trên **[Google Cloud Console](https://console.cloud.google.com/)**.
- **Tuyệt đối không dùng** Client type `Web application` — phải chọn **`Desktop app`** để Google cho phép loopback redirect `http://127.0.0.1:<ephemeral-port>/oauth2/callback`.

### Các bước trên Google Cloud Console
1. Tạo mới (hoặc chọn) một Project trên Google Cloud Console.
2. Vào **APIs & Services → Library**, tìm và **Enable** đúng 2 API:
   - **Google Sheets API**
   - **Google Docs API**
3. Vào **APIs & Services → OAuth consent screen**:
   - Chọn **External** (nếu dùng Gmail cá nhân) hoặc **Internal** (nếu dùng Google Workspace công ty).
   - Ở mục **Scopes**, thêm 4 scope tối thiểu:
     - `openid`
     - `email`
     - `https://www.googleapis.com/auth/spreadsheets`
     - `https://www.googleapis.com/auth/documents` *(hoặc `documents.readonly` nếu chỉ đọc Spec)*
   - Nếu app ở trạng thái **Testing**, vào **Test users** và thêm địa chỉ email Google của bạn (ví dụ `user@example.com`).
4. Vào **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **`Desktop app`**.
   - Copy **`Client ID`** (`<GOOGLE_OAUTH_CLIENT_ID>`) và **`Client Secret`** (nếu Google cấp).

---

## 2. Kết nối OAuth PKCE & Rào chắn Provider (`ADR-007`)

### Bấm ở đâu trong app
1. Mở **Cài đặt** (`Cấu hình Auto 9h` trên Sidebar) → tab **`Google Bridge`**.
2. Bật checkbox **`Kích hoạt Google Bridge`**.
3. Chọn **Workspace Provider cho Repo hiện tại**:
   - **`Atlassian (Jira / Confluence — Mặc định doanh nghiệp)`:** Mọi thao tác đọc/ghi Google Cloud đều bị chặn cứng (`403 CROSS_PROVIDER_SYNC_BLOCKED`) để không rò rỉ dữ liệu công ty sang Google cá nhân.
   - **`Google Workspace (Sheets / Docs — Dự án độc lập)`:** Mở khóa **PO/PM Hub** trên Sidebar và `Ctrl+K`.
4. Dán **`OAuth Client ID (Loại Desktop App)`** (và `Client Secret` nếu có — lưu tại `%USERPROFILE%\.dev-orchestrator\.env` dưới dạng `GOOGLE_OAUTH_CLIENT_SECRET`, không bao giờ commit vào Git).
5. Chọn **Chế độ Consent Screen**:
   - **`Testing (~7 ngày nhắc làm mới)`:** UI tự hiện bộ đếm nhắc trước khi Google thu hồi `refresh_token` sau 7 ngày.
   - **`In Production / Internal Workspace`:** Không giới hạn 7 ngày.
6. Bấm **`Kết nối Google (PKCE)`** → trình duyệt mở trang đăng nhập Google → cấp quyền → quay lại app.

### Cách xác minh thành công
- Badge trạng thái hiển thị **`Đã kết nối · user@example.com`**.
- Kiểm tra badge Vault bảo mật:
  - Trên **Electron Desktop (Windows)**: hiển thị **`DPAPI Encrypted`** — token được mã hóa bằng Windows DPAPI tại `%USERPROFILE%\.dev-orchestrator\secure_storage\google-oauth-vault.enc` và không bao giờ lộ token thô sang Renderer (`ADR-011`).
  - Khi chạy thuần Node.js ngoài Electron: hiển thị **`Session-Only Warning`** (token chỉ giữ trong RAM phiên hiện tại, tự mất khi tắt server).

---

## 3. Ánh xạ Google Sheets Backlog, Docs Spec & Cloud Sanitizer

### Bấm ở đâu trong app
1. Vẫn trong **Cài đặt → tab `Google Bridge`**, điền khối **Ánh xạ Google Sheets Backlog & Google Docs Spec**:
   - **`Spreadsheet ID`:** Chuỗi `<SPREADSHEET_ID>` nằm giữa `/d/` và `/edit` trên URL Google Sheets.
   - **`Tên Tab (Sheet Name)`** (mặc định `Backlog`) & **`Dòng tiêu đề (Header Row)`** (mặc định `1`).
   - Ánh xạ cột (`A..ZZ`): `Task ID` (`A`), `Tiêu đề` (`B`), `Trạng thái` (`C`), `Priority (CT)` (`D` — **chỉ đọc, không ghi đè công thức**), `Branch / PR` (`E`), `AC / Notes` (`F`), `Doc Section` (`G`).
   - Các cột DoR tùy chọn (hoặc để trống để hệ thống tự trích từ thẻ `[Goal]`, `[Non-Scope]`, `[Files]`, `[AC]`, `AgentMode` trong `AC / Notes` và Google Docs).
   - **`Google Doc ID (Đặc tả tổng)`:** Chuỗi `<DOC_ID>` từ URL Google Docs.
   - Checkbox **`Nối dòng nhật ký tiến độ vào cuối Google Docs khi Sync Kết quả`**:
     - Khi **BẬT** *(mặc định)*: yêu cầu OAuth scope `https://www.googleapis.com/auth/documents`.
     - Khi **TẮT**: hạ quyền tối thiểu xuống `https://www.googleapis.com/auth/documents.readonly` ở lần kết nối OAuth tiếp theo.
2. Kiểm tra khối **`Zero-Leak Cloud Sanitizer`**:
   - Bật **`Chặn cứng nếu còn sót Secret sau khi lọc (Strict Block)`**.
   - Thêm các từ khóa/regex nội bộ vào **`Từ khóa / Mẫu cấm đẩy lên Cloud`** (nếu muốn) → bấm **Lưu cấu hình Google Bridge**.
3. Mở **PO/PM Hub** trên Sidebar:
   - Kiểm tra danh sách task, badge **Cổng DoR (4/4)**.
   - Bấm **Kéo Spec** để kéo đặc tả Google Docs sang `.ai/tasks/<taskId>/spec.md` (tự động bảo toàn khối `## Execution Notes` cục bộ).
   - Bấm **Sync Kết quả** để xem **Dry-Run Preview** (tự che token/PAT/email/đường dẫn cá nhân và gắn dấu `'` chống Formula Injection `=,+,-,@` bằng `valueInputOption: 'RAW'`) trước khi xác nhận ghi.

### Cách xác minh thành công
- Bảng **PO/PM Hub** hiển thị đúng các dòng từ Sheet `Backlog`, chấm đúng badge DoR `4/4`.
- Khi thử chuyển Provider về **`Atlassian`**, mọi request tới `/api/google-bridge/backlog` hoặc `pull-spec`/`sync-result` đều bị chặn với HTTP `403 CROSS_PROVIDER_SYNC_BLOCKED`.
- Khi bấm **Sync Kết quả** có chuỗi `=SUM(1,2)` hoặc `Bearer ...`, hộp thoại **Dry-Run Preview** hiển thị đã che `[REDACTED]` và trung hòa tiền tố `'=SUM(1,2)` trước khi cho phép ghi.

### Lỗi hay gặp
- **`redirect_uri_mismatch` khi đăng nhập Google:** Do tạo nhầm OAuth Client loại `Web application`; hãy tạo lại Client loại **`Desktop app`**.
- **`Error 403: access_denied` trên Google:** Tài khoản đăng nhập chưa được thêm vào **Test users** khi Consent Screen đang ở trạng thái *Testing*.
- **`invalid_grant` sau 7 ngày:** Refresh token của app *Testing* đã hết hạn 7 ngày; bấm **`Kết nối lại Google (PKCE)`** để cấp lại phiên mới.
- **`VAULT_ENCRYPTION_UNAVAILABLE` (HTTP 503):** DPAPI `safeStorage` không khả dụng trên hệ thống đang chạy Electron; hệ thống fail-closed không lưu token dạng rõ.
- **Trạng thái kiểm chứng:** Đã PASS unit test + Demo Mode; **chờ smoke-test thực tế (`ST-26`)** với Google Sheets/Docs thật.
