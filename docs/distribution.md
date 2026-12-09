# Ijtimoiy tarqatish (distribution) — platforma provider'lari

[O'zbekcha](#ozbekcha) · [English](#english)

---

## O'zbekcha

### 1. Bu nima va nima EMAS

Bu hujjat `apps/api/src/lib/distribution/` ichidagi **tayyor qurilish bloklari**ni tasvirlaydi: har bir maqolani LinkedIn (shaxsiy profil — ustuvor), X, Threads, Instagram va GitHub profil README'ga ("so'nggi maqolalar" bloki) yuborish uchun provider modullari.

**(Tarixiy eslatma: provider PR'i hech narsani ishga tushirmagan; integratsiya — 10-bo'lim, `DISTRIBUTION_ENABLED` orqasida.)** Provider PR'i: marshrut yo'q, migratsiya yo'q, UI yo'q, env o'zgaruvchi talab qilinmaydi, mavjud fayllarning xatti-harakati o'zgarmaydi. Modul hech kim import qilmaguncha ish vaqtida mavjud emas. Keyingi PR: ma'lumotlar bazasi jadvallari, akkauntni ulash ekranlari, rejalashtirish, admin UI va yordamchi (assistant) vositalari.

Qoidalar: AI model yo'q (matn deterministik shablon yoki chaqiruvchi bergan matn); har bir tashqi so'rov faqat qattiq yozilgan platforma hostiga, HTTPS orqali, inyeksiya qilinadigan `fetch` bilan; redirect kuzatilmaydi; token va ular bor javob tanalari hech qachon log qilinmaydi; testlar tarmoqqa chiqmaydi (barchasi mock).

### 2. Provider shartnomasi (qisqacha)

`types.ts` — `DistributionProvider`:

| Qism | Nima |
|---|---|
| `id`, `capabilities`, `limits` | kim, nima qila oladi (text/link/image/edit/delete; `nativeScheduling` doim `false` — rejalashtirish chaqiruvchida) |
| `auth` | `oauth_code` / `oauth_pkce` / `pasted_token`; `buildAuthorizationUrl`, `exchangeCode`, `refresh`, `connectWithToken` — sof funksiyalar, `fetch` inyeksiya qilinadi, `ConnectedAccount` qaytaradi (saqlash chaqiruvchida, `encryptSecret` bilan shifrlash tavsiya) |
| `tokenStatus(account, now)` | `ok` / `expiring` / `expired`, `canRefresh`, `refreshDue`, `remindAt`, `daysLeft` |
| `renderDefaultText`, `measureText` | deterministik shablon; uzunlik platforma sanagandek (X: URL=23, emoji=2; Threads: emoji=UTF-8 bayt) |
| `preflight` | `ChannelCheck[]` — Telegram preflight bilan AYNAN bir xil shakl (`ok`/`warn`/`error`, `value`, `limit`) |
| `publish` / `remove` | `{externalId, url}` qaytaradi |

Xatolar (`DistributionError.kind`): `auth_expired`, `permission_missing`, `rate_limited` (`retryAt`), `validation_rejected` (`platformMessage`), `duplicate_content`, `payment_required`, `transient`, **`outcome_unknown`**, `refresh_ambiguous`, `not_supported`. Ko'p bosqichli publish xatolarida ixtiyoriy `step` (`init`/`upload`/`media`/`container`/`poll`/`publish`) va `partial` (`imageUrn`, `mediaId`, `containerId` — faqat TAYYOR narsalar) bo'ladi.

> **`outcome_unknown` qoidasi:** yaratish (create/publish) so'rovi timeout, uzilgan ulanish, **javob tanasini o'qishdagi timeout**, 408 yoki istalgan 5xx bilan tugasa, post platformada yaratilgan bo'lishi MUMKIN. Bu qoida har qanday platforma xato xaritasidan USTUN (masalan Meta `{error:{code:2}}` HTTP 500 bilan kelsa ham `transient` emas, `outcome_unknown`). Chaqiruvchi yaratishni ko'r-ko'rona **qayta urinmasligi** kerak (dublikat xavfi). Faqat `transient` va `rate_limited` (`retryAt`dan keyin) xavfsiz qayta uriniladi (`error.retryable`). Yaratilmagan (konteyner, rasm yuklash) bosqichlardagi 5xx — `transient`.

> **Davom ettirish (`PublishInput.resume`):** xato `partial` bilan kelsa (LinkedIn `imageUrn`, X `mediaId`, Threads/Instagram `containerId`), uni `resume` ga berib qayta chaqirsangiz, provider ikkinchi rasm/konteyner yaratmaydi. `outcome_unknown` dan keyin davom ettirishdan oldin platformani qo'lda tekshiring; konteyner allaqachon `PUBLISHED` bo'lsa provider yana `outcome_unknown` qaytaradi va qayta chop etmaydi.

> **Token yangilash (X):** `auth.refresh` `{account, refreshTokenRotated}` qaytaradi. Chaqiruvchi qaytgan `account`ni YANGI access token'dan foydalanishdan OLDIN saqlashi shart (eski refresh token bekor bo'ladi). `refreshTokenRotated=false` — javobda yangi refresh token kelmadi, eskisi saqlandi (X hujjati rotatsiyani aniq aytmaydi — UNVERIFIED). Yangilash paytidagi timeout/uzilish/5xx — `refresh_ambiguous`: token almashtirilgan bo'lishi mumkin; keyingi yangilash ham xato bersa, akkauntni qayta ulang. Threads/Instagram yangilashi rotatsiyasiz (`refreshTokenRotated=false`).

> **URL xavfsizligi:** `publish` ichida `post.url` (har bir provider), `imageUrl` (Threads/Instagram) va GitHub README havolalari qat'iy tekshiriladi (https, userinfo/port yo'q, localhost/ichki/link-local IP yo'q, bo'shliq va yangi qator yo'q) va tahlil qilingan `href` dan foydalaniladi; aks holda `validation_rejected` (so'rov yuborilmaydi). Preflight'ga bog'liq emas.

> **OAuth state:** `oauth-state.ts` — `createOAuthState` (muddat bilan, ixtiyoriy PKCE verifier) va `verifyOAuthState` (doimiy vaqtli solishtirish, muddat, provider). Saqlash va bir martalik ishlatish (muvaffaqiyatli tekshiruvdan keyin yozuvni o'chirish) chaqiruvchining vazifasi.

`remove` har doim mavjud; platforma o'chira olmasa (`capabilities.delete=false`, sabab `capabilities.notes.delete`da) `not_supported` tashlaydi (Instagram, GitHub).

Telegram'ni ham shu shartnomada ifodalash mumkin: `preflight` — mavjud `ChannelCheck`, `text` — `captionHtml`, `externalId` — message id, `remove` — `deleteMessage`.

**LinkedIn matni:** hashtag'lar oddiy `#Teg` shaklida yuboriladi (Posts API sahifasi: `"commentary": "Follow best practices #coding"`; `{hashtag|\#|coding}` shabloni faqat GET javobida ko'rinadi), qolgan matndagi ajratilgan belgilar (`\ | { } @ [ ] ( ) < > # * _ ~`) backslash bilan escape qilinadi. Oddiy matndagi URL ham escape qilinadi (`_`, `~`, `(` oldidan `\`) — hujjat "barcha ajratilgan belgilar escape qilinsin" deydi; escape qilingan URL bosiladigan holda qolishi UNVERIFIED (birinchi jonli sinovda tekshiring; article varianti URL'ni `content.article.source`da escape'siz yuboradi).

### 3. Har bir kanal nima qiladi

| Kanal | Nima yuboradi | O'chirish | Ulanish | Token |
|---|---|---|---|---|
| LinkedIn | Article post (sarlavha, tavsif, yuklangan muqova) yoki "matn + havola" | ha | OAuth (kod) | 60 kun, refresh YO'Q |
| X | Matn + havola, ixtiyoriy 1 rasm | ha | OAuth PKCE | ~2 soat + refresh (rotatsiya) |
| Threads | Matn + `link_attachment`; ixtiyoriy rasm | ha | OAuth (kod) | 60 kun, 24 soatdan keyin yangilanadi |
| Instagram | 1 ta rasm + caption (havola bosilmaydi) | yo'q (API qo'llamaydi) | Facebook Login for Business (Unified Login, `config_id`) | tizim foydalanuvchisi tokeni: standart konfiguratsiyada muddatsiz; yangilanmaydi |
| GitHub | Profil README'dagi ikki marker orasini yangilaydi | — | yopishtirilgan token | siz tanlagan muddat |

GitHub: faqat `<!-- BLOG-POSTS:START -->` va `<!-- BLOG-POSTS:END -->` orasi almashtiriladi. Ish Buffer darajasida: **markerlardan tashqaridagi baytlar o'zgarmaydi**; markerlar ichidagi blok faylning o'z qator oxiri (LF yoki CRLF) bilan yoziladi; ro'yxat o'zgarmagan bo'lsa PUT yuborilmaydi. Markerlar yo'q bo'lsa, faqat so'ralsa (`createMarkersAt`) yaratiladi — bunda markerli blok qo'shiladi (mavjud baytlar o'zgarmaydi, lekin fayl uzayadi). `latestPosts` majburiy (bo'sh bo'lmagan ro'yxat), havolalar tahlil qilingan `href`dan quriladi. `sha` ziddiyatida (409/422) fayl bir marta qayta o'qiladi.

### 4. Egasi nimani tayyorlaydi (qadamma-qadam)

Redirect URL uchun **vaqtinchalik yo'l**: `https://<API_ORIGIN>/distribution/callback/<provider>` (`linkedin`, `x`, `threads`, `instagram`). Aniq yo'lni keyingi (integratsiya) PR tasdiqlaydi — platformalarda URL ro'yxatdan o'tkazishni shundan keyin qiling.

**LinkedIn (shaxsiy profil — ustuvor)**
1. https://www.linkedin.com/developers/apps da ilova yarating (LinkedIn sahifasi talab qilinadi).
2. Products: "Share on LinkedIn" va "Sign In with LinkedIn using OpenID Connect" qo'shing (self-serve).
3. Auth: redirect URL qo'shing (HTTPS, mutlaq, `#`siz).
4. Client ID / Client Secret'ni oling.
5. Keyingi PR'dagi "Ulash" tugmasi orqali ruxsat bering (`openid profile w_member_social`).
6. **Har 60 kunda qayta ulash kerak**: dasturiy refresh faqat cheklangan hamkorlarga beriladi. Tizim tugashdan 10 kun oldin eslatadi (`remindAt`), 7 kun qolganda `expiring`.

**X**
1. Developer Console'da ilova yarating, to'lov kartasini ulang (pay-per-use).
2. User authentication: OAuth 2.0, scope'lar `tweet.read tweet.write users.read media.write offline.access`; callback URL qo'shing.
3. Client ID (konfidensial bo'lsa Client Secret) ni oling.
4. Narx: oddiy post $0.015, **URL'li post $0.200** (narx sahifasi, sana yo'q — Console'da tekshiring).

**Threads**
1. https://developers.facebook.com da ilova yarating, "Threads API" use case.
2. Ruxsatlar: `threads_basic`, `threads_content_publish`, `threads_delete`.
3. O'zingizni Threads tester sifatida qo'shing (Advanced Access'siz faqat tester'lar).
4. Redirect URL, Threads App ID/Secret.

**Instagram** (Instagram API with Unified Login — eski "Instagram Login" oqimi yangi ilovalarga berilmaydi)
1. Akkaunt **Professional** (Creator yoki Business) bo'lishi shart; test foydalanuvchilar qo'llanmaydi.
2. developers.facebook.com'da ilova yarating: u **biznes portfeliga (business portfolio)** tegishli bo'lsin; use case: **"Manage messaging & content on Instagram"**.
3. Use case ichida **"API setup with Unified login"** → **Configure your app** → konfiguratsiya (configuration) yarating. Ruxsatlar: majburiy `instagram_basic` va `instagram_manage_messages`; post yuborish uchun `instagram_content_publish` (standart konfiguratsiyada bor). Konfiguratsiya **Config ID** beradi (maxfiy emas). Konfiguratsiyada "Instagram Login Compatible" yorlig'i bo'lishi kerak.
4. Konfiguratsiyaga **Redirect URL**'ni kiriting: `https://api.abdusoft.uz/admin/distribution/callback/instagram` (panelda nusxalash tugmasi bor) va saqlang.
5. **App roles** → akkauntingizni **Instagram Tester** sifatida taklif qiling va taklifni Instagram veb-saytida qabul qiling. Ilova Development rejimida qoladi (Standard Access app roli bor odamlar uchun yetarli; App Review kerak emas).
6. Settings → Basic'dan **Meta App ID** va **Meta App Secret**'ni oling (Instagram'ga xos id/secret endi YO'Q). Panelda Instagram kartasiga uchalasini kiriting: Meta App ID, Meta App Secret, Config ID → "Kalitlarni saqlash" → "Ulash" (yoki env: `DISTRIBUTION_INSTAGRAM_CLIENT_ID` = App ID, `DISTRIBUTION_INSTAGRAM_CLIENT_SECRET` = App Secret, `DISTRIBUTION_INSTAGRAM_CONFIG_ID`).
6a. Config ID faqat **raqamlardan** iborat (1–32 ta raqam); boshqacha qiymat saqlanmaydi ("Config ID faqat raqamlardan iborat bo'lishi kerak").
7. Loginda **aynan bitta** Instagram akkauntni tanlang: konfiguratsiya bir nechta akkauntga ruxsat bersa, ulanish rad etiladi (`multiple_instagram_accounts`; foydalanuvchi nomlari faqat jurnaldagi xavfsiz xabarda, URL'da emas). Birinchi muvaffaqiyatli ulanishdan keyin kartada akkaunt nomi va "Token muddatsiz" ko'rinadi.
8. Rasm: **ommaviy HTTPS JPEG URL**; nisbat 4:5 – 1.91:1; ≤ 8 MB. Captionda havola bosilmaydi.
9. **Webhook**: Meta hujjati webhook endpoint'ni "kerak" deb ro'yxatlaydi, lekin faqat xabar/izoh kabi hodisalarni QABUL QILISH uchun; ulanish va post yuborish uchun hujjatda webhook sharti yo'q. Bu integratsiya webhook qo'shmaydi (xabarlar — ko'lamdan tashqari).

**GitHub**
1. `github.com/<login>/<login>` (public) repo'sida README.md bo'lsin.
2. README'ga ikki marker qo'shing (yuqoridagi).
3. Settings → Developer settings → Fine-grained token: faqat shu repo, **Contents: Read and write**; muddatni tanlang va kalendarga yozing.

**Instagram ulanish xato kodlari** (URL'dagi `reason`; matn mijozdagi qat'iy jadvaldan):

| `reason` | Qachon | Matn (qisqacha) |
|---|---|---|
| `denied` | login bekor qilindi (`access_denied`/`user_denied`) | Platformada ruxsat berilmadi yoki bekor qilindi |
| `login_failed` | Meta login oynasi boshqa xato bilan tugadi | Meta App ID, Config ID va Redirect URL'ni tekshiring |
| `config_invalid` | Config ID noto'g'ri/o'chirilgan (Meta xabarida "config") | Konfiguratsiyani tekshiring |
| `exchange_failed` | kod -> token almashtirish xatosi | Client ID/Secret va redirect URL'ni tekshiring |
| `account_lookup_failed` | akkauntlarni o'qib bo'lmadi yoki id noto'g'ri shaklda | `instagram_basic` ruxsatini tekshiring |
| `no_instagram_account` | akkauntlar ro'yxati bo'sh | Akkauntni tanlang va Instagram Tester qiling |
| `multiple_instagram_accounts` | ro'yxatda 1 tadan ko'p akkaunt | Aynan bittasini tanlang va qaytadan ulang |

### 5. Token muddatlari

| Platforma | Access | Yangilash |
|---|---|---|
| LinkedIn | 60 kun | yo'q — qayta ulash |
| X | ~2 soat | refresh token bilan; har yangilashda YANGI refresh token saqlanishi shart |
| Threads | 60 kun | 24 soatdan keyin, token amal qilayotgan bo'lsa; muddati o'tgan token qayta ulanadi |
| Instagram (Unified Login) | Business Integration System User tokeni. Muddat konfiguratsiyaga bog'liq: standart konfiguratsiyada "Never" (javobda `expires_in` yo'q → saqlanmaydi, kartada "Token muddatsiz", eslatma yo'q); `expires_in` kelsa (masalan 60 kunlik konfiguratsiya) muddat saqlanadi | dasturiy yangilash YO'Q (token boshqaruvi API'si `business_management` + `client_business_id` talab qiladi — qo'llanmaydi): muddatdan 10 kun oldin eslatma, tugagach qayta ulash. Mijoz ilovani portfeldan olib tashlasa yoki akkauntni boshqa portfelga ko'chirsa token ishlamay qoladi → qayta ulang |
| GitHub | 1–366 kun yoki cheksiz | qo'lda |

### 6. Narx va limitlar

X pullik (yuqorida). Qolganlari uchun hujjatlarda to'lov ko'rsatilmagan. Limitlar: LinkedIn a'zo uchun 150 so'rov/kun (UTC; `/rest/posts` uchun UNVERIFIED); Threads 250 post/24 soat; Instagram 100 post/24 soat (hujjat o'zi ziddiyatli: karusel 50); matn: LinkedIn 3000 (UNVERIFIED), X 280 vazn birligi, Threads 500, Instagram 2200 va ≤ 5 hashtag (2026-12-08: 5 tadan ortig'ining `#` belgisi yo'qoladi); GitHub README ≤ 1 MB, secondary limit (80 yaratuvchi so'rov/daq).

### 7. Shartlar (ToS) eslatmasi

LinkedIn API Terms of Use §3.1 (oxirgi tahrir 2022-12-13) taqiqlar ro'yxatida: *"Use the Content or the APIs to automate posting on the LinkedIn Services."* (https://www.linkedin.com/legal/l/api-terms-of-use). Bu bandning o'z profilingizga, o'z roziligingiz bilan post qilishga taalluqliligi hujjatda aniq yozilmagan — talqin UNVERIFIED, mas'uliyat egasida. **Integratsiya faqat egasi yoki uning yordamchisi aniq ishga tushirganda post qiladi; maqola chop etilganda avtomatik emas.** X Automation Rules to'liq matni tekshirilmadi (UNVERIFIED).

### 8. Hujjat manbalari (2026-11-25 da o'qilgan)

- LinkedIn: Posts API (ms.date 2026-05-07, updated 2026-05-13, versiya `li-lms-2026-11` → `Linkedin-Version: 202611`); Images API (2026-06-19 / 2026-06-24); Assets API "Upload the Image" (2023-08-01 / 2026-01-28); little text format (2025-02-25 / 2025-10-16); 3-legged OAuth (2025-11-10 / 2026-05-15); OIDC userinfo (2022-12-14 / 2024-08-08); Share on LinkedIn (2021-02-05 / 2023-12-14) — `learn.microsoft.com/en-us/linkedin/...`
- X: `docs.x.com` — oauth-2-0/user-access-token, posts/creation-of-a-post, posts/delete-post, users/get-my-user, media/upload-media, fundamentals/counting-characters, getting-started/pricing, fundamentals/response-codes-and-errors (sahifalarda sana ko'rsatilmagan).
- Threads: `developers.facebook.com/docs/threads/*` (posts, get-started/long-lived-tokens, troubleshooting, delete-posts) — sana yo'q; **joriy hostlar `threads.com` / `graph.threads.com`**, API prefiksi `/v1.0/`.
- Instagram (Unified Login, 2026-11-26 da o'qilgan, sanasiz): `developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/{get-started, authentication, migration, permissions}`, `.../content-publishing`, `.../facebook-login/facebook-login-for-business`, `developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow`. O'qib bo'lmaganlar (skriptli sahifa, bo'sh qaytdi): `ig-user/media`, `ig-user/content_publishing_limit`, `ig-media` reference sahifalari.
- GitHub: `docs.github.com/en/rest/repos/contents` va boshqalar, REST versiyasi `2026-03-10` (sana yo'q).

### 9. UNVERIFIED jadvali

| # | Platforma | Nima | Kodda |
|---|---|---|---|
| 1 | LinkedIn | `commentary` chegarasi 3000 va sanash birligi (hujjatda raqam yo'q) | `LINKEDIN_COMMENTARY_MAX` |
| 2 | LinkedIn | Article `title`/`description` chegaralari (400/4086 — konservativ) | `LINKEDIN_ARTICLE_*` |
| 3 | LinkedIn | Rasm fayl hajmi chegarasi (faqat < 36 152 320 piksel ma'lum); 8 MB dan oshsa `warn` | `LINKEDIN_IMAGE_WARN_BYTES` |
| 4 | LinkedIn | `w_member_social` token bilan `GET /rest/images` mumkin emas — yuklash holatini so'rab bo'lmaydi | `publish` |
| 5 | LinkedIn | `urn:li:share:` uchun `feed/update/{urn}/` havola shakli (hujjatda `ugcPost` misoli) | `linkedInPostUrl` |
| 6 | LinkedIn | 150 so'rov/kun `/rest/posts` uchun ham amal qiladimi | `LINKEDIN_DAILY_MEMBER_LIMIT` |
| 7 | LinkedIn | ToS §3.1 talqini; self-serve mahsulot narxi | `LINKEDIN_TERMS_CLAUSE` |
| 8 | X | `expires_in` token javobida (yo'q bo'lsa 7200 deb olinadi) | `X_DEFAULT_ACCESS_TTL_S` |
| 9 | X | Refresh token rotatsiyasi va muddati ("until you revoke") | `refresh` |
| 10 | X | 403 dublikat matni, 402 CreditsDepleted shakli (hujjatda yo'q) | `refine` |
| 11 | X | twitter-text vazn diapazonlari (hujjat faqat qoidani aytadi) | `xWeightedLength` |
| 12 | X | Rasm yuklashda `processing_info` uchraydimi; PKCE `S256` tavsiyasi | `publish` |
| 13 | X | Narx sahifasi sanasiz; Automation Rules to'liq matni | `X_PRICE_*` |
| 14 | Threads | Havola belgilari 500 limitga kiradimi | `threadsLength` |
| 15 | Threads | Xato kodlari 32, 613, 100 (hujjatda yo'q); `reply_control` | `graph.ts` |
| 16 | Threads | `permalink` maydoni; eski hostlar (`threads.net`) holati | `publish` |
| 17 | Instagram | `assigned_instagram_accounts` javobining `data[]` shakli (hujjat faqat so'rovni ko'rsatadi); bir nechta akkaunt bo'lsa ulanish RAD ETILADI (`multiple_instagram_accounts`, hech narsa saqlanmaydi); `client_business_id` javob maydoni | `exchangeCode` |
| 18 | Instagram | `permalink` maydoni; havolalar bosilmasligining rasmiy tasdig'i | `publish` |
| 19 | Instagram | 100 vs 50 post/kun ziddiyati; caption sanash birligi; xato kodlari | `INSTAGRAM_POSTS_PER_DAY` |
| 22 | Instagram | Dialog `state`'ni `config_id` bilan ham qaytaradimi (umumiy Facebook Login hujjati: ha; Unified Login sahifasi aytmaydi) | `buildAuthorizationUrl` |
| 23 | Instagram | Kod almashtirishda `redirect_uri`: Unified Login sahifasi ro'yxatda ko'rsatmaydi, qo'lda login hujjati "majburiy" deydi — standart YUBORILADI (`exchangeRedirectUri`) | `exchangeCode` |
| 27 | Instagram | Meta id'lari (akkaunt, konteyner, post) faqat raqam deb olingan (≤ 32) va URL yo'liga qo'yilishidan oldin tekshiriladi; Meta uzun/harfli id qaytarsa ulanish yoki yuborish to'xtaydi (post id'si `media_publish`dan keyin yaroqsiz bo'lsa `outcome_unknown` — qayta urinilmaydi) | `isGraphId` |
| 24 | Instagram | Bekor qilish: `error=access_denied`, `error_reason=user_denied` (qo'lda login hujjati); noto'g'ri `config_id` da Meta xatosi qanday qaytishi (matnda "config" bo'lsa `config_invalid`) | `completeConnect`, `withConfigReason` |
| 25 | Instagram | Token boshqaruvi API'si (yangilash/uzaytirish) ishlatilmaydi; 60 kunlik konfiguratsiyada token tugagach qayta ulash | `INSTAGRAM_TOKEN_POLICY` |
| 26 | Instagram | Caption limiti (2200/30/20), rasm hajmi/nisbati, `permalink`, o'chirishning yo'qligi — yangi hujjatda aytilmagan (eski reference'dan); `content_publishing_limit` endpoint'i mavjud, lekin ishlatilmaydi | `INSTAGRAM_CAPTION_MAX`, `publish` |
| 20 | GitHub | `github-authentication-token-expiration` sarlavhasi; xato tanasi `{message}` shakli | `parseExpiry` |
| 21 | GitHub | sha ziddiyatida 409 yoki 422 (ikkalasi ham qayta o'qishni boshlaydi); base64 `\n` | `publish` |
| 22 | GitHub | `GET /user` fine-grained token uchun; Workflows ruxsati kerak emasligi | `connectWithToken` |
| 23 | LinkedIn | Hashtag'lar oddiy `#Teg` sifatida havolaga aylanishi; escape qilingan URL bosiladigan qolishi | `escapeCommentary` |
| 24 | LinkedIn | Yuklash URL'i `https://www.linkedin.com/dms-uploads/...` (hujjat misoli); haqiqiy URL boshqa bo'lsa PUT rad etiladi | `LINKEDIN_UPLOAD_*` |
| 25 | X | Yangilash javobida refresh token bo'lmasa eskisini saqlash to'g'rimi (hujjat aytmaydi) | `refresh` |
| 26 | Barchasi | Javob hajmi chegarasi 4 MiB (GitHub README ≤ 1 MB base64 bilan sig'adi) | `DEFAULT_MAX_RESPONSE_BYTES` |

---

### 10. Integratsiya (admin panel, scheduler, vositalar) — `DISTRIBUTION_ENABLED`

Bu bo'lim yuqoridagi provider bloklari ulangan holatni tasvirlaydi. **Hammasi `DISTRIBUTION_ENABLED=true` orqasida (standart: o'chiq).** O'chiq bo'lsa: yangi marshrut javob bermaydi (404), scheduler hech narsa qilmaydi, admin panelda "Tarqatish" yorlig'i/tugmasi yo'q, konnektorda yangi vosita yo'q, Telegram avvalgidek ishlaydi. Telegram bu PR'da ko'chirilmagan — kanallar ro'yxatida faqat ko'rsatiladi.

**Avtomatik yuborish YO'Q** (egasi o'zi qo'ymagan bo'lsa). Maqola chop etilganda hech narsa o'zi yuborilmaydi. Tarqatish faqat egasi (panel) yoki uning yordamchisi (vosita) AYNAN shu post va AYNAN shu kanal uchun "Yuborish"/"Rejalashtirish" yoki "Saytga chiqqach" rejasini qo'yganda boshlanadi. LinkedIn API shartlari (§3.1 "automate posting") shuni talab qiladi — UI va hujjatda ko'rinib turadi.

**Redirect URL'lar** (platforma ilovasida AYNAN shuni kiriting; `API_ORIGIN` ostida, barqaror):

| Platforma | Redirect URL |
|---|---|
| LinkedIn | `<API_ORIGIN>/admin/distribution/callback/linkedin` |
| X | `<API_ORIGIN>/admin/distribution/callback/x` |
| Threads | `<API_ORIGIN>/admin/distribution/callback/threads` |
| Instagram | `<API_ORIGIN>/admin/distribution/callback/instagram` |
| GitHub | yo'q (token yopishtiriladi) |

Aniq URL Sozlamalar → Tarqatish yorlig'ida nusxalash tugmasi bilan ko'rinadi. Callback faqat admin sessiyasi bilan ishlaydi; `state` (+ X uchun PKCE) serverda saqlanadi, 10 daqiqa amal qiladi va bir marta ishlatiladi.

**Egasi uchun qadamlar (har platforma):** 1) Platformada ilova yarating (4-bo'lim). 2) Redirect URL'ni kiriting. 3) Sozlamalar → Tarqatish → Client ID/Secret ni saqlang (yoki `DISTRIBUTION_<PLATFORMA>_CLIENT_ID/_SECRET` env; env DB'dan ustun). 4) "Ulash" → platformada ruxsat bering. 5) Postni oching → "Tarqatish" → matn/rasmni ko'ring → "Yuborish". GitHub: README'ga ikki marker qo'shing, fine-grained tokenni yopishtiring (muddatini kalendarga yozing).

**Holatlar:** `draft` (qoralama) · `scheduled` (rejalashtirilgan yoki navbatda; qayta urinish kutayotgan ham shu) · `sending` (fonda yuborilmoqda) · `sent` (yuborilgan, havola bor) · `failed` (xato; odam qayta urinadi) · `needs_checking` (natija noma'lum) · `cancelled` (bekor qilingan yoki platformadan olib tashlangan). Bir post+kanal uchun bitta faol tarqatish (DB indeksi).

**Qayta urinish:** faqat `transient` va `rate_limited` avtomatik: ko'pi bilan 5 urinish; kutish 1 daq → 5 daq → 15 daq → 1 soat (`rate_limited` da platforma bergan vaqt, 1 daq..6 soat oralig'ida). Qisman bajarilgan bosqich (`partial`: LinkedIn rasm URN, X media id, Threads/Instagram konteyner) saqlanadi va qayta urinishda davom ettiriladi. Qolgan xatolar (`auth_expired`, `permission_missing`, `validation_rejected`, `duplicate_content`, `payment_required`) darhol `failed`. `outcome_unknown` HECH QACHON avtomatik qayta urinilmaydi.

**"Tekshirish kerak" qanday hal qilinadi:** platformada postni qidiring, so'ng panelda: (a) chiqqan bo'lsa — post havolasi bilan "Yuborilgan deb belgilash"; (b) chiqmagan bo'lsa — "Platformada yo'q — yopish" yoki dublikat xavfini tasdiqlab "Bilib turib qayta urinish". Yordamchi (vosita) buni hal qila olmaydi. Server `sending` paytida to'xtab qolsa (crash/deploy) ham shu holatga o'tadi.

**Deploy paytida `needs_checking` nimani anglatadi:** ishga tushganda faqat **20 daqiqadan beri `sending`da turgan** (ESKIRGAN) qatorlar `needs_checking`ga o'tkaziladi — xuddi har daqiqalik tick'dagi qoida. Deploy kesishuvida eski jarayon hali yuborishni tugatayotgan bo'lishi mumkin: uning qatoriga tegilmaydi va u natijani (platforma id + havola) o'zi yozadi. Agar qator allaqachon `needs_checking`ga o'tkazilgan bo'lsa-yu eski jarayon keyin muvaffaqiyatli tugatsa, natija baribir yoziladi (faqat tiklash belgisi turgan, o'sha urinishning qatoriga; siz qo'lda hal qilgan qatorga tegilmaydi) va jurnalda `recordedAfterRecovery` belgisi bo'ladi. Yo'nalish xavfsiz: `sending` yoki `needs_checking` qator hech qachon avtomatik qayta yuborilmaydi — ikkinchi post chiqmaydi. O'lgan jarayonning qatori 20 daqiqadan keyin `needs_checking` bo'ladi: platformada tekshiring (yuqoridagi (a)/(b)).

**Kech natijalar va urinishlar:** har bir urinish (claim) o'z belgisiga ega (qatorning `updatedAt`i — yangi ustun/migratsiya yo'q); natija (muvaffaqiyat ham, xato ham) faqat shu belgi hamon o'sha urinishniki bo'lsa yoziladi. Shuning uchun eski urinishning kech natijasi (eski jarayon tiklanishdan keyin ham tirik qolgan, egasi esa bilib turib qayta uringan) YANGI, hali davom etayotgan urinishning ustiga yozilmaydi. Egasi qatorni «platformada yo'q» deb yopib qo'ygan bo'lsa-yu platforma keyin baribir post chop etilganini xabar qilsa — egasining qarori saqlanadi (qator `cancelled` bo'lib qoladi), lekin jurnalga `distribution.late_result` yozuvi (post havolasi bilan) tushadi va egasiga Telegram bildirishnomasi ketadi, shunda platformadagi post jimgina yo'qolmaydi: uni platformada tekshiring.

**Rasm:** standart — muqova, bo'lmasa saytning o'zi yaratgan OG rasmi (`<WEB_ORIGIN>/<slug>/opengraph-image-<hash>`, faqat blogning o'z veb-originidan). Mavjud rasm quvuri bilan JPEG, uzun tomon ≤1440 px, nisbat 4:5–1.91:1 (markazdan kesiladi). LinkedIn/X uchun baytlar; Threads/Instagram uchun blogning o'z media saqlashidagi (R2 yoki `API_ORIGIN/uploads`) OMMAVIY HTTPS JPEG URL — post bo'yicha keshlanadi. Rasm tayyorlanmasa tekshiruvda ko'rinadi (Instagram/LinkedIn maqola kartasi uchun xato, qolganlarida ogohlantirish).

**Token xizmati (har daqiqalik tick):** X va Threads tokenlari muddatidan oldin yangilanadi (yangi akkaunt yuborishdan OLDIN bazaga yoziladi; `refresh_ambiguous` — eski tokenlar saqlanadi, keyingi urinish ham xato bersa "qayta ulash kerak"). LinkedIn (60 kun), Instagram (faqat muddati bor bo'lsa; muddatsiz token eslatma ham, yangilash ham talab qilmaydi) va GitHub tokenlari yangilanmaydi: muddatdan 10 (GitHub 14) kun oldin boshlab admin Telegram chatiga kuniga ko'pi bilan BITTA eslatma, muddat tugaganda bitta "tugadi" xabari va akkaunt "qayta ulash kerak" holatiga o'tadi. Telegram sozlanmagan bo'lsa eslatma yetkazib bo'lmaydi: bu jurnalga yoziladi (`distribution.reminder_undelivered`) va ertasi kuni qayta uriniladi (har daqiqada emas).

**`BETTER_AUTH_SECRET` almashtirilsa:** tokenlar va Client Secret shu kalitdan olingan kalit bilan shifrlangan. Kalit almashgach ular deshifrlanmaydi. Tizim buni **"qayta ulash kerak"** deb ko'rsatadi ("faol" emas): Sozlamalar'da akkaunt "qayta ulash kerak", kanal "tayyor emas" (sabab: "Saqlangan token o'qib bo'lmadi (maxfiy kalit o'zgargan) — qayta ulang"), tekshiruvda xato, yuborish/olib tashlash platformaga **hech qanday so'rovsiz** rad etiladi (bo'sh bearer token hech qachon yuborilmaydi), token xizmati yangilashga urinmaydi va egasiga BITTA Telegram xabari yuboradi. Saqlangan Client Secret o'qilmasa, ilova sozlanmagan hisoblanadi (X, sirsiz ham ishlay oladigan public client bo'lsa-da) va Sozlamalar'da bu ko'rinadi. Tuzatish: Client Secret'ni qaytadan kiriting va akkauntni qayta ulang. (Kalitni almashtirmaslik eng yaxshisi; almashtirsangiz, barcha ulangan akkauntlar qayta ulanadi.)

**Rejalashtirilgan yuborish — akkaunt va matn "muzlatiladi":** rejalashtirishda (va "Yuborish"da) tizim ikki narsani saqlaydi: ko'rsatilgan (render qilingan) matn va akkauntning platformadagi id'si. Yuborish vaqtida (1) **boshqa akkaunt** ulangan bo'lsa (masalan LinkedIn'ga boshqa profil) tarqatish `failed` bo'ladi ("Rejalashtirilgandan keyin bu kanalga BOSHQA akkaunt ulangan…"), yangi akkauntga post chiqmaydi — bekor qilib, qaytadan rejalashtiring; **xuddi shu akkauntni** qayta ulash (token yangilash, uzib-ulash) muammo emas; (2) qo'lda tahrirlanmagan tarqatish ham postning keyingi tahriridan qayta hisoblangan matnni emas, **rejalashtirish paytida oldindan ko'rsatilgan matnni** yuboradi (rejalashtirilgan tarqatishning matnini saqlash uni yangilaydi). GitHub bloki bundan mustasno: u har safar so'nggi postlardan qayta yig'iladi.

**Qayta urinishda qaysi matn yuboriladi:** egasi boshlagan har bir yuborish/rejalashtirish/**qayta urinish** (shu jumladan «hal qilish → bilib turib qayta urinish») aynan o'sha paytda oldindan ko'rishda ko'rinib turgan matnni yuboradi — saqlangan qo'lda tahrir bilan birga. Ya'ni xatodan keyin matnni tahrirlab saqlasangiz yoki postning sarlavhasini o'zgartirsangiz, «Qayta urinish» eski (rejalashtirish paytidagi) matnni emas, hozir ko'ringan matnni yuboradi: tizim qayta urinishda matnni qayta muzlatadi. **Avtomatik** qayta urinish (`transient`/`rate_limited`) bundan mustasno: u allaqachon muzlatilgan matnni saqlaydi, chunki hech kim uni ko'rib tasdiqlamagan. GitHub bloki doim qayta yig'iladi.

**Savatdagi post:** postni savatga olsangiz ham, "Tarqatish" dialogi Postlar → Savat ro'yxatidan ochiladi. Barcha qatorlar faqat ko'rinadi (qoralama, rejalashtirilgan, tekshirish kerak, yuborilgan): rejalashtirilganni «Bekor qilish» mumkin (savatdagi post baribir yuborilmaydi), «tekshirish kerak»ni mavjud usulda hal qilish mumkin («yuborilgan deb belgilash» yoki «platformada yo'q»; qayta urinish yo'q) va yuborilganlar (platforma qo'llasa) platformadan olib tashlanadi; yangi yuborish/rejalashtirish yo'q. Postni savatdan butunlay o'chirsangiz tarqatish yozuvlari ham o'chadi: agar post platformaga yuborilgan bo'lsa, tasdiq oynasida tarmoqlar ro'yxati bilan ogohlantirish chiqadi — o'chirgandan keyin ularni panel orqali platformadan olib tashlab bo'lmaydi (o'chirishning o'zi mumkin bo'lib qoladi). Avval «Tarqatish» orqali olib tashlang. (Konnektorning `purge_post` vositasi bu ogohlantirishni ko'rsatmaydi.)

**Nosozlik (bayroq yoqilganda API ishga tushmasa):** `DISTRIBUTION_ENABLED=true` bo'lganda tarqatish modullari (`routes/admin-distribution`, `mcp/tools/distribution-tools`) ishga tushishda import qilinadi; import yiqilsa API ATAYIN ishga tushmaydi (deploy'dagi health check avtomatik orqaga qaytaradi). Sababni jurnaldan toping: `[distribution] DISTRIBUTION_ENABLED=true, lekin "<modul>" modulini yuklab bo'lmadi: <sabab>` qatori. Shoshilinch tuzatish — `DISTRIBUTION_ENABLED=false` (bu qism umuman yuklanmaydi, sayt avvalgidek ishlaydi).

**Tick xatolari:** har bir tarqatish va har bir akkaunt o'z xatolarini alohida ushlaydi — bitta yozuvdagi baza xatosi qolganlarini to'xtatmaydi.

**Narx va limit:** X pullik (pay-per-use, 6-bo'lim); qolganlari hujjatda pul ko'rsatilmagan. Konnektor orqali ijtimoiy yuborish (yuborish/rejalashtirish/qayta urinish) **o'z chegarasiga** kiradi: `MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY` (standart **5**/kun, har bir ulanish uchun; `0` — chegarasiz) — Telegram kanalining `MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY` (10) chegarasidan alohida. Platformadan olib tashlash — `MCP_WRITE_LIMIT_DESTRUCTIVE_PER_DAY`, matnni saqlash/bekor qilish — tahrir chegarasi. Konnektor uchun alohida ruxsat: **`social:post`** ("Ijtimoiy tarmoqlarga post chiqarish", Chop etish guruhida) — 11-bo'lim.

**Marshrutlar (admin, `/admin/distribution/...`):** `GET|PUT /settings`, `POST /accounts/:provider/connect`, `POST /accounts/github/token`, `DELETE /accounts/:provider`, `GET /callback/:provider`, `GET /channels`, `GET /posts/:postId`, `POST /posts/:postId/:provider/preview`, `PUT .../draft`, `POST .../send`, `POST .../schedule`, `PUT|DELETE .../plan`, `GET /items/:id`, `POST /items/:id/{cancel,retry,resolve,remove}`. Hammasi faqat admin (xodim 403). Hech bir javob/jurnal/vositada token yoki client secret yo'q.

**Haqiqiy hisobda tekshirilgan (2026-11, egasi tasdiqlagan):** LinkedIn, Threads, Instagram va GitHub README ulangan va prod'da haqiqiy post ishlaydi. **Hali haqiqiy akkaunt bilan TEKSHIRILMAGAN:** X (ulanish, post, refresh token rotatsiyasi va `expires_in`); X zanjiri (thread, 5-bosqich) va «saytga chiqqach» nisbiy reja yo'li; 9-bo'limdagi alohida `UNVERIFIED` bandlar (hujjat bo'yicha taxminlar) alohida tekshirilmaguncha shunday qoladi; OG rasm marshrut hash'i prod'da; Telegram eslatma matnlari.

**Oldindan ko'rish (real vaqt, har bir tarmoq uchun).** Tarqatish dialogida chapda tahrirlagich, o'ngda (lg+; kichik ekranda pastda) tarmoqning post ko'rinishi: LinkedIn, X, Threads, Instagram, GitHub README (`apps/web/.../post-editor/social-preview/`). Matn har bir tugma bosilishida mahalliy holatdan chiziladi (serverga so'rovsiz); faqat server hosil qiladigan qismlar (tanlangan rasm, tekshiruv ro'yxati) avvalgidek 500 ms debounce bilan `distributionPreview`dan keladi. URL, #hashtag va @mention bo'yaladi (Instagram'da URL oddiy matn); LinkedIn ~3 qator/210 belgidan, Instagram ~2 qator/125 belgidan keyin "…ko'proq" bilan qisqaradi (bosib ochiladi), X va Threads to'liq. Chegaradan oshgan qism `measureSocialText` bo'yicha topilib qizil bilan belgilanadi (shunda matn doim to'liq ochiladi). Instagram'da rasm yo'q bo'lsa ogohlantirish ko'rsatiladi. Faqat ko'rsatish: yuborish xatti-harakati o'zgarmagan, API va DB tegilmagan.

**Rejalashtirish: "saytga chiqqach N daqiqadan keyin" (Telegram rejasi kabi) va "aniq vaqt".** Ikki rejim, ikkalasi ham faqat egasi qo'ygan reja bo'yicha ishlaydi (chop etilganda hech narsa REJASIZ yuborilmaydi):
- **Aniq vaqt** (avvalgidek): faqat CHOP ETILGAN postda, `schedule` (vaqt ≥30 soniya keyin, ≤1 yil). O'zgarmagan.
- **Saytga chiqqach** (yangi): post hali qoralama / ko'rib chiqishda / rejalashtirilgan bo'lganda ham har bir kanal uchun `0..10080` daqiqa (0 — keyingi daqiqada) qo'yiladi. Saqlash: faol `distributions` qatorida ikkita nullable ustun — `plan_delay_minutes` va `plan_materialized_at` (additiv migratsiya `0022`; holatlar enum'i, mavjud ustunlar o'zgarmagan). Tanlangan versiya mavjud `version_id`da; matn/rasm/rejim qatorning o'z maydonlarida. Reja `draft` qatorda kutadi (tabda binafsha nuqta, Nashr kartasida "LinkedIn · chiqqach 15 daq · kutmoqda").
- **Post chop etilganda** (qo'lda, tasdiqlash, scheduler, Telegram buyrug'i, MCP `publish_post` — hammasi `posts/lifecycle.ts` `executePublish` → `posts/effects.ts` `announcePublished` orqali) har bir reja `status=scheduled`, `scheduled_at = hozir + N daqiqa` ga aylanadi; yuborishni odatdagi har daqiqalik tick bajaradi. Matn SHU paytda olinadi: reja versiyaga bog'langan bo'lsa — versiyaning joriy matni/rasmi/rejimi (versiya ko'rsatilmagan va matn ham berilmagan bo'lsa reja qo'yilganda "asosiy" versiyaga bog'lanadi), aks holda qatorda saqlangan matn yoki standart shablon. Tekshiruv `schedule` bilan BIR XIL (`resolvePlan`: akkaunt, matn uzunligi, rasm, provider tekshiruvlari). O'tmasa qator `failed` (`lastErrorKind=plan_invalid`, sababi dialogda va Nashr kartasida) — hech narsa jim tashlab ketilmaydi. Avval shu kanalga yuborilgan bo'lsa ham `failed` (dublikat).
- **Idempotent:** o'tkazish faqat `draft` + `plan_materialized_at IS NULL` qatorga, shu shart bilan yangilanadi; takroriy chop etish/ikkita parallel chaqiruv ikkinchi marta hech narsa qilmaydi. Chop etish chaqiruvi uzilib qolsa, har daqiqalik tick supurgisi (`materializeDuePlans`) bajaradi. Yuborilgan qator faol emas va rejasi yo'q — qayta chop etish ikkinchi nusxa yubormaydi.
- **Chop etishdan chiqarilganda** (qoralama, arxiv, qayta rejalashtirish): rejadan hosil bo'lgan, hali YUBORILMAGAN `scheduled` (va `plan_invalid` xatosi) qatorlar `draft`ga qaytadi, REJA SAQLANADI; qayta chop etilsa yana bajariladi. `sending`/`sent`/`needs_checking` ga tegilmaydi.
- "Yuborish"/"Rejalashtirish" (aniq vaqt) bosilsa reja olib tashlanadi (ikki marta yuborilmasin). `DELETE .../plan` rejani olib tashlaydi (rejadan hosil bo'lgan, hali ketmagan rejalashtirish ham bekor qilinadi).
- Telegram `posts.channel_plan` o'zgarmagan. Marshrutlar: `PUT|DELETE /posts/:postId/:provider/plan` (`{ delayMinutes, versionId?, text?, imageChoice?, linkMode? }`); Claude: `set_distribution_plan` (`social:post`, ijtimoiy kunlik limit), `clear_distribution_plan`; `list_post_distributions`/`get_distribution_status` da `planDelayMinutes`, `planMaterializedAt`.

**Telegram: aniq vaqt (2-bosqich).** Telegram rejasi endi aniq vaqt ham bo'lishi mumkin: `posts.channel_plan`ga ixtiyoriy `sendAt` (ISO UTC) qo'shiladi, `delayMinutes` bu holda `0` (migratsiya yo'q; ikkalasi bir vaqtda mumkin emas). Yuborishni kechikishli reja bilan BIR XIL ishchi (`runDueChannelSends`) bajaradi — yangi supurgi yo'q; Telegram tekshiruvi reja qo'yilganda ham, yuborish paytida ham ishlaydi. Chop etilgan postga `PUT /admin/posts/:id/channel/schedule` (vaqt kelajakda, ko'pi bilan 365 kun; `channel_send_at = sendAt`), rejalashtirilgan postga reja `POST /schedule`/`PATCH` bilan (vaqt `>=` chop etilish vaqti; chop etilganda saqlanadi), qoralamaga — faqat «Rejalashtirish»da tekshiriladi. Qo'lda chop etish kelajakdagi aniq vaqtli rejani saqlaydi; chop etishdan chiqarish rejani SAQLAYDI (3-bosqich, quyida). Allaqachon yuborilgan yoki hozir yuborilayotgan postga reja qo'yilmaydi (409). `DELETE /channel/schedule` — bekor qilish; `GET /channel/status` — faqat o'qish holati. Claude: `set_channel_plan` (`send_at` yoki `delay_minutes`), `cancel_channel_plan`. Batafsil jadval — pastdagi inglizcha bo'limda.

**Telegram: reja chop etishdan chiqarilganda saqlanadi (3-bosqich).** Telegram rejasi boshqa kanallar (`revertPlansForPost` / `materializePlansForPost`) kabi: chop etishdan chiqarish rejani o'chirmaydi, faqat navbat vaqtini (`channel_send_at`) bekor qiladi; post qayta chiqqanda vaqt HAQIQIY chop etish paytidan qayta hisoblanadi. Har qanday chop etish yo'li (rejalashtirilgan, tasdiqlash, qo'lda, qoralamadan qayta chop etish) `status` bilan BIR yangilanishda `channel_send_at`ni qo'yadi (`lib/posts/publish-plan.ts`), shuning uchun qayta chop etilgan postni `recoverInterruptedChannelSends` darhol yubormaydi. Jadval:

| Holat | Avval | Endi |
|---|---|---|
| Chop etishdan chiqarish (qoralamaga) | reja va `channel_send_at` tozalanardi | reja SAQLANADI, `channel_send_at = NULL` (planned, qoralamada ko'rinadi) |
| Arxivlash | tozalanadi | o'zgarmadi: tozalanadi (deyarli yakuniy holat; qoralamaga qaytarilsa reja qayta qo'yiladi) |
| Qo'lda / tasdiqlash bilan birinchi chop etish, kechikishli reja | reja bekor qilinardi | `channel_send_at = chop etilgan vaqt + kechikish` (boshqa kanallar bilan bir xil) |
| Chop etilgan postni qayta chop etish (chiqarishdan keyin) | — | kechikish yangi chop etish vaqtidan; `attempts` 0 dan |
| Aniq vaqt, kelajakda | qo'lda chop etishda saqlanardi | saqlanadi, `channel_send_at = sendAt` |
| Aniq vaqt, o'tib ketgan | qo'lda — tashlanardi; scheduler — darhol | o'zgarmadi: qo'lda/tasdiqlashda tashlanadi (kutilmagan darhol yuborish yo'q); scheduler — `max(sendAt, now)` |
| Kanalga allaqachon yuborilgan (`channel_sent_at`) | — | har qanday chop etishda reja tozalanadi (qayta yuborilmaydi; "Qayta yuborish" alohida amal) |
| Yuborilayotgan yuborish (reja bor, `channel_send_at` NULL) paytida chiqarish | reja tozalanardi | tegilmaydi: ishchi tugatadi yoki `not_published` bilan to'xtaydi (shunda reja tozalanadi); qayta urinish faqat post hamon chop etilgan bo'lsa navbatga qo'yiladi |
| Qoralama / ko'rib chiqishda postga reja (`PATCH channelPlan`) | 409 | qabul qilinadi (chop etilgach hisoblanadi); chop etilgan/arxivlangan postda 409 |
| `POST /schedule` reja bermasa (masalan Claude `schedule_post`) | reja o'chardi | saqlangan reja qoladi (web aniq `null` yuborsa — o'chadi; saqlangan aniq vaqt yangi chop etishdan oldin qolsa — tashlanadi) |

**Telegram: ruxsat va chop etish natijasi.** Rejani qo'yish/o'zgartirish (`PATCH channelPlan`, `POST /schedule` `channelPlan`, Claude `set_channel_plan`) `channels:send` huquqini talab qiladi (panel/tizim aktyorlari — avvalgidek ruxsat); reja berilmasa yoki `null` (tozalash) — ruxsat shart emas. Chop etishda (qo'lda/tasdiqlash) aktyorda kanal huquqi bo'lmasa reja ISHGA TUSHIRILMAYDI va tozalanadi — chop etilgan postda reja `channel_send_at`siz qolmaydi (faqat haqiqiy claim paytida). `publish` / `approve` javobi, Claude `publish_post` / `approve_post` (va ularning `dry_run`i) `channel` qaytaradi: `{ state: "none" }` | `{ state: "armed", at }` | `{ state: "dropped", reason: "past_time" \| "already_sent" \| "no_permission" \| "invalid" }`. Veb chop etgach shu haqda toast ko'rsatadi. «Kanalga allaqachon yuborilgan» tekshiruvi chop etish tranzaksiyasi ichida o'qiladi; qayta urinish navbati faqat `channel_send_at` hamon NULL bo'lsa yoziladi; chiqarish/arxivlash oxirgi xatoni tozalaydi, qoralamadagi post uchun yangi xato yozilmaydi.

**Telegram: oxirgi yuborish xatosi.** Additiv migratsiya `0024`: `posts.channel_last_error` (matn, ≤500 belgi, bot tokenlari yashiriladi) va `posts.channel_last_error_at`. Ishchi har bir muvaffaqiyatsiz urinishda (oxirgisida ham) yozadi, qo'lda yuborish xatosi (`POST /channel/send`) ham; muvaffaqiyatli yuborishda yoki «reja bekor qilindi»da tozalanadi. Qayta urinishlar soni va admin xabarnomasi o'zgarmagan. `GET /channel/status` → `lastError { message, at }`; Claude `get_post` → `channel.lastError`; panelda holat qatori ostida qizil qator va (kutayotgan narsa yo'q bo'lsa) qizil yorliq nuqtasi.

**Ma'lum cheklovlar (Telegram aniq vaqt).** (1) Reja bor, lekin `channel_send_at` bo'sh (ishchi claim qilgan, jarayon yuborishdan oldin to'xtagan) post keyingi ishga tushirishdagi tiklashgacha (`recoverInterruptedChannelSends`) kutadi. (2) Rejalashtirilgan postning chop etish vaqti keyin o'zgartirilsa, saqlangan `sendAt` tekshirilmaydi: yangi chop etish vaqtidan oldin qolsa, post chiqishi bilan darhol yuboriladi. (3) Qoralamaga qaytarilgan postdagi o'tib ketgan aniq vaqt qo'lda chop etishda tashlanadi (reja yo'qoladi) — uni qayta qo'ying. (4) Chiqarish paytida yuborilayotgan yuborish `not_published` bilan to'xtasa, saqlangan reja ham shu bilan tozalanadi (nodir poyga). (5) Oxirgi xato faqat Telegram uchun va faqat so'nggi urinishni ko'rsatadi (tarix yo'q).


**X zanjiri (thread) — ixtiyoriy, standart bitta tvit.** X kanalida "Zanjir (thread)" yoqilsa (`distributions.x_thread`), matn ketma-ket javob tvitlariga bo'linadi. Sof bo'lgich `splitXThread` (`packages/shared/src/x-thread.ts`) web ko'rinishi va API'da AYNAN bir xil:
- **Ajratgich:** faqat `---` dan iborat satr (atrofida bo'shliq mumkin) — shu yerda yangi tvit boshlanadi. Satr ichidagi `---` yoki `----` ajratgich EMAS. Zanjir o'chiq bo'lsa `---` oddiy matn (ogohlantirish chiqadi).
- **Avtomatik bo'lish:** bo'lak hamon 280 vazn birligidan uzun bo'lsa avval abzats (`\n\n`), keyin gap oxiri (`. ! ? …`), keyin so'z chegarasida bo'linadi (juda qisqa bo'lak chiqmasligi uchun kesish joyi bo'lakning kamida ~35% idan keyin bo'lishi kerak). URL hech qachon bo'linmaydi (23 deb sanaladi); bitta so'z sig'masa — grafema chegarasida (surrogat/emoji bo'linmaydi) kesiladi.
- **Raqamlash (ixtiyoriy, `x_thread_numbering`):** har bir tvit oxiriga ` i/n` qo'shiladi va uning vazni 280ga kiradi (bo'laklar soni ≥10 bo'lsa raqam uzunroq — hisobga olinadi). Bitta tvit bo'lsa raqam qo'shilmaydi.
- **Chegara:** ko'pi bilan 15 tvit (`X_THREAD_MAX_PARTS`); tekshiruvlar ro'yxatida "Zanjir: 3 ta tvit" va oshgan bo'lak ("2-tvit uzunligi"). Zanjir o'chiq bo'lsa avvalgi bitta-tvit 280 chegarasi o'zgarmagan.
- **Saqlash (additiv, migratsiya `0023`):** `distributions.x_thread` va `x_thread_numbering` (boolean, standart `false`) va `distributions.thread_ids` (jsonb, nullable: YUBORILGAN tvit id'lari tartib bilan). Rejim qatorda saqlanadi, nomli versiyada EMAS (versiya = matn; rejim — yuborish parametri). Bo'laklar alohida saqlanmaydi: `rendered_text` (rejalashtirish paytida muzlatilgan matn) + ikki bayroqdan har safar deterministik qayta hisoblanadi.
- **Yuborish:** 1-tvit (rasm bo'lsa faqat unga), keyingilari `reply.in_reply_to_tweet_id` = oldingi tvit id (X API v2 `POST /2/tweets`). **Har bir muvaffaqiyatli tvitdan keyin id `thread_ids`ga darhol yoziladi** (claim belgisi `updated_at`ga tegmasdan). Qayta urinish (avtomatik `transient`/`rate_limited`, `retry`, "bilib turib qayta urinish") `thread_ids` dan keyingi bo'lakdan DAVOM ETADI va oldingi tvitlarni qayta yubormaydi; media qayta yuklanmaydi. Noaniq natija (timeout/5xx, `outcome_unknown`) — `needs_checking` (avtomatik qayta urinilmaydi; yuborilgan id'lar saqlanadi). Id saqlab bo'lmasa ham `needs_checking`. Zanjirning bir qismi platformada bo'lsa matn va rejim MUZLATILADI (yangi matn e'tiborsiz; draft saqlash 409). Tugagach `external_id`/`external_url` = BIRINCHI tvit.
- **Olib tashlash:** "Platformadan olib tashlash" barcha tvitlarni TESKARI tartibda o'chiradi; har o'chirishdan keyin qolgan id'lar saqlanadi (xato bo'lsa qayta urinish faqat qolganlarini o'chiradi; allaqachon yo'q (404) tvit o'tkazib yuboriladi). Faqat `sent` qator uchun; `failed`/`needs_checking` zanjirning yuborilgan qismlarini panel o'chirmaydi — platformada qo'lda o'chiring.
- **Claude:** `preview_distribution`, `save_distribution_text`, `send_distribution`, `schedule_distribution`, `set_distribution_plan` ixtiyoriy `x_thread` / `x_thread_numbering` (faqat `channel=x`) qabul qiladi; preview/dry_run javobida `threadParts` (har bir tvit matni va vazni), `threadPartCount`. Narx: har bir tvit alohida post (URL'li tvit qimmatroq — UNVERIFIED narx jadvali).
- **Haqiqiy akkauntda hali tekshirilmagan:** barcha testlar `fetch`ni mock qiladi. `reply.in_reply_to_tweet_id` shakli X hujjatiga ko'ra; birinchi jonli zanjirni kichik (2 tvit) sinab ko'ring.

**Nomli versiyalar (LinkedIn, X, Threads, Instagram; GitHub'da yo'q).** Har bir post+kanal uchun ko'pi bilan 10 ta nomli matn versiyasi (`distribution_versions`: nom ≤80, matn, rasm tanlovi, LinkedIn uchun havola rejimi) va ulardan bittasi "asosiy" (qisman unique indeks: post+kanal uchun ko'pi bilan bitta). Dialogda matn ustida qator: «Standart» (avtomatik shablon, saqlanmaydi) + versiyalar + «Yangi versiya» (hozirgi matn nusxasi); tanlangan versiyada nomni o'zgartirish, «Asosiy qilish»/olib tashlash va o'chirish; tahrir 800 ms dan keyin o'zi saqlanadi («Saqlanmoqda…»/«Saqlandi»). Dialog tahrirlanadigan qatorda asosiy versiyada ochiladi, asosiy bo'lmasa avvalgidek «Standart». Matn oddiy (formatlashsiz). **Yuborish yo'li o'zgarmagan:** yuboriladigan matn har doim tahrirlagichdagi matn (tekshiruv va limitlar avvalgidek); versiya faqat uni saqlaydi, `send`/`schedule` tanasidagi ixtiyoriy `versionId` esa `distributions.version_id`ga yoziladi (versiya o'chirilsa `NULL`; yuborilgan matn `rendered_text`da qoladi). Migratsiya `0021`: yangi jadval + `distributions.version_id` (additiv); mavjud faol (terminal bo'lmagan) qatorlarning qo'lda matni «1-versiya» (asosiy) bo'lib ko'chiriladi. Marshrutlar: `GET|POST /posts/:postId/:provider/versions`, `PATCH|DELETE /versions/:id`, `POST /versions/:id/primary`, `DELETE /posts/:postId/:provider/primary`; `GET /posts/:postId` javobida `versions` ham bor. Vositalar (`social:post`; o'qish `blog:read`): `list_distribution_versions`, `create_distribution_version`, `update_distribution_version` (ixtiyoriy `expected_version_updated_at`), `delete_distribution_version`, `set_distribution_primary` (`clear=true` — asosiyni olib tashlash).

**Variantlar: presetlar, `options`, tanlov (1-faza).** Har post+kanal uchun tayyor variantlar HAR SAFAR hisoblanadi (saqlanmaydi; post tahrirlansa yangilanadi), AI yo'q: `packages/shared/src/social-variants.ts` (`buildSocialVariant`) sarlavha, excerpt, maqola sarlavhalari, `content_text`ning birinchi xatboshilari va teglardan matn quradi va provayderning O'Z o'lchovida chegaraga sig'diradi (gap oxirida kesadi; X zanjiri `splitXThread` bilan mos). Web va API bir xil funksiyani ishlatadi (API testi tengligini tekshiradi). Telegram bu tizimga kirmaydi (`s/m/l/xl` alohida). GitHub: presetsiz.
- **`options`** (`DistributionOptionsSchema`): `length` (`s|m|l`), `link {include, placement: text|card|attachment|reply|bio|none}`, `hashtags {max 0..30}`, `thread {enabled, numbering}` (X), `media {kind, source, items?, layout?}`. Ruxsat etilgan joylar: `card` — faqat LinkedIn, `attachment` — faqat Threads, `bio` — faqat Instagram (ibora faqat shu tanlanganda qo'shiladi: bio'da blog havolasi borligi tasdiqlanmagan), `reply` hali yo'q. Instagram: hashtag ko'pi bilan 5 (default 5; preflight 5 dan ortig'ini xato deb ko'rsatadi). **1-faza:** `media` faqat `kind` none|image va `source` auto|cover|og; `images`/`video`/`content`/`items`/`layout` API qatlamida «hali qo'llanmaydi» xatosi bilan rad etiladi (2-fazada shu cheklov olib tashlanadi, sxema o'zgarmaydi). `imageChoice` (va LinkedIn `linkMode`, X zanjir bayroqlari) eski maydon sifatida `options`ga sinxronlanadi.
- **Presetlar:** LinkedIn `short-card` (karta + qisqa matn), `medium-text` (~1200, URL matnda), `full-text` (~2800, 3 hashtag); X `short` (sarlavha + havola), `no-link` (havolasiz, arzon), `thread` (5–8 tvit, havola oxirgi tvitda; kontent kam bo'lsa kamroq); Threads `short-link` (TEXT + `link_attachment`), `medium-image` (rasm + URL matnda), `long` (≤500); Instagram `short` (~300), `medium` (~1000), `full` (~2100) — hammasi havola iborasisiz, hashtag ≤5.
- **Manba tartibi (`resolvePlan`):** aniq `presetKey`/`options` → qator (`distributions.options`/`preset_key`) → tanlov (`distribution_choices`) → provayder standarti (eski shablon). `options = NULL` bo'lgan eski qatorlar AYNAN avvalgidek ishlaydi. Aniq matn (`text`) hamma variantdan ustun; `null` — variantsiz standart. Rejalashtirishda `rendered_text` muzlatiladi (o'zgarmagan); qatorga amalda qo'llangan `options`/`preset_key` yoziladi.
- **Tanlov (`distribution_choices`, migratsiya `0025`, additiv):** post+kanal uchun bitta (`kind` `preset|version`, unique `(post_id, provider)`); `distribution_versions.is_primary` o'rnini bosuvchi YAGONA manba — kod ustunni endi o'qimaydi va yozmaydi (ustun keyingi tozalash migratsiyasida olib tashlanadi; mavjud asosiy versiyalar tanlovga ko'chirildi). Versiya o'chirilsa tanlov ham o'chadi (`ON DELETE CASCADE`: «versiya tanlangan, lekin versiya yo'q» holati bo'lmaydi). DTO `isPrimary` tanlovdan hisoblanadi. `setPlan` versiya, matn va variant berilmasa tanlovni ishlatadi (versiya → `version_id`, preset → `preset_key`). Boshqa yangi ustunlar: `distributions.options`, `distributions.preset_key`, `distribution_versions.options`, `distribution_versions.base_preset`.
- **X / Threads:** X `link.include=false` — matnda URL yo'q, URL'li post narxi ogohlantirishi o'rniga arzon narx eslatmasi. Threads: rasm bor bo'lsa `attachment` o'rniga URL matnga qo'shiladi (variantlarda «havola yo'qoladi» bo'shlig'i yopilgan), `link_attachment` faqat matnli postda va faqat joyi `attachment` bo'lsa yuboriladi. Variantsiz (eski) Threads standarti o'zgarmagan.
- **Marshrutlar** (hammasi admin, `DISTRIBUTION_ENABLED` ortida): `GET /posts/:postId/:provider/presets` (presetlar + hisoblangan matn, uzunlik, chegara, tekshiruvlar, `canSend`, joriy tanlov), `PUT|DELETE /posts/:postId/:provider/choice` (`{kind:'preset',presetKey}` | `{kind:'version',versionId}`); `preview`, `draft`, `send`, `schedule`, `plan` va `versions` tanalari ixtiyoriy `presetKey` va `options` qabul qiladi (`null` — variantni olib tashlash); `PATCH /versions/:id` `options`; `GET /posts/:postId` javobida `choices`. Hech narsa avtomatik yuborilmaydi va post yaratilganda reja yaratilmaydi.
- **Claude:** `list_distribution_presets` (o'qish, `blog:read`), `set_distribution_choice`, `clear_distribution_choice` (`social:post`); `preview_distribution`, `save_distribution_text`, `send_distribution`, `schedule_distribution`, `set_distribution_plan`, `create_distribution_version` `preset_key` va `options` qabul qiladi, `update_distribution_version` — `options`; `set_distribution_primary` ichkarida versiya tanlovini yozadi.

### 11. Konnektor (Claude) ruxsati: `social:post`

Ijtimoiy yuborish vositalari (`send_distribution`, `schedule_distribution`, `retry_distribution`, `cancel_distribution`, `save_distribution_text`, `remove_distribution_from_platform`, `create_distribution_version`, `update_distribution_version`, `delete_distribution_version`, `set_distribution_primary`, `set_distribution_plan`, `clear_distribution_plan`, `set_distribution_choice`, `clear_distribution_choice`) endi Telegram'ning `channels:send` ruxsatini **emas**, alohida **`social:post`** ruxsatini talab qiladi (rozilik sahifasida: **Ijtimoiy tarmoqlarga post chiqarish** — LinkedIn, X, Threads, Instagram'da ommaviy post chiqarish va o'chirish). Sabab: faqat o'z Telegram kanalingiz uchun tasdiqlangan ulanish ijtimoiy tarmoqlarda ommaviy post chiqara olmasligi kerak.

- Faqat **`MCP_WRITE_TOOLS_ENABLED=true` VA `DISTRIBUTION_ENABLED=true`** bo'lganda beriladi/e'lon qilinadi. Bayroq o'chiq bo'lsa ruxsat umuman yo'q: rozilik sahifasi, `scopes_supported` va `tools/list` avvalgidek.
- Rozilik sahifasida **hech qachon oldindan belgilanmaydi**; yangi ruxsat bo'lgani uchun avval faqat Telegram'ga rozilik bergan ulanish uni so'rasa, rozilik sahifasi **qayta** chiqadi.
- O'qish vositalari (`list_distribution_channels`, `preview_distribution`, `list_post_distributions`, `get_distribution_status`, `list_distribution_versions`, `list_distribution_presets`) `blog:read` bilan qoladi.
- Yuborish chegarasi: `MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY` (standart 5/kun).
- Mavjud ulanishlar (`channels:send` bilan) ijtimoiy vositalardan foydalana olmaydi: qayta ulang va yangi ruxsatni belgilang.

### 12. Instagram karusel va Reels (2-faza)

Faqat Instagram. Boshqa kanallarda `media.kind` `images`/`video`, `source` `content`, `items` va `layout` «carousel» «hali qo'llanmaydi» xatosi bilan rad etiladi. Hammasi `DISTRIBUTION_ENABLED` orqasida; migratsiya `0026` (`distribution_images.last_used_at`) additiv.

- **Sozlama (`options.media`):** `kind` `images` (karusel, `layout: carousel`) yoki `video` (Reel); presetlar `carousel` va `reel`. Foydalanib bo'lmaydigan preset ro'yxatda sabab bilan ko'rinadi (masalan, postda 2 tadan kam rasm yoki asosiy video yo'q), `canSend=false`.
- **Karusel oqimi:** elementlar berilmasa postdan avtomatik olinadi (muqova, so'ng matn ichidagi rasmlar, hujjat tartibida, 10 tagacha); aniq berilsa `items: [{ url, kind: cover|content }]` — element URL bilan ko'rsatiladi va postdagi rasmlardan biri bo'lishi shart (begona URL rad etiladi). Soni 2..20. Hammasi BIRINCHI element nisbatiga kesiladi (4:5 .. 1.91:1 oralig'iga siqiladi) va JPEG sifatida yuboriladi. Provayder har element uchun child (`image_url`, `is_carousel_item=true`, `alt_text`), so'ng `media_type=CAROUSEL` ota konteyner yaratadi, tayyor bo'lgach `media_publish` qiladi.
- **Reel oqimi:** postning asosiy videosi (`media_type=REELS`, `video_url`, `share_to_feed=true` — doim yoqiq, `cover_url` = video posteri JPEG). Qisqa so'rov (`5 s`, `30 s`, `60 s`); konteyner hali `IN_PROGRESS` bo'lsa yuborish `processing` bo'ladi.
- **Davom ettirish va `processing`:** `processing` xato emas va urinish sanalmaydi: runner 60 soniyadan keyin qayta rejalaydi. Konteyner yaratilganidan (`containerCreatedAt`) 30 daqiqa o'tsa `failed`; qayta urinish o'sha konteynerdan davom etadi (Meta konteynerni 24 soat saqlaydi). `onProgress` har bosqichda `step` va `partial` (`childIds`, `containerId`) ni yozadi (`updatedAt`ga tegmaydi); `media_publish`dan OLDIN `publish` bosqichi yoziladi. Qayta urinishda `containerId` bo'lsa media qaytadan tayyorlanmaydi, `childIds`dagi elementlar qayta yaratilmaydi.
- **To'xtab qolgan yuborish (`recoverInterruptedDistributions`):** bosqich `children`/`container`/`poll` bo'lsa `scheduled` (xavfsiz qayta urinish); `publish` yoki noma'lum bo'lsa `needs_checking` (post chiqqan bo'lishi mumkin — avtomatik qayta urilmaydi). Hech bir yuborish `sending`da ~3 daqiqadan ortiq turmaydi.
- **Rasm keshi:** tayyorlangan rasmlar `distribution_images`da saqlanadi; yangi rasm eskisini o'chirmaydi (karusel o'rtasida o'chib ketmasligi uchun), ishlatilganda `last_used_at` yangilanadi. Scheduler tick'i 48 soat ishlatilmaganlarini o'chiradi.
- **Preflight qoidalari:** karusel — 2..20 element, har biri tayyorlangan (JPEG, hajm, nisbat), xato elementlar alohida ko'rsatiladi. Reel — ommaviy https o'z media URL'i; davomiylik 3 s – 15 daq (xato); hajm ≤ 300 MB (`headStored`, xato); kenglik ≤ 1920 (ogohlantirish); 9:16 emas (masalan 16:9) — faqat ogohlantirish; `video/mp4`; moov boshida (faststart) — yuborishda `probeMp4` bilan ogohlantirish. Hashtag ≤ 5, havola iborasi (bio) standart emas.
- **Claude:** `preview_distribution` Instagram uchun `media` qaytaradi: `items` (tanlangan, URL/tur/o'lcham/xato), `available` (postdagi muqova + matn rasmlari URL, tur, alt bilan — karusel elementini shu URL bo'yicha tanlang) va `video` xulosasi. `options` tavsifi `images`/`video` va elementlarni tushuntiradi. `list_distribution_presets` `carousel`/`reel`ni sabab bilan ko'rsatadi. Yangi marshrut yo'q (`admin-coverage.ts` o'zgarmagan).

**Meta faktlari (2026-12-08, `developers.facebook.com` — Instagram Platform content-publishing va `ig-user/media` reference):**
- Karusel API orqali 20 elementgacha; hammasi birinchi rasm bo'yicha kesiladi (default 1:1); Reels karusel elementi bo'la olmaydi. Manba: https://developers.facebook.com/documentation/instagram-platform/content-publishing , https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
- Reels: `media_type=REELS`, ommaviy `video_url`, `cover_url` (JPEG ≤ 8 MB), `share_to_feed`; MP4/MOV, moov boshida, H.264/HEVC, AAC, 23–60 fps, kenglik ≤ 1920, nisbat 0.01–10:1 (9:16 tavsiya), 3 s – 15 daq, ≤ 300 MB. Manba: o'sha `ig-user/media` sahifasi.
- Konteyner holatlari `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED` (24 soat), `PUBLISHED`; holatni daqiqada bir martadan ko'p so'ramaslik, 5 daqiqagacha. Manba: content-publishing sahifasi.

**UNVERIFIED (2-faza):**
- Video karusel elementi (`media_type=VIDEO`): hujjat misolida bor, enum'da yo'q — karuselda faqat rasm ishlatiladi.
- `share_to_feed` standart qiymati — shu sababdan har doim `true` yuboriladi.
- Kunlik limit: 100 (Rate Limit bo'limi) va 50 (karusel bo'limi) ziddiyati sahifada turibdi; kodda 100. `GET /<IG_ID>/content_publishing_limit` bilan jonli tekshiruv hali yo'q.
- Reel `thumb_offset`, `cover_url` ning `thumb_offset`dan ustunligi, davomiylik/hajm/kenglik chegaralarining amalda qo'llanishi telefonda sinalmagan; `EXPIRED`/`ERROR` holatlarining aniq xato matnlari.

---

## English

### 1. What this is (and is not)

Self-contained building blocks under `apps/api/src/lib/distribution/` to push each article to LinkedIn (personal profile, the priority), X, Threads, Instagram and the GitHub profile README ("latest articles" block). **Merging this PR changes nothing at runtime**: no routes, migrations, UI or required env vars, and no existing file's behaviour is touched. A follow-up PR adds the database tables, account-connection screens, scheduling, admin UI and assistant tools.

Hard rules: no AI model; every request goes only to a hard-coded platform host over HTTPS through an injectable `fetch`; redirects are never followed; tokens and token-bearing response bodies are never logged; tests mock all HTTP.

### 2. The contract in brief

`DistributionProvider` exposes `capabilities`, `limits`, `auth` (authorization URL builder with PKCE where applicable, `exchangeCode`, `refresh`, `connectWithToken` for GitHub, all returning a normalised `ConnectedAccount`; storage is the caller's job), `tokenStatus` (`ok`/`expiring`/`expired`, `canRefresh`, `refreshDue`, `remindAt`), `renderDefaultText`/`measureText` (counted the platform's way), `preflight` (returns the same `ChannelCheck` shape as the Telegram preflight), `publish` and `remove`. Native scheduling is `false` everywhere: scheduling is the caller's job.

Errors are a small taxonomy: `auth_expired`, `permission_missing`, `rate_limited` (with `retryAt`), `validation_rejected`, `duplicate_content`, `payment_required`, `transient` and `outcome_unknown`. **A timeout, dropped connection or 5xx during a create call yields `outcome_unknown`: the post may exist, so the caller must never blindly retry a create.**

### 3. Per channel

LinkedIn: article post with an uploaded thumbnail (Images API) or text + link; delete; 60-day token, no programmatic refresh, reconnect every 60 days (reminder 10 days before, `expiring` at 7). X: text + link, optional single image (`POST /2/media/upload`), delete, refresh-token rotation (always store the new refresh token), URL posts cost far more. Threads: container then publish with `link_attachment`, optional image, delete, 60-day token refreshable after 24 h. Instagram (Unified Login: Facebook Login for Business dialog with `config_id`, `graph.facebook.com`, requests against the Instagram account id, system-user token): single public HTTPS JPEG plus caption, container status polling with a bounded wait, links are not clickable, no delete via API. GitHub: replace only the block between two HTML-comment markers (byte-exact elsewhere), re-read once on a sha conflict, markers created only when asked.

Hardening notes: a 5xx, 408, timeout or body-read timeout on a create call is always `outcome_unknown` and takes precedence over any provider-specific mapping (e.g. a Meta `{error:{code:2}}` returned with HTTP 500). Multi-step failures carry `step` and `partial` (`imageUrn`, `mediaId`, `containerId`) and `PublishInput.resume` lets the caller continue without creating a second image/container. X refresh returns `{account, refreshTokenRotated}`; persist the returned account BEFORE using the new access token; a timeout/5xx during refresh is `refresh_ambiguous` (the token may already have rotated; if the next refresh fails, reconnect). `remove` throws `not_supported` where the platform cannot delete (Instagram, GitHub). All URLs are validated inside `publish` (https, no userinfo/port, no private/loopback/link-local hosts, no whitespace or newlines). LinkedIn hashtags are sent as plain `#Tag`; other reserved characters are escaped (live behaviour UNVERIFIED). GitHub's README block is replaced at the byte level: bytes outside the markers are unchanged, the block uses the file's own line endings, and `latestPosts` is required.

Limits: LinkedIn 150 requests/member/day (UTC; UNVERIFIED for `/rest/posts`); Threads 250 posts/24 h; Instagram 100 API posts/24 h, although the docs contradict themselves (the carousel section says 50), so treat 50 as the safe figure until the first live check; X is pay-per-use with a much higher price for posts containing a URL; text limits: LinkedIn 3000 (UNVERIFIED), X 280 weighted units, Threads 500 (emoji count as UTF-8 bytes), Instagram 2200 characters and at most 5 hashtags (2026-12-08: the `#` of any hashtag past the fifth is lost); GitHub README up to 1 MB plus secondary limits (80 content-creating requests/min).

### 4. Owner checklist

See the Uzbek section 4 for the step-by-step list per platform (developer app, products/permissions, redirect URL placeholder `https://<API_ORIGIN>/distribution/callback/<provider>` to be confirmed by the integration PR, review/payment needs, Instagram: Meta app in a business portfolio with the "Manage messaging & content on Instagram" use case, "API setup with Unified login" configuration (gives the Config ID; permissions `instagram_basic`, `instagram_manage_messages`, `instagram_content_publish`), Redirect URL `https://api.abdusoft.uz/admin/distribution/callback/instagram`, Instagram Tester invitation accepted, then enter Meta App ID / Meta App Secret / Config ID in the card (or `DISTRIBUTION_INSTAGRAM_CLIENT_ID` / `_CLIENT_SECRET` / `_CONFIG_ID`); GitHub fine-grained token with Contents: write on the profile repo only).

### 5. Terms of service

LinkedIn API Terms of Use §3.1 (last revised 2022-12-13) lists: "Use the Content or the APIs to automate posting on the LinkedIn Services." Whether posting to your own profile on your explicit instruction falls under it is not spelled out (UNVERIFIED). The integration will only post when the owner or their assistant explicitly triggers it, never automatically on publish.

### 4b. Instagram connection errors

Reason codes in the callback URL (texts are a fixed client table; unknown codes are ignored): `denied` (cancelled), `login_failed`, `config_invalid`, `exchange_failed`, `account_lookup_failed` (also a non-numeric account id), `no_instagram_account` (empty list), `multiple_instagram_accounts` (more than one account returned: the connection is refused and nothing is stored; select exactly one account in the login dialog/configuration; usernames appear only in the audit entry). The Config ID must be digits only (1-32); a stored non-digit value reads as "not configured". Meta ids (account, container, post) must be digits only (up to 32) before they are put in a URL path; a bad post id after `media_publish` is `outcome_unknown` (the post may exist, never retried).

### 5b. Token lifetimes

| Channel | Lifetime | Renewal |
|---|---|---|
| LinkedIn | 60 days | none — reconnect |
| X | ~2 hours | rotating refresh token |
| Threads | 60 days | refresh after 24 h |
| Instagram (Unified Login) | Business Integration System User token; depends on the configuration — default "Never": no `expires_in` in the response, so nothing is stored, the card says "Token muddatsiz" and no reminder is sent. If `expires_in` is present, the expiry is stored | none (the token management API needs `business_management` and is not used): reminder 10 days before, reconnect after expiry; also reconnect if the client removes the app from the portfolio or moves the account |
| GitHub | 1-366 days or none | manual |

### 6. UNVERIFIED items

See the table in the Uzbek section 9 (Instagram Unified Login items 17, 22-26: `state` echo with `config_id`, `redirect_uri` at code exchange, cancel/wrong-config error shape, no refresh, publishing limits/permalink not in the new docs); each item is also tagged `UNVERIFIED` next to the relevant constant in code.

### 7. Integration (admin panel, scheduler, tools) — `DISTRIBUTION_ENABLED`

Everything below is behind `DISTRIBUTION_ENABLED=true` (default off). Off: no new route answers (404), no scheduler work, no UI entry point, no new connector tool, Telegram unchanged. Telegram is NOT migrated; it is only shown read-only in the channel list.

**Nothing is posted automatically on publish unless the owner set a plan.** A distribution starts only when the owner (panel) or their assistant (tool) explicitly sends, schedules or plans ("after publish") that post to that channel - as the LinkedIn API terms (§3.1, "automate posting") require.

**Redirect URLs** (register exactly these; stable): `<API_ORIGIN>/admin/distribution/callback/{linkedin|x|threads|instagram}`; GitHub has none (pasted token). The settings tab shows them with a copy button. The callback needs the admin session; `state` (+PKCE for X) is stored server-side, expires in 10 minutes and is single-use.

**Owner checklist per platform:** create the app (section 4), register the redirect URL, save Client ID/Secret in Settings → Tarqatish (or `DISTRIBUTION_<PLATFORM>_CLIENT_ID/_CLIENT_SECRET`, env wins), click Connect, then open a post → Tarqatish → review text/image/checks → Send. GitHub: add the two markers to the README and paste a fine-grained token.

**Statuses:** draft, scheduled (also while waiting for an automatic retry), sending, sent, failed, needs_checking, cancelled (also "removed from the platform"). One active distribution per post+channel (partial unique index).

**Retries:** only `transient` and `rate_limited`, automatically: at most 5 attempts, waits 1 min, 5 min, 15 min, 1 h (rate limits: the platform's time clamped to 1 min..6 h). Completed steps (`partial`) are kept and resumed. Other errors fail immediately. `outcome_unknown` is never retried automatically; a crash during `sending` also becomes `needs_checking`.

**What `needs_checking` means after a deploy:** on start only STALE `sending` rows (stuck for 20+ minutes, the same rule as the per-minute tick) become `needs_checking`. During a deploy overlap the old process may still be finishing a send: its fresh row is left alone and it records the result (platform id and URL) itself. If a row was already flipped and the old process then succeeds, the result is still recorded (only on a row that carries the recovery marker, never on one you resolved by hand; the audit entry has `recordedAfterRecovery`). The direction stays safe: a `sending` or `needs_checking` row is never re-sent automatically, so no second post. A dead process's row becomes `needs_checking` after 20 minutes: check the platform.

**Late results and attempts:** every attempt (claim) carries its own marker (the row's `updatedAt`; no new column, no migration) and a result - success or failure - is written only while that marker still belongs to that attempt. A late result of an OLD attempt (the old process survived recovery and the owner retried knowingly) therefore never overwrites a NEW in-flight attempt. If the owner already closed the row as "not posted" and the platform later reports the post as published, the owner's decision stays (the row remains `cancelled`), but an audit entry `distribution.late_result` (with the post URL) is written and the owner gets a Telegram notification, so the post on the platform is not silently lost: check it there.

**Resolving needs_checking:** look for the post on the platform, then in the panel either mark it sent with the post URL, close it as not posted, or retry knowingly (explicit duplicate-risk confirmation). The assistant cannot resolve it.

**Images:** cover, else the site's generated OG image (own web origin only), converted with the existing pipeline (JPEG, long side ≤1440 px, aspect 4:5-1.91:1). Bytes for LinkedIn/X; a public HTTPS JPEG URL on the blog's own media storage for Threads/Instagram, cached per post.

**Token upkeep:** X/Threads tokens are refreshed ahead of expiry (the new account is persisted BEFORE use; `refresh_ambiguous` keeps the old tokens and requires reconnecting if the next attempt also fails). LinkedIn (60 days), Instagram (only when the platform gave an expiry; a token without expiry needs neither refresh nor reminders) and GitHub tokens cannot be refreshed: at most one Telegram reminder per day from 10 (GitHub 14) days before expiry, one message on expiry. When Telegram is not configured the reminder cannot be delivered: that is recorded in the audit log (`distribution.reminder_undelivered`) and retried the next day, not every minute.

**After `BETTER_AUTH_SECRET` changes:** tokens and client secrets are encrypted with a key derived from it and no longer decrypt. They are shown as **reconnect required**, never as active: the account says so in Settings, the channel is not ready (reason "the stored token could not be read (secret key changed) - reconnect"), preflight errors, send/remove are refused with **no outbound request** (an empty bearer token is never sent), token upkeep makes no refresh attempt and sends ONE owner notification. An unreadable stored client secret marks the app as not configured (also for X, which could otherwise run as a public client). Fix: re-enter the client secret and reconnect the account.

**Scheduled sends freeze the account and the text:** at schedule/send time the rendered text and the platform id of the account are stored. At send time (1) if a DIFFERENT account was connected for that channel meanwhile, the distribution fails ("a DIFFERENT account was connected after scheduling...") and nothing is posted to the new account - cancel and schedule again; reconnecting the SAME account is fine; (2) a distribution without hand-edited text posts what the preview showed when it was scheduled, not text regenerated from a later edit of the post (saving the text of a scheduled distribution refreshes it). The GitHub block is excluded (rebuilt from the latest posts each time).

**Scheduling: "N minutes after the site goes live" (like the Telegram plan) and "exact time".** Two modes; both only act on a plan the owner set (nothing is ever sent on publish WITHOUT one):
- **Exact time** (as before): only on a PUBLISHED post, via `schedule` (at least 30 s ahead, at most a year). Unchanged.
- **After publish** (new): per channel, `0..10080` minutes (0 = next minute tick), settable while the post is a draft / in review / scheduled. Storage: two nullable columns on the active `distributions` row, `plan_delay_minutes` and `plan_materialized_at` (additive migration `0022`; no status enum change, no existing column touched). The chosen version lives in the existing `version_id`; text/image/mode in the row's own fields. The plan waits as a `draft` row (violet dot on the tab, "LinkedIn · after 15 min · waiting" on the Publish card).
- **When the post is published** (manual, approve, scheduler, Telegram command, MCP `publish_post` - all through `posts/lifecycle.ts` `executePublish` -> `posts/effects.ts` `announcePublished`) every plan becomes `status=scheduled`, `scheduled_at = now + N minutes`; the normal per-minute tick sends it. The text is taken AT THAT MOMENT: the linked version's current text/image/mode (a plan set with neither a version nor text is bound to the channel's primary version), else the row's saved text or the default template. Validation is the SAME as `schedule` (`resolvePlan`: account, length, image, provider checks). If it fails the row becomes `failed` (`lastErrorKind=plan_invalid`, reason shown in the dialog and the Publish card) - nothing is dropped silently. A channel that already has a sent copy also fails (no duplicate).
- **Idempotent:** the conversion only matches `draft` + `plan_materialized_at IS NULL` and the update carries the same condition, so repeated publishes or two parallel calls do nothing the second time. If the publish-time call is interrupted, the per-minute tick sweeper (`materializeDuePlans`) finishes it. A sent row is no longer active and has no plan, so a republish never sends a second copy.
- **When the post leaves "published"** (draft, archive, reschedule): not-yet-sent items created from a plan (`scheduled`, or failed with `plan_invalid`) go back to `draft` and THE PLAN IS KEPT; republishing runs it again. `sending`/`sent`/`needs_checking` are never touched.
- An exact-time/send-now action replaces the plan (no double send). `DELETE .../plan` removes it (a not-yet-sent scheduled item created from it is cancelled too).
- The Telegram `posts.channel_plan` is unchanged. Routes: `PUT|DELETE /posts/:postId/:provider/plan` (`{ delayMinutes, versionId?, text?, imageChoice?, linkMode? }`); Claude: `set_distribution_plan` (`social:post`, counts toward the daily social limit), `clear_distribution_plan`; `list_post_distributions`/`get_distribution_status` include `planDelayMinutes`, `planMaterializedAt`.

**Which text a retry posts:** every OWNER-initiated send/schedule/**retry** (including resolve → "retry knowingly") posts exactly what the preview shows at that moment, including the saved hand edit. So if you edit and save the text after a failure, or the post title changes, "Retry" posts the text you see now, not the one frozen when it was scheduled: the text is frozen again when the row is re-queued. **Automatic** retries (`transient`/`rate_limited`) are the exception: they keep the already frozen text, since nobody reviewed anything new. The GitHub block is always rebuilt.

**Posts in the trash:** the Tarqatish dialog opens from Posts → Trash. All rows are shown read-only (draft, scheduled, needs checking, sent): a scheduled one can be cancelled (a trashed post is never sent anyway), needs_checking can be resolved the existing way (mark sent / not posted; no retry), and sent ones can be removed from the platform when it supports that; no new send/schedule. Purging the post for good deletes its distribution rows: if it was sent to a platform, the confirm dialog warns in Uzbek and lists the networks - after purging, those posts can no longer be removed from the networks through the panel (the purge itself stays possible). Remove them first via Tarqatish. (The connector's `purge_post` tool does not show this warning.)

**Troubleshooting (API does not start with the flag on):** with `DISTRIBUTION_ENABLED=true` the distribution modules (`routes/admin-distribution`, `mcp/tools/distribution-tools`) are imported at start; if the import throws, the API deliberately does not start (the deploy health check rolls back). Find the cause in the log: the line `[distribution] DISTRIBUTION_ENABLED=true, lekin "<module>" modulini yuklab bo'lmadi: <reason>`. Quick fix: `DISTRIBUTION_ENABLED=false` (this part is not loaded at all and the site behaves as before).

**Tick isolation:** each distribution and each account is handled in its own error handling, so one database error does not stop the rest.

**Limits/costs:** X is pay-per-use. Connector sends (send/schedule/retry) count toward their OWN limit `MCP_WRITE_LIMIT_SOCIAL_SENDS_PER_DAY` (default **5**/day per connection, `0` = unlimited), separate from Telegram's `MCP_WRITE_LIMIT_CHANNEL_SENDS_PER_DAY` (10); removals toward `MCP_WRITE_LIMIT_DESTRUCTIVE_PER_DAY`; saving text and cancelling toward the edit limit.

**Connector permission `social:post`:** the social write tools (`send_distribution`, `schedule_distribution`, `retry_distribution`, `cancel_distribution`, `save_distribution_text`, `remove_distribution_from_platform`) no longer use Telegram's `channels:send`; they require the separate **`social:post`** permission (consent label "Ijtimoiy tarmoqlarga post chiqarish", publishing group). It is only grantable/advertised when BOTH `MCP_WRITE_TOOLS_ENABLED` and `DISTRIBUTION_ENABLED` are on (flag off: consent page, `scopes_supported`, `tools/list` unchanged), never pre-ticked, and asking for it later forces a fresh consent. The four read tools stay on `blog:read`. Existing connections approved with `channels:send` cannot use the social tools until reconnected with the new permission.

**Verified on real accounts (2026-11, confirmed by the owner):** LinkedIn, Threads, Instagram and GitHub README are connected and real posting works in production. **Still not checked against a real account:** X (connection, posting, refresh-token rotation and `expires_in`); X threads (stage 5) and the "after the site goes live" relative plan path; the individual `UNVERIFIED` items in the table stay as they are (doc-based assumptions) until each is checked on its own; the OG image route hash in production; Telegram reminder texts.

**Preview (real time, per network).** In the distribution dialog the editor sits on the left and the network-style post on the right (lg+; below on small screens): LinkedIn, X, Threads, Instagram, GitHub README (`apps/web/.../post-editor/social-preview/`). The text is rendered from local state on every keystroke (no request); only server-derived parts (resolved image, checklist) still come from the debounced (500 ms) `distributionPreview`. URLs, #hashtags and @mentions are styled (URLs stay plain on Instagram); LinkedIn collapses after ~3 lines / 210 chars and Instagram after ~2 lines / 125 chars with a toggleable "...ko'proq", X and Threads show everything. Text past the limit (per `measureSocialText`) is highlighted in red, and the text is then shown in full. Instagram shows a warning when no image is chosen. Display only: sending behaviour, API and DB are unchanged.

**X thread - optional, default is one tweet.** With "Thread" on for the X channel (`distributions.x_thread`) the text is split into a chain of reply tweets. The pure splitter `splitXThread` (`packages/shared/src/x-thread.ts`) is the SAME code in the web preview and the API:
- **Separator:** a line containing only `---` (surrounding blanks allowed) starts a new tweet. An inline `---` or `----` is NOT a separator. With the thread off, `---` is plain text (a warning is shown).
- **Auto-split:** a part still over 280 weighted units is split at a paragraph (`\n\n`), then a sentence end (`. ! ? …`), then a word boundary (a cut must fall after roughly 35% of the part to avoid tiny tweets). A URL is never split (counts as 23); a single over-long word is cut on grapheme boundaries (no surrogate/emoji breakage).
- **Numbering (optional, `x_thread_numbering`):** every tweet ends with ` i/n`, counted in the 280 weight (wider numbers at 10+ parts are accounted for). A single tweet gets no number.
- **Limit:** at most 15 tweets (`X_THREAD_MAX_PARTS`); the checklist shows "Zanjir: 3 ta tvit" and any over-long part ("2-tvit uzunligi"). With the thread off the single-tweet 280 limit is unchanged.
- **Storage (additive, migration `0023`):** `distributions.x_thread` and `x_thread_numbering` (boolean, default `false`) and `distributions.thread_ids` (jsonb, nullable: ids of the tweets ACTUALLY POSTED, in order). The mode lives on the row, not on named versions (a version is text; the mode is a send parameter). Parts are not stored separately: they are recomputed deterministically from `rendered_text` (the text frozen at schedule time) plus the two flags.
- **Sending:** tweet 1 (the image, if any, only on it), then each next tweet with `reply.in_reply_to_tweet_id` = the previous tweet id (X API v2 `POST /2/tweets`). **After every successful tweet its id is written to `thread_ids` immediately** (without touching the `updated_at` claim marker). Any retry (automatic `transient`/`rate_limited`, `retry`, "retry knowingly") RESUMES from the part after `thread_ids` and never re-posts earlier tweets; the media is not uploaded again. An ambiguous result (timeout/5xx, `outcome_unknown`) -> `needs_checking` (never auto-retried; the posted ids are kept). A failed id save also ends in `needs_checking`. Once any part is on the platform the text and mode are FROZEN (new text ignored; saving a draft returns 409). On success `external_id`/`external_url` = the FIRST tweet.
- **Removal:** "Remove from platform" deletes every tweet in REVERSE order, saving the remaining ids after each delete (a failure resumes with only the rest; an already-gone tweet (404) is skipped). `sent` rows only; for `failed`/`needs_checking` the panel does not delete already-posted parts - remove them on X by hand.
- **Claude:** `preview_distribution`, `save_distribution_text`, `send_distribution`, `schedule_distribution`, `set_distribution_plan` accept optional `x_thread` / `x_thread_numbering` (`channel=x` only); preview/dry_run output includes `threadParts` (text and weight per tweet) and `threadPartCount`. Cost: each tweet is a separate post (URL tweets cost more - UNVERIFIED pricing).
- **Not yet checked against a real account:** every test mocks `fetch`. The `reply.in_reply_to_tweet_id` shape follows the X docs; try a small (2-tweet) thread live first.

**Named versions (LinkedIn, X, Threads, Instagram; none for GitHub).** Up to 10 named text versions per post + channel (`distribution_versions`: name <=80, text, image choice, LinkedIn link mode), one of which may be marked "primary" (partial unique index: at most one per post + channel). Above the text the dialog shows a strip: "Standart" (the automatic template, not stored) + the versions + "Yangi versiya" (copies the current text); a selected version can be renamed, marked/unmarked primary and deleted, and edits autosave after 800 ms ("Saqlanmoqda…"/"Saqlandi"). On an editable row the dialog opens on the primary version, otherwise on "Standart" as before. Text stays plain (no formatting). **The send path is unchanged:** what is posted is always the editor text (checks and limits as before); a version only stores it, and the optional `versionId` in the `send`/`schedule` body is merely recorded in `distributions.version_id` (`NULL` when the version is deleted; the posted text stays in `rendered_text`). Migration `0021`: new table + `distributions.version_id` (additive); existing active (non-terminal) rows with a hand-edited text are copied into a primary "1-versiya". Routes: `GET|POST /posts/:postId/:provider/versions`, `PATCH|DELETE /versions/:id`, `POST /versions/:id/primary`, `DELETE /posts/:postId/:provider/primary`; `GET /posts/:postId` now includes `versions`. Tools (`social:post`; read `blog:read`): `list_distribution_versions`, `create_distribution_version`, `update_distribution_version` (optional `expected_version_updated_at`), `delete_distribution_version`, `set_distribution_primary` (`clear=true` removes the primary).

**Telegram tab: one dialog for every channel (web only).** The Telegram tab in the Tarqatish dialog is a real panel with the same layout as the other networks (editor left, sticky preview right). It reuses the Telegram channel-version logic of `ChannelSendDialog` (extracted into the `useChannelSend` hook and the `channel-send-steps` components, so both use the same API calls and rules): version choice with "⭐ Primary" (existing `channel_post_versions` + choice API), the custom-version editor (autosave), a live Telegram preview (`channelPreview`; with no marked version it falls back to the standard preview, 🖼 medium if the post has an image, else 📝 medium), the Telegram limits checklist (`channelPreflight`, re-run on every new preview), the send button (published posts only; explicit click, the existing "send again" confirm; unsaved editor changes are flushed first) and the plan. `ChannelSendDialog` still serves its other entry points (staff suggest mode, prepare mode, posts-list row actions). Only when the post editor passes the optional `telegram` prop; otherwise the old read-only text stays.

**Plan picker.** `DelayPlanPicker` (`post-editor/delay-plan-picker.tsx`, pure model in `lib/distribution-plan.ts`) is the single "after the site goes live" control: presets Darhol/15 daq/1 soat/3 soat/1 kun (`DISTRIBUTION_PLAN_PRESETS`) + custom minutes clamped to 0..10080. It is used by every network panel and by the Telegram panel. The picker takes an OPTIONAL `absolute` prop that adds the "Saytga chiqqach | Aniq vaqt" toggle (datetime-local, local time -> ISO UTC like the other channels); the Telegram panel turns it on, other callers keep the relative-only picker. The Telegram plan lives in `posts.channel_plan` and is held in the editor and saved with "Schedule" (autosaved once the post is scheduled); its Telegram-limits validation (`channelPreflight` for the plan, blocking "Schedule" on errors) and the site/channel time preview (`channelPlanSummary`) are unchanged. In post settings the plan block is replaced by a one-line summary + "Tarqatishda sozlash" (opens the dialog on the Telegram tab; the validation watcher stays mounted there). With `DISTRIBUTION_ENABLED` off there is no dialog, so the old plan block stays in the settings.

**Telegram exact time (stage 2).** The Telegram plan can be an absolute send time. Model (no migration): `posts.channel_plan` gets an optional `sendAt` (ISO UTC) and `delayMinutes` is `0` (the two are mutually exclusive; the schema refuses both). The sending is done by the SAME worker as the delay plan (`runDueChannelSends`: atomic claim by nulling `channel_send_at`, 5 attempts, boot recovery, `already_sent` idempotency) - there is no new sweeper. The Telegram preflight runs when the plan is set AND again at send time.

| Situation | Behaviour |
|---|---|
| Published post, `PUT /admin/posts/:id/channel/schedule` `{ sendAt, mode+variant \| versionId \| useChoice }` | `sendAt` must be in the future and at most 365 days ahead; sets `channel_send_at = sendAt` and `channel_plan.sendAt`. No selection = the marked version at send time (`useChoice`). Replaces an earlier plan |
| Scheduled post (`POST /schedule` body or `PATCH` `channelPlan`) | `sendAt` must be in the future, `>=` the scheduled publish time, at most 1 year ahead. Stored only in `channel_plan` (`channel_send_at` stays NULL). On scheduled publish `channel_send_at = max(sendAt, now)` (a late scheduler sends right away) and the plan is kept - no delay maths |
| Draft / in review | `PUT /channel/schedule` -> 409 (a published-post action). A plan is stored with `PATCH channelPlan` (autosave) or `POST /schedule`; it is armed when the post goes live |
| Any publish (manual, approve, scheduler, re-publish after unpublish) | See "Plan survives unpublish" below: every plan is re-armed at publish time (delay = actual publish time + delay) |
| Unpublish / archive | Unpublish KEEPS the plan (queued time removed); archive clears it (stage 3, below) |
| Post already sent to the channel (`telegram_refs.channel_sent_at`) | `PUT` -> 409. Re-sending stays the explicit "Qayta yuborish" action (no double send) |
| Send currently running (plan present, `channel_send_at` NULL on a published post) | `PUT` and `DELETE` -> 409 |
| `DELETE /channel/schedule` | Clears `channel_plan` and `channel_send_at` (delay or absolute); nothing is sent or deleted |
| `GET /admin/posts/:id/channel/status` | Read-only `{ state: none \| planned \| sending \| sent, plan: { kind: delay \| at }, sendAt, sentAt, messageIds, attempts, lastError: { message, at } \| null }` from `posts` + `telegram_refs`; not gated by `DISTRIBUTION_ENABLED` (the dialog that shows it only exists with the flag on). A kept plan on an unpublished post reads as `planned` |

Claude: `set_channel_plan` takes `send_at` OR `delay_minutes` (exactly one); `send_at` works on scheduled and published posts, `cancel_channel_plan` on both. Both stay `channels:send` (public action later).

**Known limitations (Telegram exact time).** (1) A post with a plan but an empty `channel_send_at` (the worker claimed it and the process stopped before sending) waits until the next boot recovery (`recoverInterruptedChannelSends`). (2) If a scheduled post's publish time is changed later, the stored `sendAt` is not re-validated: if it ends up before the new publish time, it is sent right after the post goes live.

**Plan survives unpublish (stage 3).** The Telegram plan now behaves like the other channels (`revertPlansForPost` / `materializePlansForPost`): unpublish keeps `channel_plan` and only nulls `channel_send_at`; every publish path computes the new `channel_send_at` in the SAME update as the status change (`lib/posts/publish-plan.ts`), so `recoverInterruptedChannelSends` (it only looks at `status = 'published'`) can never fire a kept plan on an unpublished post or a freshly re-published one.

| Situation | Before | Now |
|---|---|---|
| Unpublish (to draft) | plan and `channel_send_at` cleared | plan KEPT, `channel_send_at = NULL` (shows as planned on the draft) |
| Archive | cleared | unchanged: cleared (terminal-ish; the plan is re-entered after unarchiving) |
| First manual / approve publish with a delay plan | plan dropped | `channel_send_at = publish time + delay` (same as the other channels) |
| Re-publish after unpublish | n/a | delay measured from the new publish time; `attempts` reset to 0 |
| Absolute plan, in the future | kept on manual publish | kept, `channel_send_at = sendAt` |
| Absolute plan, in the past | manual: dropped; scheduler: sent at once | unchanged: manual/approve drop it (no surprise immediate send); scheduler `max(sendAt, now)` |
| Already sent (`channel_sent_at`) | n/a | any publish clears the plan (no second send; "Qayta yuborish" stays explicit) |
| Unpublish while a send is in flight (plan present, `channel_send_at` NULL) | plan cleared | untouched: the worker finishes, or stops with `not_published` (which clears the plan); a retry is queued only while the post is still published |
| `PATCH channelPlan` on a draft / in-review post | 409 | accepted (stored, armed on publish); 409 on published / archived |
| `POST /schedule` without a plan (e.g. Claude `schedule_post`) | plan wiped | saved plan kept (explicit `null` from the web still clears; a saved `sendAt` earlier than the new publish time is dropped) |

**Permission and publish result (stage 3).** Setting or changing a plan (`PATCH channelPlan`, `POST /schedule` with `channelPlan`, Claude `set_channel_plan`) needs `channels:send` (panel/system actors are allowed as before); omitting the plan or sending `null` (clear) needs nothing. If the publishing actor lacks channel rights (manual publish or approve) the plan is NOT armed and is cleared, so a published post never keeps a plan with a NULL `channel_send_at` (except during a real claim). The `publish` / `approve` responses and Claude `publish_post` / `approve_post` (including `dry_run`) return `channel`: `{ state: "none" }` | `{ state: "armed", at }` | `{ state: "dropped", reason: "past_time" | "already_sent" | "no_permission" | "invalid" }`; the web shows a toast. The already-sent check is read inside the publish transaction; the retry requeue only writes when `channel_send_at` is still NULL; unpublish and archive clear the last error and a failure for a post that is no longer published is not recorded.

**Last send error (stage 3).** Additive migration `0024`: `posts.channel_last_error` (text, max 500 chars, bot tokens redacted) and `posts.channel_last_error_at`. The worker writes it on every failed attempt (including the final give-up) and a failed manual `POST /channel/send` does too; a successful send or cancelling the plan clears it. Retry counts and the admin chat notification are unchanged. `GET /channel/status` returns `lastError { message, at }`, Claude `get_post` returns `channel.lastError`, the panel shows a red line under the status line and a red tab dot when the last attempt failed and nothing is pending.

**Known limitations (stage 3).** (1) A past absolute `sendAt` on a draft is dropped by a manual publish (re-enter it). (2) If unpublish hits a running send which then stops with `not_published`, the kept plan is cleared with it (rare race). (3) The last error shows only the latest attempt (no history), for Telegram only.


No API, DB or Claude-tool changes.

**Variants: presets, `options`, choice (phase 1).** For every post + channel the server computes ready-made variants on each call (never stored, no AI): `packages/shared/src/social-variants.ts` builds the text deterministically from the title, excerpt, article headings, the first paragraphs of `content_text` and the tags, and fits it to the provider's own limit (cut at a sentence boundary; X threads use `splitXThread`). Web and API share the function. Telegram keeps its own `s/m/l/xl` system; GitHub has no presets. Presets: LinkedIn `short-card` / `medium-text` / `full-text`; X `short` / `no-link` / `thread`; Threads `short-link` / `medium-image` / `long`; Instagram `short` / `medium` / `full` (no link phrase, at most 5 hashtags). Instagram's hashtag cap is now 5 (default 5, preflight errors above 5). `options` = `{length, link{include, placement}, hashtags{max}, thread?, media{kind, source, items?, layout?}}`; placement `card` is LinkedIn-only, `attachment` Threads-only, `bio` Instagram-only (the phrase is added only when chosen), `reply` is not supported yet. Phase 1 accepts only `media.kind` none|image with source auto|cover|og; the rest is refused with a "not supported yet" error at the API layer (the schema is final). Source order in `resolvePlan`: explicit `presetKey`/`options` -> row -> choice -> provider default; rows with `options = NULL` behave exactly as before, and `rendered_text` freezing is unchanged. The choice (`distribution_choices`, migration `0025`, additive; unique per post + channel; kind `preset` or `version`) is the single source that replaces `distribution_versions.is_primary` (the column is kept but no longer read or written; deleting the chosen version deletes the choice via `ON DELETE CASCADE`); `setPlan` with no version, text or variant uses the choice. X `link.include=false` drops the URL (cheap post); Threads puts the URL in the text when an image is attached. Routes: `GET .../presets`, `PUT|DELETE .../choice`, and optional `presetKey` / `options` on preview, draft, send, schedule, plan and versions. Claude tools: `list_distribution_presets`, `set_distribution_choice`, `clear_distribution_choice`, plus `preset_key` / `options` on the existing preview/save/send/schedule/plan/version tools. Nothing is sent automatically and no plan is created when a post is created.
