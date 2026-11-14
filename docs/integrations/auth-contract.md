# Hợp đồng xác thực và chuyển sang FTISU

Nguồn chuẩn: [OpenAPI FTISU](https://lms.ftisu.vn/api/v1/openapi.json) và
[hướng dẫn tích hợp](https://lms.ftisu.vn/api/docs/integration-guide).
Bản chụp dùng để đối chiếu nằm ở `contracts/reference/ftisu-auth.openapi.json`
(SHA-256 `6ccf89c5dfc254d5dc7e2c8b1b4c7e9ecb39d51e98aa6645741de7f5eae8900b`).
Chạy `node scripts/sync-auth-review.mjs` trong `contracts` để đồng bộ schema.

## Schema public

Local sử dụng `/api/v1/auth/*` với cùng tên trường và cấu trúc FTISU:

| Thao tác | Body / kết quả |
|---|---|
| login | `client_id,email,password,scope?,client_secret?` → envelope chứa TokenSet và `user` |
| refresh | `client_id,refresh_token,client_secret?` → envelope chứa TokenSet mới |
| logout | Bearer hoặc `refresh_token,client_id,client_secret?` → envelope Message |
| me | envelope User: `id,email,full_name,roles,permissions?`, theo scope |
| verify | confidential Basic + `token,client_id?,client_secret?` → envelope active/status |
| register | `client_id,student_code,email_kind,personal_email?,full_name,password,confirm_password,client_secret?` |
| forgot-password | `email` → **Message trực tiếp `{message}`** theo schema riêng của endpoint trong OpenAPI |
| reset-password | `token,new_password,confirm_password` → envelope Message |
| change-password | `current_password,new_password,confirm_password` → envelope Message |

TokenSet dùng `access_token,refresh_token,token_type:"Bearer",expires_in,scope`
và `id_token?`. Local phát access token ES256, thời hạn 900 giây, JWKS public tại
`/api/v1/oauth/jwks`. Refresh luôn xoay vòng; dùng lại token đã tiêu thụ thu hồi
cả family. Không dùng đồng thời hai refresh trên cùng một phiên.
Lỗi canonical: `{success:false,error:{code,message,fields?}}`.
Các route `/api/auth/login|register|refresh|logout|forgot-password|reset-password`
cũ chỉ còn để tương thích consumer cũ và được đánh dấu deprecated.

Vai trò dùng nguyên enum `Admin,Staff,Lecturer,Student`, có thể nhiều vai trò.
`Staff` không tự thành `Student`; chỉ `Lecturer` mới có quyền reviewer khi được
Admin phân công. Quyền source owner/editor/viewer là quyền riêng của project.

## Browser và API client

FE lấy provider và public client ID từ `/api/auth/config`. Browser local xác
thực canonical rồi dùng cookie opaque HttpOnly `aio_session`; FTISU dùng
`ftisu_session`. Browser không lưu access/refresh token vào localStorage hay
sessionStorage. Cờ provider chỉ là gợi ý giao diện; BE luôn xác minh cookie.
Các write qua cookie kiểm tra Origin. Header `x-aio-remember` điều khiển thời hạn
cookie và không thêm trường ngoài schema FTISU vào JSON body.

Phiên local chỉ chấp nhận Origin HTTP/HTTPS khớp chính xác với origin của
`FRONTEND_URL` hoặc một mục trong `CORS_ORIGINS`. Khi dùng thêm frontend preview
(ví dụ ngrok), khai báo URL cụ thể trong allowlist; không dùng wildcard. Các
origin thiếu, opaque, sai định dạng hoặc chứa path/fragment đều bị từ chối.

Token local và token FTISU có issuer, audience, key và nơi sử dụng khác nhau.
Local không giả làm FTISU và không triển khai toàn bộ OAuth authorization server.
FTISU thật dùng Authorization Code + PKCE S256; BFF giữ token phía server.
Không đưa confidential client secret vào FE. Cấu hình local client secret chỉ
dành cho API client phía server; FE public client để secret trống.

Local đăng ký được kích hoạt ngay cho môi trường phát triển. FTISU thật có chính
sách mở đăng ký/xác minh email của LMS. `email_kind=UIT` ở local chỉ bật khi đã
cấu hình đúng `LOCAL_AUTH_UIT_EMAIL_DOMAIN`; tài liệu không công bố domain nên
không tự suy đoán. Local hỗ trợ `openid profile email`, không tự cấp quyền LMS.
Các giới hạn độ dài/mật khẩu của local vẫn được kiểm tra riêng; wire schema
không đồng nghĩa chính sách đăng ký hay quyền truy cập trung tâm đã được kích hoạt.

## Giữ tài khoản và dự án khi chuyển provider

`accounts.id` là UUID AIO, còn FTISU `User.id`/OIDC `sub` là chuỗi opaque. Giữ
mapping `(issuer,sub)` vào UUID AIO, không thay khóa project/member bằng subject.
`/users/profile` trả UUID AIO cùng extension ứng dụng; `/auth/ftisu/me` giữ User
upstream với id FTISU. Hai schema được ghi riêng trong contract.

1. Đăng ký client FTISU, bật `FTISU_ENABLED=true` nhưng giữ `AUTH_PROVIDER=local`.
2. Người dùng đăng nhập local, vào `/profile`, chọn **Liên kết FTISU** và xác thực
   FTISU có cùng email đã xác minh. `POST /auth/ftisu/link/start` tạo transaction
   PKCE gắn với phiên local còn hiệu lực. Callback kiểm tra cả hai danh tính.
3. Trong một transaction, giữ UUID/password hash/project IDs, gắn issuer/sub,
   đồng bộ tên/roles FTISU, thu hồi mọi phiên local và reset token cũ, tạo phiên
   FTISU. Mật khẩu local của tài khoản đã liên kết không còn dùng để đăng nhập.
4. Kiểm tra chủ sở hữu dự án, role Admin/Lecturer thực tế ở FTISU và đăng nhập lại.
   Hoàn tất liên kết các tài khoản cần giữ, đặc biệt Admin, trước khi đổi provider.
5. Đổi `AUTH_PROVIDER=ftisu`, rebuild/restart identity/gateway/FE khi cần và tải
   lại FE. Local password issuance và phiên local còn lại bị từ chối. Không có
   fallback sang local khi FTISU lỗi.

Không tự liên kết theo email. Email khác, email chưa xác minh, subject đã thuộc
UUID khác, phiên local đã logout/ban/hết hạn đều phải bị từ chối. Nếu đã tạo một
UUID FTISU độc lập trước đó, cần đối chiếu dữ liệu bằng quy trình vận hành riêng;
luồng này không tự hợp nhất hai tài khoản/dự án đang tồn tại.

## Cấu hình local

- Tạo key một lần: từ root chạy `rtk proxy node services/identity-service/scripts/create-signing-key.mjs deploy/local/secrets/local-auth-ec.pem`.
  File được ignore, chỉ tạo độc quyền; không ghi đè key cũ. Bảo quản bản sao và
  cấp quyền đọc cho user chạy identity. Production local yêu cầu key bền vững.
- Compose đã nối SMTP tới Mailpit, xem email local tại http://localhost:8025.
  Production dùng SMTP thật với TLS, cấu hình SMTP_HOST/PORT/SECURE/USER/PASSWORD/FROM.
  Canonical forgot áp dụng cho Student, không trả reset URL; thiếu SMTP trả 503,
  không làm lộ email tồn tại. Tài khoản quản trị dùng quy trình hỗ trợ vận hành.
- Local role: từ identity-service chạy `rtk proxy npm run auth:set-roles -- lecturer@example.com Lecturer`.
  CLI yêu cầu quyền DB, chỉ sửa tài khoản local và ghi audit. Không tự đổi role FTISU.
- Migration `004-auth-contract.cjs` thêm metadata và phiên browser; không thay
  UUID, hash mật khẩu hay dữ liệu project. Đối chiếu backup và chạy migration
  qua quy trình triển khai; không chạy down để rollback dữ liệu đã dùng tính năng mới.

## Kiểm chứng

Build identity/project/gateway, tạo PostgreSQL test riêng theo
[hướng dẫn test](../../services/project-service/test/README-review.md), rồi chạy script.
Script tự tạo/drop đúng các DB tạm, thử fresh/upgrade, refresh reuse, reset một
lần, PKCE/ES256, explicit link giữ hai project và primary-provider switch.
Provider FTISU trong test chỉ ở loopback. Kết quả này không thay cho đăng nhập
FTISU thật với client được cấp và quyền thực tế.
