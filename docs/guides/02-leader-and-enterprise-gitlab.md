# 02 — Leader Mode & Quy trình Enterprise GitLab (Đường 2 & Đường 3)

Hướng dẫn thiết lập **Team Hub (`Leader Mode`)** cho Tech Lead và bật bộ rào chắn **Quy trình Enterprise + GitLab** (Progressive Disclosure, tắt mặc định để giữ giao diện tối giản cho người chỉ dùng Đường 1).

---

## 1. Leader Mode (`Team Hub`)

### Chuẩn bị
- Đã kết nối **Jira Data Center PAT** ở [Đường 1](./01-core-atlassian-git.md).
- Xác định **Mã Project Jira** chính của team (ví dụ `ACME`).

### Bấm ở đâu trong app
1. Vào **Cài đặt** (`Cấu hình Auto 9h` trên Sidebar) → tab **`Leader Mode`**.
2. Chọn công tắc 3 trạng thái:
   - **`Tự động`:** Tự bật **Team Hub** nếu Jira PAT có 1 trong 3 quyền quản trị (`Manage Sprints`, `Start/Stop Sprints`, `Administer Projects`).
   - **`Luôn bật`:** Bật **Team Hub** bằng PAT hiện tại để theo dõi tiến độ & Logwork 9h của team.
   - **`Tắt`:** Ẩn hoàn toàn **Team Hub** trên Sidebar và `Ctrl+K`.
3. Nhập **Project Key**, thêm danh sách thành viên (`members`) và danh sách BA (`baUsers`) qua ô tìm kiếm user Jira DC, rồi bấm lưu.

### Cách xác minh thành công
- Mục **Team Hub** xuất hiện trên Sidebar (nhóm *Thời gian & Sprint*) kèm badge số việc cần Leader xử lý.
- Mở **Team Hub** thấy ma trận tải thành viên, hàng đợi **BA Triage**, bảng **Logwork 9h Compliance** và nút xuất **Standup / EOD Digest** 1-click.

### Lỗi hay gặp
- **Bấm `Tự động` nhưng không hiện `Team Hub`:** Tài khoản Jira PAT chưa có quyền Sprint/Admin (chỉ có `ASSIGN_ISSUES` là chưa đủ cho chế độ `Tự động`); chuyển sang **`Luôn bật`** nếu bạn chỉ cần xem tiến độ/compliance.

---

## 2. Quy trình Enterprise & GitLab

### Chuẩn bị
- *(Tùy chọn cho GitLab MR/Tagging)* Tạo **GitLab Personal Access Token (`PAT`)** với scope **`api`** trên máy chủ GitLab (ví dụ `https://gitlab.example.com`).
- Chuẩn bị sẵn các tên nhánh chuẩn trong repo (`develop`, `staging`, nhánh/tag Prod).

### Bấm ở đâu trong app
1. Vào **Cài đặt** → tab **`Quy trình Enterprise`**:
   - **Khối `GitLab Connector (Tùy chọn)`:** Nhập **GitLab Base URL** (`https://gitlab.example.com`) và **GitLab Personal Access Token (PAT)** → bấm **Test kết nối** → bấm **Lưu**. *(PAT chỉ lưu trong `%USERPROFILE%\.dev-orchestrator\.env` dạng `GITLAB_PAT`, luôn masked khi hiển thị).*
   - **Khối `Enterprise Dev Workflow & Git Guardrails`:** Bật công tắc kích hoạt (lưu tại `data/workflow-policy.json`, `schemaVersion: 1`).
   - Chọn **Chế độ luồng (`workflowMode`)**:
     - **`Standard`:** Luồng chuẩn `staging` + `qc-v*` + MR 5.6.
     - **`Diverged Develop (Cherry-Pick -dev + Draft MR)`:** Hỗ trợ tách nhánh phụ thuộc, cherry-pick sang nhánh `-dev`, tạo **Draft Staging MR**, tạo nhánh `-staging` gỡ conflict và chạy **Pre-Undraft Audit** (Mục 4).
   - Ở phần **`Live Task Radar`**, chọn mức tự động: **`Copilot`** hoặc **`Smart Auto (Tự kiểm ngầm, không tự ghi)`**.
2. Khi đã bật **`Quy trình Enterprise`**:
   - Sidebar & `Ctrl+K` mở khóa thêm 2 trang: **Theo dõi Task** (`Live Task Radar`) và **Release & Hotfix**.
   - Trong **Task Workspace**, xuất hiện thanh quy trình **`TaskWorkflowBar`** cùng ngăn kéo xem trước **`ActionReviewDrawer`** (*Preflight Checks → Dry-Run Preview → 1-Click Execute*).

### Cách xác minh thành công
- Nút **Test kết nối** GitLab báo xanh `@username (Tên)`.
- Mở **Theo dõi Task** hiển thị bảng radar các task đang mở, cờ cảnh báo (`dev_drift`, `staging_conflict`, `ai_proof_missing`, `draft_stale`, `reopen_pending`) và hành động gợi ý tiếp theo.
- Mở **Release & Hotfix** thấy 2 nhóm `Ready for Prod` / `On Staging`, chấm điểm DoR Production, tạo hàng loạt Subtask `[Build]` và tab **Hotfix & Rollback** (đồng bộ `STG Freeze` qua Jira Live Sync).

### Lỗi hay gặp
- **Chặn đổi URL GitLab (`Host-Origin Guard`):** Không thể gửi `GITLAB_PAT` đang lưu sang domain khác; nếu đổi domain GitLab mới, nhập lại PAT mới đi kèm URL mới.
- **Tạo nhánh bị chặn vì `STG Freeze`:** Có ticket Hotfix đang mở kích hoạt đóng băng Staging; kiểm tra banner đỏ `STG Freeze` hoặc liên hệ Tech Lead để override có lý do.
- **Trạng thái kiểm chứng:** Các ca **ST-18 → ST-24** hiện đã PASS unit test & Demo Mode, đang chờ smoke-test thực tế trên Jira DC & GitLab nội bộ.
