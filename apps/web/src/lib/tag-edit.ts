import { slugify } from "@blog/shared";

/**
 * Teglarni inline tahrirlash: API (`updateTag`) slug'ni `slugify` bilan tozalaydi va bo'sh qolsa rad etadi —
 * mijoz shu qoidani PATCH'dan oldin takrorlaydi.
 */
export type TagFieldResult = { ok: true; value: string } | { ok: false; message: string };

export function validateTagName(raw: string): TagFieldResult {
  const value = raw.trim();
  if (!value) return { ok: false, message: "Teg nomi bo'sh bo'lishi mumkin emas" };
  return { ok: true, value };
}

/** Qaytgan `value` — API saqlaydigan (tozalangan) slug. */
export function validateTagSlug(raw: string): TagFieldResult {
  const value = slugify(raw);
  if (!value) return { ok: false, message: "Slug faqat lotin harflari, raqamlar va chiziqchadan iborat bo'lishi kerak" };
  return { ok: true, value };
}
