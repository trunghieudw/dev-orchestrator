# Screenshots Guide (`ACME-1042` Clean Demo Dataset)

Thư mục này lưu các ảnh chụp màn hình sạch để nhúng vào `README.md` và trang GitHub Releases.

## Chụp tự động bằng Demo Showcase Mode (Khuyến nghị)

```bash
npm run build
npm run capture:showcase
```

Lệnh này tự khởi chạy server ở chế độ cô lập (`DEV_ORCHESTRATOR_DEMO_MODE=true` + thư mục `DEV_ORCHESTRATOR_HOME` tạm), mở Microsoft Edge/Chrome qua `playwright-core` và xuất đủ 5 file ảnh (4 ảnh `1440×900` @2x và `assets/brand/social-preview.png` `1280×640`).

Để xem trực tiếp bản Demo trong trình duyệt:

```bash
npm run demo:start
```

## Quy tắc Zero-Leak bắt buộc

- Mã task mẫu: `ACME-1042` (parent `ACME-1040`), `ACME-1048`, `ACME-1051`.
- Domain mẫu: `https://jira.acme.local`, `https://confluence.acme.local`.
- User & repo mẫu: `Alexandre Le`, `acme-core-api`, `acme-admin-web`.
- Không hiển thị PAT, email thật, tên dự án nội bộ hoặc đường dẫn ổ đĩa cá nhân.

## Danh sách 4 ảnh trong thư mục

| File | Kích thước | Nội dung hiển thị |
|---|---|---|
| `01-overview-dashboard.png` | `1440×900` @2x | **Overview:** Tiến độ `7h 30m / 9h`, Active Sprint, 4 shortcut cards, Activity Heatmap 52 tuần & 4 thẻ Streak. |
| `02-task-workspace-api.png` | `1440×900` @2x | **Task Workspace:** Chọn `ACME-1042`, mở tab **API Test & Postman** với response `200 OK · 84ms` và nút Xuất Postman v2.1. |
| `03-morning-daily-report.png` | `1440×900` @2x | **Morning Daily Report:** Việc hôm qua (`Git · 3 commits`), Triage hôm nay và xem trước định dạng Confluence. |
| `04-logwork-floating-note.png` | `1440×900` @2x | **Daily Logwork 9h + Sổ nhớ:** Bảng cân giờ 9h kết hợp widget **Sổ nhớ công việc** tông giấy ấm `#FFFDF8` đang chạy timer live. |
