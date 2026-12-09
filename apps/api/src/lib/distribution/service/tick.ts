import { and, inArray, lt, notInArray } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { distributionImages, distributionOauthStates, distributions } from "../../../db/schema.js";
import { deleteStoredFile } from "../../media/store.js";
import { runTokenReminders, runTokenRefreshes } from "./accounts.js";
import { distNow } from "./env.js";
import { materializeDuePlans } from "./plans.js";
import { recoverInterruptedDistributions, runDueDistributions } from "./runner.js";

/**
 * Ishga tushganda: oldingi jarayondan qolgan `sending` yozuvlari "tekshirish kerak" bo'ladi (qayta urinilmaydi) — lekin faqat
 * ESKIRGANLARI (`STALE_SENDING_MS`). Deploy kesishuvida eski jarayon hali yuborishni tugatayotgan bo'lishi mumkin: yangi qatorga
 * tegilmaydi (o'zi natijani yozadi); o'lgan jarayonning qatori keyingi tick'larda eskirganda baribir "tekshirish kerak"ga o'tadi.
 */
export async function recoverDistributionsOnStart(): Promise<void> {
  const n = await recoverInterruptedDistributions(distNow(), false);
  if (n > 0) console.log(`Uzilib qolgan tarqatishlar «tekshirish kerak»ga o'tkazildi: ${n}`);
}

/** Ommaviy rasm keshi (Instagram karusel/Reel): shuncha vaqt ishlatilmagan qatorlar o'chiriladi. */
export const IMAGE_CACHE_TTL_MS = 48 * 3_600_000;

/**
 * `last_used_at` 48 soatdan eski va faol (`scheduled`/`sending`) tarqatishi bo'lmagan postning rasm keshi: qator va saqlangan fayl o'chiriladi.
 * Avval qator o'chiriladi, keyin fayl: fayl o'chmay qolsa bu faqat yetim fayl (hech narsa unga ishora qilmaydi). Qaytadi: o'chirilgan qatorlar soni.
 */
export async function cleanupDistributionImages(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - IMAGE_CACHE_TTL_MS);
  const active = db.select({ id: distributions.postId }).from(distributions).where(inArray(distributions.status, ["scheduled", "sending"]));
  const rows = await db
    .delete(distributionImages)
    .where(and(lt(distributionImages.lastUsedAt, cutoff), notInArray(distributionImages.postId, active)))
    .returning();
  for (const { storageKey } of rows) await deleteStoredFile(storageKey).catch((error: unknown) => console.error("Rasm keshi faylini o'chirib bo'lmadi:", error instanceof Error ? error.message : "noma'lum"));
  return rows.length;
}

export interface TickResult {
  recovered: number;
  refreshed: number;
  reminders: number;
  ran: number;
  planned: number;
  imagesCleaned: number;
}

/** Har daqiqa: tiklash, token yangilash, eslatmalar, vaqti kelgan yuborishlar. Har biri alohida try/catch. */
export async function runDistributionTick(now: Date = distNow()): Promise<TickResult> {
  const out: TickResult = { recovered: 0, refreshed: 0, reminders: 0, ran: 0, planned: 0, imagesCleaned: 0 };
  const guard = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (error: unknown) {
      console.error(`Tarqatish tick xatosi (${label}):`, error instanceof Error ? error.message : "noma'lum");
    }
  };
  await guard("recover", async () => void (out.recovered = await recoverInterruptedDistributions(now)));
  await guard("states", async () => void (await db.delete(distributionOauthStates).where(lt(distributionOauthStates.expiresAt, now))));
  await guard("refresh", async () => void (out.refreshed = await runTokenRefreshes(now)));
  await guard("reminders", async () => void (out.reminders = await runTokenReminders(now)));
  await guard("plans", async () => void (out.planned = await materializeDuePlans(now)));
  await guard("images", async () => void (out.imagesCleaned = await cleanupDistributionImages(now)));
  await guard("send", async () => void (out.ran = await runDueDistributions(now)));
  return out;
}
