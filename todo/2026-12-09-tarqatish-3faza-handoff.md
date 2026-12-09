# Tarqatish 3-faza (Threads): handoff va qolgan ishlar (2026-12-09)

Keyingi sessiya shu fayldan boshlaydi. Egasi: "keyingi hafta davom ettiramiz".

## Avval o'qiladi (repodan tashqari, `C:/Users/VICTUS/Downloads/`)
1. `abdusoft-blog-tarqatish-3faza-reja-2026-12-09.md`: 3-faza rejasi (Meta faktlari, kod tahlili, bosqichlar).
2. `abdusoft-blog-tarqatish-qarorlar-2026-12-08.md`: muzlatilgan qarorlar, oxirgi bo'lim "3-faza (Threads) qarorlari".
3. `abdusoft-blog-tarqatish-reja-2026-12-08.md`: umumiy reja (4- va 5-faza).

## Holat
- Branch `feature/threads-media` (origin/main 3df6335 dan), PR #49 ochiq, MERGE QILINMAGAN.
- 6 ta bosqich commit qilingan:

  | Commit | Bosqich |
  |---|---|
  | 5658396 | shared |
  | e4ec959 | API yadrosi |
  | 4928fd6 | Threads provayderi |
  | 67a7793 | runner |
  | 71ec283 | MCP va hujjat |
  | e69fb41 | admin UI |

- Lokal tekshiruv: shared 421/421, API `src/lib/distribution` 456/456, admin-distribution + MCP 120/120, web 379/379, typecheck va lint toza.
- CI: "Deploy scripts" yashil; "Typecheck, lint, test, build" 2026-12-09 kechqurun hali ishlayotgan edi. Natijani `gh pr checks 49` bilan ko'ring.
- Migratsiya yo'q. Jonli yuborish bo'lmagan, hamma provayder testlari mock.
- PR #48 (3df6335) merge qilingan, lekin DEPLOY QILINMAGAN. U PR #49 bilan birga deploy qilinadi.

## Qolgan ishlar (tartib bilan)

### 1. Opus review topilmalarini tuzatish (PR #49 merge'dan OLDIN, majburiy)
Opus review xulosasi: "tuzatishdan keyin chiqarsa bo'ladi". Instagram va X'da regressiya yo'q. 1-topilma kodda tasdiqlangan. Tuzatish agenti boshlanib to'xtatildi va hech bir faylga tegmadi.

1. **HIGH: 500 birlikdan uzun har qanday zanjir yuborilmaydi.**
   - Joy: `apps/api/src/lib/distribution/providers/threads.ts:508-511`.
   - Sabab: `preflight` `textCheck`ni `input.text` bo'yicha qiladi. Bu qismlar `---` bilan birlashgan to'liq muzlatilgan matn.
   - Oqibat: `canSend=false`, runner ham rad etadi (runner.ts:258). Testlar faqat qisqa matn ishlatgani uchun buni ushlamagan.
   - Tuzatish: `threadsParts` bo'lsa, har qism (0-qism ham) 500 ga alohida tekshiriladi. Umumiy `text.length` tekshiruvi `parts[0].text`ni oladi.
   - prepare.ts dagi umumiy uzunlik yoki kesish (290-296 atrofi) ham zanjirni hisobga olsin, X zanjiri qanday chetlab o'tishiga qarang.
   - Test: uzun postda haqiqiy `chain` preseti, natija `canSend === true`.
2. **MEDIUM: 11 qism havola javobisiz ham o'tadi.**
   - Joy: threads.ts:519.
   - Tuzatish: +1 faqat oxirgi qism `reply` havola qismi bo'lsa ruxsat etiladi. Buning uchun `PreflightInput.replyLinkPart?` bayrog'i prepare.ts da qo'yiladi.
   - Test: 11 qism `attachment` bilan → xato; 10 qism + reply → ok.
3. **MEDIUM: kam holatda bitta qism ikki marta chiqishi mumkin.**
   - Joy: threads.ts:433-437.
   - Ssenariy: qism chiqqach `thread.onProgress` yiqiladi. Xato `outcome_unknown`, lekin `partial`siz. Runner `finishFailed` eski partial'ni qoldiradi, `step=publish` turadi. Egasi qayta urinsa `resume` yo'q, threads.ts:336 dagi himoya o'tkazib yuboriladi va yangi konteyner yaratiladi.
   - Tuzatish:
     - (a) chiqqan qism partial'i xatoga qo'shiladi;
     - (b) birinchi chiqmagan qismda `resumeStep === "publish"` bo'lsa va ishlatsa bo'ladigan resume bo'lmasa, `outcome_unknown` qaytariladi.
   - Test: ssenariy takrorlanadi va o'sha qism uchun ikkinchi konteyner yaratilmasligi tekshiriladi.
4. **LOW: 0-qism havolalari butun zanjir matni bo'yicha sanaladi.**
   - Joy: threads.ts:527.
   - Tuzatish: har qism uchun `pt.text`.
5. **LOW: eski Threads qatorida haqiqiy sabab o'rniga noto'g'ri xabar chiqadi.**
   - Joy: runner.ts:249-262.
   - Sabab: partial'da `containerId` bor, `containerCreatedAt` yo'q. Tekshiruv xatosida qator "hold" yo'liga tushadi va xabar "konteyner 30 daqiqada tayyor bo'lmadi" bo'ladi (NaN sana). TEXT zanjir qismlari ham 30 daqiqagacha `processing`da aylanishi mumkin.
   - Tuzatish: Threads uchun hold faqat `partial.contentKey` bo'lsa va konteyner media (karusel yoki video) bo'lsa qilinadi. Instagram xatti-harakati o'zgarmaydi.
6. **Faqat hujjatga (docs/distribution.md):**
   - Bu deploy'dan oldin options bilan saqlangan qatorlar (1-faza presetlari) endi zanjir yo'lidan yuradi. Eski partial bilan `step=publish`da qolgan qator qayta urinishda `outcome_unknown` bo'ladi. Bu xavfsiz.
   - Javob ruxsati tekshiruvi ulanishda saqlangan scope ro'yxatiga ishonadi, Meta haqiqatda bergan ruxsatlarga emas (UNVERIFIED jadvaliga). Egasi `threads_manage_replies`ni rad etsa: 0-qism chiqadi, javob yiqiladi, ikki marta chiqish yo'q.

Ish tartibi: bitta sonnet agent (1–5 + hujjat), keyin bosh sessiya testlarni o'zi yurgizadi. Buyruqlar:
- `pnpm exec vitest run src/lib/distribution admin-distribution distribution-tools --no-file-parallelism` (apps/api, bazaviy 576);
- `types.ts` o'zgarsa, web'da `pnpm typecheck`.

### 2. Merge va deploy
- CI yashil bo'lsa PR #49 merge qilinadi.
- Deploy usuli:
  1. Egasi repo'ni public qiladi (`gh repo edit` Claude'ning auto-mode'ida to'siladi).
  2. Claude `workflow_dispatch` qiladi.
  3. Claude repo'ni qayta private qiladi.
- Shu deploy'da PR #48 ham chiqadi.
- MCP vositalari o'zgardi: deploy'dan keyin egasi `/mcp` reconnect qiladi.

### 3. Deploy'dan keyin
- Egasi Meta ilovasida `threads_manage_replies`ni yoqadi va Threads akkauntini qayta ulaydi.
- MCP jonli tekshiruvi faqat preview bilan, hech narsa yuborilmaydi:
  - Threads presetlari `carousel`, `video`, `chain`;
  - `threadsParts` va `topicTag`;
  - `dist.scope.replies` qayta ulanishdan oldin va keyin.
- Admin panelni egasi ko'z bilan tekshiradi:
  - 2-faza: Instagram karusel va Reel.
  - 3-faza:
    - "Mavzu tegi" belgisi;
    - "Video" yorlig'i;
    - karusel tasmasi;
    - zanjir ro'yxati;
    - "Javob postida".
  - X zanjiri va Reel yorlig'i regressiyasi.
- Threads'ga JONLI yuborish faqat egasi aniq so'rasa. Birinchi jonli sinovda tekshiriladigan UNVERIFIED'lar:
  - javobda `link_attachment` ishlaydimi;
  - javoblar 250 limitiga kiradimi.

### 4. Keyingi ishlar (3-faza yopilgach)
1. `is_primary` olib tashlash (migratsiya 0027): 2-faza barqaror bo'lgach, kichik PR.
2. Dependabot: 6 ta ochiq PR. #12 va #39 Actions, #17 zod, #41 va #42 eslint 10, #43 typescript 7. Katta versiyalar alohida ko'riladi.
3. 4-faza: X va LinkedIn media, birinchi izohda havola. Katta ish, 2 ta PR.
4. 5-faza (ixtiyoriy): Telegram video va havola tugmasi.

## Ruxsatlar
- 2026-12-09 sessiyasidagi "commit, push, deploy va test uchun so'ramasdan" ruxsati FAQAT o'sha sessiya uchun edi. Yangi sessiyada qayta so'raladi.
- Commit formati `feature|bugfix|chore: AB - ...`, attribution trailer'siz.
- Rebase va tarixni qayta yozish yo'q.

## Muhit eslatmalari
- `main` himoyalangan: branch, PR, CI.
- Working copy `core.autocrlf=true`: fayllar diskda aralash LF/CRLF. Tahrirda faylning mavjud oxiri saqlanadi.
- MCP testlari `apps/api/src/lib/mcp/` ichida (`tools/` emas). API testlari `--no-file-parallelism` bilan yurgiziladi.
- Video testlari faqat Windows'da yiqiladi; hakam GitHub CI (~20–30 daqiqa).
- shared `dist` eskirgan bo'lsa: `pnpm --filter ./packages/shared build`.
- Resource broker: `bash C:/Users/VICTUS/tools/broker/broker.sh status`.
