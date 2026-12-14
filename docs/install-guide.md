# Hướng dẫn cài đặt nhanh Dev Orchestrator (1 trang)

Tài liệu cài đặt và thiết lập lần đầu cho đồng nghiệp — mất khoảng **3 phút** để cài xong và bắt đầu làm việc ngay trên máy cục bộ.

---

## Yêu cầu tối thiểu (Windows)

- **Hệ điều hành:** Windows 10 / Windows 11 (64-bit).
- **Git:** phiên bản `>= 2.38` (hỗ trợ kiểm tra conflict chỉ đọc bằng `git merge-tree`).
- **Node.js:** **không cần cài** khi dùng bộ cài `.exe` (ứng dụng đã đóng gói sẵn runtime cục bộ).

---

## Bước 1 — Tải bộ cài & Xác thực an toàn (1 phút)

1. Mở trang tải chính thức tại **[Dev Orchestrator Website](https://trunghieudw.github.io/dev-orchestrator/)** hoặc **[GitHub Releases — Latest](https://github.com/trunghieudw/dev-orchestrator/releases/latest)** và tải 3 tệp sau về cùng một thư mục (ví dụ `Downloads`):
   - `Dev-Orchestrator-Setup-<version>.exe` (bộ cài Windows)
   - `SHA256SUMS.txt` (mã kiểm toàn vẹn)
   - `LeTrungHieu-CodeSign.cer` *(tùy chọn — kèm `install-cert.ps1` để tin cậy chữ ký tác giả)*
2. Mở PowerShell tại thư mục vừa tải và chạy **1 dòng lệnh** đối chiếu SHA-256 trước khi cài:

```powershell
Get-FileHash .\Dev-Orchestrator-Setup-*.exe -Algorithm SHA256 | ForEach-Object { "$($_.Hash.ToLower())  $(Split-Path -Leaf $_.Path)" }; Get-Content .\SHA256SUMS.txt
```

3. *(Khuyến nghị — chỉ làm 1 lần)* Cài chứng chỉ công khai `LeTrungHieu-CodeSign.cer` vào **Current User → Trusted Root Certification Authorities** để Windows xác thực chữ ký Authenticode:
   - **Cách nhanh (PowerShell):** chạy `powershell -ExecutionPolicy Bypass -File .\install-cert.ps1` trong thư mục chứa tệp `.cer`.
   - **Cách thủ công:** click đúp `LeTrungHieu-CodeSign.cer` → **Install Certificate** → **Current User** → **Place all certificates in the following store** → chọn **Trusted Root Certification Authorities** → **Finish**.
4. Chạy tệp cài đặt `Dev-Orchestrator-Setup-<version>.exe` vừa tải và hoàn tất theo hướng dẫn trên màn hình.

---

## Bước 2 — Thiết lập lần đầu (Onboarding Wizard — 2 phút)

Ở lần mở đầu tiên, màn hình **Welcome Onboarding** tự hiện ra để kết nối môi trường làm việc:

1. **Lấy Personal Access Token (PAT):**
   - **Jira Data Center** (`https://jira.company.local`): mở **Profile** (góc trên bên phải) → **Personal Access Tokens** → **Create token** → copy PAT.
   - **Confluence Data Center** (`https://confluence.company.local`): mở **Profile** → **Personal Access Tokens** → **Create token** → copy PAT.
2. **Điền cấu hình & kiểm tra kết nối:**
   - Nhập URL Jira, Jira PAT, URL Confluence, Confluence PAT.
   - Chọn đường dẫn các thư mục **Git repo cục bộ** (BE/FE) và thư mục lưu Task Pack (mặc định `.ai/tasks`).
   - Bấm **Test kết nối** từng mục để xác nhận trạng thái xanh, sau đó bấm **Lưu** (ứng dụng tự hot-reload, không cần khởi động lại).

> **Cam kết bảo mật & dữ liệu:**
> - **100% Local-First · 0 Telemetry:** ứng dụng không gửi bất kỳ dữ liệu theo dõi nào ra ngoài; chỉ kết nối tới máy chủ Jira, Confluence và API do chính bạn cấu hình.
> - **Chỉ lắng nghe nội bộ (`127.0.0.1:3456`):** không mở cổng ra mạng LAN/WAN và khóa chặt CORS theo loopback.
> - **Lưu trữ tách biệt:** toàn bộ `.env` (PAT), `workspace.config.json` và `data/*.json` được lưu tại `%USERPROFILE%\.dev-orchestrator\` — **không bị mất khi cập nhật hoặc cài đè phiên bản mới**.

---

## Bước 3 — Cấu hình nhanh API Test cho hệ thống SSO (JWT ngắn hạn)

Trong **Task Workspace → tab API Test → Cấu hình môi trường**, thiết lập nhanh cho các hệ thống dùng SSO/JWT hết hạn nhanh:

1. Chọn chế độ xác thực **`Refresh Token (SSO)`** và nhập URL làm mới token (ví dụ `https://sso.company.local/auth/refresh-token`).
2. Bấm nút **`Dán Token / JSON`** (*Smart Paste*) rồi dán nguyên response JSON đăng nhập hoặc chuỗi `Bearer ...` — ứng dụng tự tách `accessToken`, `refreshToken` và hiển thị đồng hồ đếm ngược hạn JWT.
3. Bật **`Tự gia hạn khi sắp hết hạn / gặp 401`** để ứng dụng tự xoay vòng token an toàn (có khóa chống gọi trùng) và tự cảnh báo nếu request còn biến `{{...}}` chưa điền giá trị.

---

## Bước 4 — Chạy ngầm, Tự cập nhật & Báo lỗi an toàn

- **System Tray & Close-to-Tray:** Khi bấm dấu **`X`** đóng cửa sổ, Dev Orchestrator thu gọn xuống **khay hệ thống (System Tray)** để giữ nguyên đồng hồ bấm giờ, phím tắt ghi chú nhanh toàn cục (`Ctrl+Alt+N` / `Alt+N` mở **Quick Note**) và lịch nhắc **Logwork 9h**. Muốn thoát hẳn, chuột phải vào icon ở khay hệ thống → **Thoát**.
- **Khởi động cùng Windows & Tự cập nhật:** Mở **Thông tin ứng dụng (`AboutModal`)** ở góc dưới Sidebar (hoặc tab *Đồng bộ & Thông báo* trong Cài đặt) để bật/tắt **Khởi động cùng Windows**, kiểm tra, tải và cài đặt bản cập nhật trực tiếp ngay tại chỗ, và chọn kênh:
  - **`Stable`** *(mặc định)*: chỉ nhận các bản phát hành chính thức (`latest.yml`).
  - **`Beta`**: nhận sớm bản thử nghiệm (`beta.yml`); trước khi nâng cấp, ứng dụng tự sao lưu thư mục `data/` (giữ tối đa 5 bản gần nhất).
- **Báo lỗi an toàn không lộ bí mật:** Khi cần báo sự cố, bấm **`Gói chẩn đoán lỗi (Sạch PAT)`** trong **Thông tin ứng dụng (`AboutModal`)** để sao chép thông tin môi trường + log gần nhất — mọi PAT, token, email và domain nội bộ đều được tự động che ẩn trước khi bạn dán vào GitHub Issue.

---

## Phụ lục — Chạy nhanh trên macOS (Single-Server Mode)

Trên macOS (chưa có gói `.dmg` ở phiên bản hiện tại), bạn chạy trực tiếp ở chế độ **Single-Server Mode** với **Node.js `>= 20`** và **Git `>= 2.38`**:

```bash
git clone https://github.com/trunghieudw/dev-orchestrator.git
cd dev-orchestrator
npm ci
npm run build
npm start
```

Sau khi chạy xong, mở trình duyệt tại `http://127.0.0.1:3456`. Toàn bộ cấu hình và dữ liệu cá nhân được lưu cô lập tại `~/.dev-orchestrator/`.
