# Android admin ilova: qurilma kodi bilan kirish (RFC 8628)

Parolsiz kirish: ilova kod oladi, admin veb-panelda tasdiqlaydi, ilova imzolangan bearer token oladi.
Kod: `apps/api/src/lib/device-login.ts` (Better Auth `deviceAuthorization` + qo'riqchi plagin), jadval `device_code` (migratsiya `0028`).

## Oqim

Barcha so'rovlarda `X-Abdusoft-Client: android-admin` header'i shart (`/device/code`, `/device/token` uni bo'lmasa 403 beradi).

1. `POST /api/auth/device/code` `{"client_id":"abdusoft-android-admin"}` -> `{device_code, user_code, verification_uri, verification_uri_complete, expires_in: 600, interval: 5}`.
   `user_code` — 8 belgi (0/O/1/I/L yo'q), `XXXX-XXXX` ko'rinishida. `verification_uri` = `${WEB_ORIGIN}/admin/qurilma`, `verification_uri_complete` shartnoma moslashuvi uchun qoldirilgan va `verification_uri` bilan BIR XIL (kodsiz — anti-phishing).
2. Admin veb-panelda `/admin/qurilma`ni ochadi va telefonda ko'rinib turgan kodni O'ZI kiritadi (`?code=` e'tiborsiz, oldindan to'lmaydi), "Tekshirish" -> "Tasdiqlash" yoki "Rad etish" (`GET /device`, `POST /device/approve|deny`, cookie sessiya).
3. Ilova har `interval` soniyada `POST /api/auth/device/token` `{grant_type:"urn:ietf:params:oauth:grant-type:device_code", device_code, client_id}`:
   - kutilmoqda `400 authorization_pending`, tez so'rasa `slow_down`, rad etilsa `access_denied`, muddati tugasa `expired_token`;
   - muvaffaqiyatda `200` va **imzolangan** token `set-auth-token` javob header'ida (xuddi mobil email-kirishdagidek). Javob tanasida token YO'Q.
   Token `Authorization: Bearer <token>` sifatida ishlatiladi (`/admin/me`, `/admin/comments`, ...).

## Xavfsizlik

- `/device`, `/device/approve`, `/device/deny` faqat `role = admin` sessiyasi uchun (staff/user 403, sessiyasiz 401). Bu uch endpoint FAQAT brauzer cookie sessiyasi bilan: `Authorization` header'i bor so'rov 403 (`access_denied`), `Origin` HAR DOIM `WEB_ORIGIN` bo'lishi shart (GET ham), `Sec-Fetch-Mode: navigate` rad etiladi (havolani ochib kodni bog'lab bo'lmaydi).
- `/device/token` berish paytida tasdiqlagan foydalanuvchi hali ham admin ekanini qayta tekshiradi.
- Kod bir martalik, 10 daqiqa yashaydi; 31^8 kombinatsiya + rate limit (`/device/code` 5/daq, `/device/token` 20/daq, qolganlari 10/daq, IP bo'yicha; production'da yoqiq) brute-force'ni amaliy emas qiladi.
- Plagin xom sessiya tokenini `access_token` sifatida qaytarardi — u olib tashlanadi; faqat imzolangan token header'da beriladi. `guardAuthToken` brauzer so'rovlariga token header'ini bermaydi.
- Tasdiqlash/rad etish `audit_log`ga yoziladi (`device.approve` / `device.deny`, faqat kod prefiksi; `device_code` va token hech qachon).

## Anti-phishing (RFC 8628 5.4)

- Veb sahifa kodni havoladan oldindan to'ldirmaydi; admin faqat o'z telefonida ko'rib turgan kodni kiritadi.
- `device_code` jadvalida kodni so'ragan qurilmaning `request_ip`, `user_agent` (200 belgigacha), `created_at` yoziladi (IP — `x-blog-client-ip`, ya'ni `TRUST_PROXY` hisobga olingan `clientIp`). `GET /device` javobida `requestIp`, `userAgent`, `createdAt` bor; sahifa tasdiqlashdan oldin "So'rov: IP ..., qurilma ..., N soniya oldin" va qizil ogohlantirishni ko'rsatadi.
- Tasdiqlangandan keyin admin Telegram chatiga "Yangi qurilma admin sifatida ulandi: IP ..., ..." xabari ketadi (kod/token yo'q; yuborilmasa tasdiqlash baribir muvaffaqiyatli).
- `/device/token` muvaffaqiyatida `device.token_issued` jurnali yoziladi: sessiya id, so'rov IP/UA, kod prefiksi (token va kodsiz). `device.approve`/`device.deny` ham so'rov IP/UA'sini saqlaydi.
- Sessiya "yangiligi" (qayta parol so'rash) hozircha talab qilinmaydi (egasining qarori).
