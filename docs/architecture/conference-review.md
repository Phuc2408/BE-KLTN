# Hội nghị và duyệt PDF

Admin tạo/cấu hình hội nghị, chọn template/deadline/số trang, quản lý thành viên,
nhóm và danh sách một hoặc nhiều giảng viên. Giảng viên được phân công xem PDF,
nhận xét, trả lời, duyệt và xác nhận đã nộp ngoài. Danh sách reviewer thuộc hội
nghị; mỗi người review các bài trong hội nghị đó. Không suy reviewer từ creator.

Mỗi bài gắn một project riêng. Sinh viên thuộc nhóm và có quyền owner/editor
source mới được gửi PDF. Mỗi lần gửi tạo một PDF bất biến; lỗi upload/DB giữ bản
cũ và xóa object chưa dùng. Source ACL không được mở chỉ vì có quyền review PDF.
Admin đọc metadata/PDF phục vụ quản lý, không tự có quyền source hoặc quyền duyệt.

## Trạng thái và phiếu

- `draft`: chưa có PDF; `submitted`: PDF hiện tại đang chờ đủ phiếu.
- `changes_requested`: có giảng viên hiện tại yêu cầu sửa PDF hiện tại.
- `approved`: tất cả giảng viên hiện tại đồng ý cùng PDF, danh sách không rỗng.
- `completed`: có xác nhận **Đã nộp** cho chính PDF đang được duyệt đó.

`conference_reviewers` lưu email, UUID đã xác nhận và active; không cấp role
Lecturer cho email được nhập. `paper_review_decisions` lưu phiếu theo bài/PDF/
reviewer; các thay đổi quyết định còn có event lịch sử. Thêm reviewer giữ phiếu
cũ và chờ người mới. Bỏ reviewer không tính phiếu người đó nhưng giữ lịch sử;
thêm lại cùng người trên cùng PDF sử dụng phiếu đã lưu. Đổi sang PDF mới mở vòng
duyệt độc lập, kể cả khi mới một người nhận xét hay PDF cũ đã được nộp ngoài.

Quy ước sau Đã nộp: PDF mới vẫn được phép gửi trong deadline, giữ xác nhận ngoài
gắn với PDF cũ; PDF mới cần tất cả giảng viên duyệt lại và không tự là đã nộp.
UI hiển thị lịch sử phiên bản và trạng thái vòng hiện tại.

Review và xác nhận bắt buộc `versionId` cụ thể. Transaction khóa conference rồi
paper, kiểm tra lại assignment/PDF mới nhất, ghi phiếu và tính trạng thái. Thay
reviewer và upload dùng cùng thứ tự khóa; phiếu trễ không được duyệt PDF chưa xem
(`PAPER_VERSION_STALE`, 409). Đồng thời hai người duyệt không làm mất phiếu.

## Nhận xét và nộp ngoài

Sinh viên/giảng viên trao đổi theo thread `parentId`, cùng bài và phiên bản PDF,
reply giữ vị trí pin của nhận xét gốc. Không cần đánh dấu mọi góp ý đã xử lý để
được duyệt. Marker `resolved` cũ là dữ liệu tương thích, không làm điều kiện duyệt.

Màn review cho chọn chữ trực tiếp trên PDF để tạo nhận xét ở panel bên cạnh.
Nhận xét gốc có thể lưu `selection`: đoạn trích `quote` và các hình chữ nhật
theo số trang/tọa độ tỷ lệ 0–1. Vùng tô sáng giữ đúng khi zoom, tải lại hoặc xem
lại bản cũ vì luôn gắn với `versionId` bất biến. Reply dùng cùng thread, không
tạo vùng chọn riêng. Góp ý hình/bảng hoặc PDF scan vẫn dùng chế độ ghim theo điểm.
Thao tác đọc/bôi đen không tự mở hộp nhập; người dùng chọn **Thêm nhận xét**
hoặc Ctrl/Command+Alt+M. Trả lời nằm trong cùng thẻ, chọn thẻ đưa về vị trí PDF.

Tải FINAL chỉ trả file. Giảng viên tự nộp lên website hội nghị rồi bấm **Đã nộp**.
`paper_external_submissions` lưu người/thời điểm/PDF, idempotent theo bài+PDF.
Sinh viên không xác nhận thay giảng viên. Không có tích hợp tự gửi hội nghị ngoài.

Hội nghị B dùng project B do sinh viên tạo bản sao hoặc tự chép nội dung từ A.
Không chuyển project A sang B, không tự khóa A, không chép membership/nhận xét/
phiếu/FINAL từ A. Source clone API chỉ sao chép nội dung project theo ACL hiện có.

## Migration và kiểm tra

Migration `008-review-workflow.cjs` giữ IDs, PDF và lịch sử. Backfill reviewer cũ
và phiếu hiện tại để không mất trạng thái đã duyệt. Admin cần rà phân công cũ
vì creator có thể chưa phải Lecturer. Trạng thái `completed` cũ từng chỉ có nghĩa
tải file được đưa về `approved`; event đổi thành `legacy_downloaded`, không tạo
xác nhận nộp ngoài giả. Không xóa bảng cũ hay ghi đè file source.

Integration thật trên PostgreSQL riêng kiểm tra upgrade giữ dữ liệu, Admin-only,
ba reviewer, thêm/bỏ danh sách, stale/concurrent upload-vote, trao đổi, download
không đổi trạng thái, manual submission và hai hội nghị độc lập.

Migration `009-comment-text-selection.cjs` chỉ thêm cột JSONB nullable; nhận xét
ghim điểm cũ không cần chuyển đổi. Server kiểm tra đoạn trích, giới hạn vùng chọn,
tọa độ và số trang của PDF trước khi lưu. Integration kiểm tra lưu/tải lại vùng
chọn, từ chối tọa độ sai và reply không mang selection riêng.
