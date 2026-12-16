# MINI CODING AGENT SPECIFICATION

## 0. What is Coding Agent

Coding agent là một mô hình ngôn ngữ (LLM) được đặt trong vòng lặp, có công cụ
tác động lên môi trường và tự điều chỉnh theo kết quả nhận được.

    Mục tiêu → [Suy luận → Hành động → Quan sát] lặp lại → Hoàn thành

- Model quyết định làm gì. Agent thực thi, kiểm soát và ghi nhớ.
- Model không có trạng thái. Mọi "trí nhớ" là do agent đưa lại vào context.
- Context là tài nguyên hữu hạn.
- Kết luận "đã xong" cần được kiểm chứng bằng kết quả thực tế.

Mức ưu tiên: P0 (cốt lõi), P1 (dùng được hằng ngày), P2 (nâng cao).

## 1. Agent loop (P0)
- F1.1 Nhận yêu cầu bằng ngôn ngữ tự nhiên.
- F1.2 Gửi chỉ thị hệ thống, lịch sử và danh sách công cụ cho model.
- F1.3 Thực thi các lời gọi công cụ, trả kết quả cho model.
- F1.4 Lặp đến khi model kết thúc, người dùng ngắt, hoặc chạm giới hạn.
- F1.5 Mỗi lời gọi công cụ luôn có một kết quả, kể cả khi lỗi hay bị hủy.
- F1.6 Lỗi công cụ được trả cho model để tự sửa, không làm dừng agent.
- F1.7 Giới hạn số bước và chi phí; phát hiện hành động lặp vô ích.

## 2. Giao tiếp với model (P0)
- F2.1 Hội thoại nhiều lượt.
- F2.2 Nhận phản hồi dạng stream (P1).
- F2.3 Xử lý phản hồi bị cắt, bị từ chối, lỗi mạng, quá tải; tự thử lại (P1).
- F2.4 Theo dõi số token và chi phí.
- F2.5 Đổi model mà không ảnh hưởng phần còn lại (P2).

## 3. Tool
### 3.1 Khung công cụ (P0)
- F3.1 Mỗi công cụ có tên, mô tả, cấu trúc đầu vào và đầu ra.
- F3.2 Kiểm tra đầu vào trước khi chạy.
- F3.3 Cắt bớt đầu ra quá dài và báo rõ cho model.

### 3.2 Bộ công cụ
- F3.4 Đọc file, toàn bộ hoặc theo đoạn (P0).
- F3.5 Liệt kê thư mục, tìm file theo tên (P0).
- F3.6 Tìm nội dung trong mã nguồn (P0).
- F3.7 Tạo và ghi file (P0).
- F3.8 Sửa chính xác một phần file; báo lỗi nếu vị trí không rõ ràng (P0).
- F3.9 Chạy lệnh shell, có giới hạn thời gian (P0).
- F3.10 Chạy tiến trình nền và theo dõi đầu ra (P2).
- F3.11 Tìm kiếm và đọc trang web (P2).

## 4. Hiểu dự án (P1)
- F4.1 Biết thư mục làm việc, hệ điều hành, trạng thái version control.
- F4.2 Tự khám phá mã nguồn khi cần, không nạp toàn bộ.
- F4.3 Đọc file chỉ dẫn của dự án (quy ước, lệnh build và test).
- F4.4 Bỏ qua file không liên quan hoặc bị loại trừ.
- F4.5 Người dùng chỉ định file để đưa vào context.

## 5. Context management (P1)
- F5.1 Theo dõi mức sử dụng context.
- F5.2 Lược bỏ kết quả công cụ cũ, không còn giá trị.
- F5.3 Tóm tắt hội thoại khi gần đầy: giữ mục tiêu, quyết định, tiến độ,
  việc còn lại.
- F5.4 Lưu, mở lại và tách nhánh phiên làm việc.
- F5.5 Ghi nhớ sở thích và kiến thức dự án qua nhiều phiên (P2).

## 6. Plan & testing (P1)
- F6.1 Chia việc lớn thành danh sách công việc, cập nhật trạng thái.
- F6.2 Chế độ lập kế hoạch: chỉ đọc, chờ duyệt rồi mới sửa.
- F6.3 Chạy test, build, lint sau khi sửa và xử lý lỗi phát sinh.
- F6.4 Hỏi lại khi yêu cầu mơ hồ và quyết định khó đảo ngược.
- F6.5 Báo cáo trung thực: đã làm gì, chưa làm gì, chưa kiểm chứng gì.

## 7. Permission & Securities (P0)
- F7.1 Phân loại hành động: đọc, ghi, thực thi, truy cập mạng.
- F7.2 Cho phép, hỏi, hoặc từ chối theo quy tắc cấu hình được.
- F7.3 Xem trước thay đổi trước khi duyệt.
- F7.4 Giới hạn trong phạm vi dự án.
- F7.5 Cách ly môi trường thực thi (P1).
- F7.6 Bảo vệ khóa bí mật và dữ liệu nhạy cảm.
- F7.7 Coi nội dung từ file, web, công cụ là dữ liệu, không phải mệnh lệnh.
- F7.8 Hoàn tác thay đổi về điểm kiểm tra trước đó (P1). Không bao gồm tác
  động bên ngoài của lệnh đã chạy.

## 8. Interactions
- F8.1 Giao diện hội thoại trên terminal (P0).
- F8.2 Hiển thị agent đang làm gì, công cụ nào, kết quả ra sao (P0).
- F8.3 Ngắt bất cứ lúc nào (P0).
- F8.4 Chen thêm chỉ dẫn khi agent đang chạy (P2).
- F8.5 Lệnh điều khiển: xóa, tóm tắt, chọn model, xem chi phí (P1).
- F8.6 Chế độ không tương tác cho script và CI (P2).

## 09. Review (P1)
- F9.1 Ghi lại toàn bộ lời gọi model và công cụ, che dữ liệu nhạy cảm.
- F9.2 Bộ bài toán chuẩn để đánh giá.
- F9.3 Chỉ số: tỉ lệ hoàn thành, số bước, chi phí, thời gian.

## 10. Advanced (P2)
- F10.1 Lệnh và quy trình tùy biến do người dùng định nghĩa.
- F10.2 Skill: hướng dẫn chuyên biệt, chỉ nạp khi cần.
- F10.3 Hook: chạy hành động tại các sự kiện, ví dụ định dạng code sau khi sửa.
- F10.4 Kết nối công cụ ngoài qua giao thức chuẩn như MCP.
- F10.5 Subagent: giao việc con với context riêng, chỉ nhận về kết quả.

## 11. Goal
- MVP (mọi mục P0): tự tìm, sửa một lỗi và chạy lệnh kiểm tra, có xin phép.
- V1 (thêm P1): làm việc được trong phiên dài trên dự án thật.
- V2 (thêm P2): mở rộng được mà không phải sửa lõi.