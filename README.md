# Todolist Tree — Haravan theme

Theme tối giản chuyển từ PWA gốc để chạy trong giao diện Haravan.

## Cài đặt

1. Dùng tệp `haravan-todolist-tree.zip` đã tạo sẵn (hoặc nén **nội dung bên trong** thư mục này thành một tệp `.zip`).
2. Vào **Haravan Admin → Website → Giao diện → Tải giao diện lên**, rồi tải tệp ZIP đó.
3. Chọn giao diện vừa tải và xuất bản.

Ứng dụng hiển thị tại trang chủ (`/`). Dữ liệu được lưu cục bộ và đồng bộ đến Firestore theo cơ chế an toàn: trạng thái rỗng/default không được phép ghi đè bản có dữ liệu; ứng dụng đọc lại phiên bản cloud và dùng `updateTime` làm điều kiện trước mỗi lần ghi để chặn xung đột giữa nhiều thiết bị. Trước khi thay thế dữ liệu cloud, bản cũ được lưu thành một document `v_*` riêng trong collection `todolist_data`. Nút **Lịch sử sao lưu** cho phép xem, tải JSON và khôi phục tối đa 8 phiên bản trên trình duyệt cùng 30 phiên bản cloud. Khi khôi phục, bản đang dùng cũng được sao lưu trước. Trước khi công khai cho nhiều người, vẫn cần bảo vệ Firestore và tách dữ liệu theo từng tài khoản.

Hai tab **Tổng quan** và **Lịch** đã được xóa khỏi thanh điều hướng. Dữ liệu lịch cũ vẫn được giữ trong file JSON/localStorage/Firestore để tránh mất dữ liệu khi nâng cấp. Ứng dụng mở mặc định ở tab **Công việc**. Đặt hạn cho từng task bằng trường **Hạn** trong dòng task.

Ứng dụng hỗ trợ thao tác bàn phím: `Ctrl+Alt+N` tạo task, `Ctrl+Alt+F` tìm kiếm, `Ctrl+Alt+P` chuyển task Doing sang Pending, `Ctrl+Alt+D` hoàn thành task Doing; focus vào một task rồi dùng `Alt+Shift+←` / `Alt+Shift+→` để đổi cấp của task.

Trong **Kiến thức**, nút **Nội dung** mở trình soạn thảo WYSIWYG: định dạng chữ/tiêu đề, màu chữ, màu nền, cỡ chữ 12–30 px, danh sách, trích dẫn, khối mã, liên kết, bảng và ảnh từ máy hoặc URL. Nút **`</> HTML`** cho phép sửa mã nguồn HTML; script, event handler và nội dung nhúng không an toàn sẽ tự bị loại trước khi lưu.

Tab **Âm nhạc** cho phép tạo danh mục, lọc danh sách theo danh mục, đổi danh mục từng bài, sửa tiêu đề bằng nút `✎` và phóng to/thu nhỏ video đang phát bằng nút `⛶` trên trình phát nổi.

Tab **Mindmap** hiển thị sơ đồ nhánh trên nền đen với màu riêng cho từng nhánh cấp 1. Sơ đồ luôn ở chế độ **Vừa**, tự tính lại tỷ lệ khi cây hoặc kích thước màn hình thay đổi, neo ở góc trên-trái và tự điều chỉnh chiều cao theo phần Mindmap thực tế đang hiển thị. Chọn một task rồi bấm **Xem nhánh** để chỉ hiển thị task đó cùng toàn bộ cây con đang mở. Khi đang ở trong một nhánh, nút **Xem nhánh** vẫn được giữ lại; chọn một task con rồi bấm nút này để tiếp tục đi sâu vào nhánh con. Nút **Toàn bộ** là thao tác riêng để quay lại toàn bộ Mindmap. Task gốc của nhánh vẫn giữ đúng giao diện task thông thường như ảnh mẫu: checkbox tròn, vòng phần trăm, numbering và tên nằm trên cùng đường ngang; các task con được xếp bên phải, dùng cùng màu nhánh và nối vào task gốc ở chính giữa. Breadcrumb ở đáy canvas hiển thị đầy đủ đường dẫn từ Mindmap gốc đến nhánh hiện tại; click Mindmap gốc để quay lại toàn bộ sơ đồ hoặc click một nhánh cha để mở trực tiếp nhánh đó. Khi kéo-thả giữa hai task cùng cấp, thả ở nửa trên hoặc nửa dưới task đích để chèn trước hoặc sau. Khi kéo sang task thuộc cấp/nhánh khác, task đang kéo được chuyển thành task con; ứng dụng tự cập nhật numbering, tiến độ và chặn thả vào chính task hoặc hậu duệ của nó. Chọn một node rồi nhấn `Enter` để tạo nhánh cùng cấp hoặc `Tab` để tạo nhánh con; node hiện tại vẫn được giữ nguyên và chỉ vùng Mindmap được cập nhật nên màn hình không chớp. Click một lần trực tiếp vào phần chữ để sửa tên; khi đang sửa, `Enter` chỉ lưu tên và không tạo task mới. Việc sửa tên và cập nhật hoàn thành được áp dụng trực tiếp, không render lại toàn màn hình. Số thứ tự phân cấp (`1`, `1.1`, `1.1.1`…) được tạo tự động, hiển thị cỡ chữ 30 px và có thể bật/tắt bằng nút `123`. Mỗi node ngoài chủ đề trung tâm có checkbox task hình tròn và vòng phần trăm cỡ chữ 30 px ở đầu tên. Phần trăm được tính từ toàn bộ task lá trong nhánh; khi tất cả task con hoàn thành, task cha tự hoàn thành. Click checkbox cha sẽ bật/tắt toàn bộ nhánh con. Task hoàn thành vẫn giữ nguyên độ sáng và không bị gạch chữ. Kéo chuột trái trên nền để quét chọn nhiều task rồi nhấn `Delete` hoặc nút **Xóa**. `Ctrl + Z` hoặc nút **Hoàn tác** khôi phục thao tác Mindmap gần nhất, bao gồm kéo-thả và đổi thứ tự, tối đa 30 bước trong phiên hiện tại. Ngoài ra có thể đổi màu, thu gọn/mở rộng và xóa nhánh, đồng thời dùng `⛶` để xem toàn màn hình. Nội dung, trạng thái checkbox và nhánh đang xem riêng được lưu chung trong dữ liệu ứng dụng.

Giao diện dùng phong cách cyber-neon bo góc; 10 gradient được phân theo từng khu vực (sidebar, dashboard, ý tưởng, âm nhạc, task, kiến thức, tài chính, lịch, lịch sử và thùng rác). Chữ và icon không có ô nền riêng.

## Giới hạn PWA

Service worker đã được vô hiệu trong theme: Haravan phân phối asset theme qua CDN, trong khi service worker phải được nạp từ cùng origin với storefront. Nếu cần cài đặt ứng dụng/offline, cần triển khai `sw.js` và manifest từ cùng tên miền storefront thông qua một lớp hosting/proxy hỗ trợ route gốc.
