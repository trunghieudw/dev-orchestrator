# Screenshots Guide (`ACME-1042` Clean Demo Dataset)

Thư mục này lưu các ảnh chụp màn hình sạch để nhúng vào `README.md` và trang GitHub Releases.

## Quy tắc Zero-Leak bắt buộc

Trước khi chụp bất kỳ ảnh màn hình nào, **phải** chạy ứng dụng bằng thư mục cấu hình tạm với dữ liệu giả lập (`DEV_ORCHESTRATOR_HOME`), tuyệt đối không dùng Jira/Confluence/Git thật của công ty:

- Mã task mẫu: `ACME-1042` (parent `ACME-1040`), `ACME-1043`.
- Domain mẫu: `https://jira.example.com`, `https://confluence.example.com`.
- Repo mẫu: `backend-repo`, `frontend-repo` (nhánh `feature/ACME-1042-invoice-export`).
- Không hiển thị PAT, email thật, tên dự án nội bộ hoặc đường dẫn ổ đĩa cá nhân.

## Danh sách 4 ảnh cần bổ sung

| File | Kích thước khuyến nghị | Nội dung hiển thị |
|---|---|---|
| `01-overview-dashboard.png` | `1440x900` | Màn hình **Overview** (`Tổng quan`): thẻ tiến độ 9h hôm nay, Git commit card, Activity Heatmap 52 tuần, WIP Snapshots và Sidebar monochrome. |
| `02-task-workspace-api.png` | `1440x900` | **Task Workspace** đang mở `ACME-1042`, chuyển tab **API Test & Postman** sau khi quét Swagger theo `git diff`, hiển thị response 200 OK và nút Export Postman v2.1. |
| `03-daily-report-triage.png` | `1440x900` | **Daily Report** buổi sáng: cột trái là các việc hoàn thành hôm qua (Jira + Git + Notes), cột phải là Triage In Progress / Bugs / Sprint và preview format Confluence. |
| `04-task-audit-4checks.png` | `1440x900` | **Task Inbox** bật chế độ **Đã làm** + **Task Audit Panel** với đủ 4 điểm chốt (`Staging · Logwork · QA · API`) và nút dọn nhánh local an toàn. |
