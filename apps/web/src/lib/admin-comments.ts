import type { AdminCommentCounts, AdminCommentItem } from "@blog/shared";

export type CommentStatus = AdminCommentItem["status"];
export type StatusTab = "all" | CommentStatus;
/** `PATCH /admin/comments/:id` qabul qiladigan statuslar (pending'ga qaytarib bo'lmaydi). */
export type WritableStatus = "visible" | "hidden" | "deleted";

export const STATUS_LABEL: Record<CommentStatus, string> = {
  visible: "Ko'rinadigan",
  pending: "Kutilmoqda",
  hidden: "Yashirilgan",
  deleted: "O'chirilgan",
};

export const EMPTY_TEXT: Record<StatusTab, string> = {
  all: "Hali fikrlar yo'q.",
  pending: "Tasdiq kutayotgan fikrlar yo'q.",
  visible: "Ko'rinadigan fikrlar yo'q.",
  hidden: "Yashirilgan fikrlar yo'q.",
  deleted: "O'chirilgan fikrlar yo'q.",
};

export type PrimaryAction =
  | { kind: "status"; id: "approve" | "hide" | "show" | "restore"; label: string; to: WritableStatus; primary?: boolean }
  | { kind: "reply"; label: string };

/** Karta ostidagi ko'rinadigan asosiy tugmalar — status (va manba) bo'yicha. */
export function primaryActions(status: CommentStatus, source: AdminCommentItem["source"]): PrimaryAction[] {
  const reply: PrimaryAction = { kind: "reply", label: "Javob" };
  switch (status) {
    case "pending": {
      const hide: PrimaryAction = { kind: "status", id: "hide", label: "Yashirish", to: "hidden" };
      // Mavjud qoida: tasdiqlash faqat web manbasi uchun.
      return source === "web"
        ? [{ kind: "status", id: "approve", label: "Tasdiqlash", to: "visible", primary: true }, hide, reply]
        : [hide, reply];
    }
    case "visible":
      return [reply, { kind: "status", id: "hide", label: "Yashirish", to: "hidden" }];
    case "hidden":
      return [{ kind: "status", id: "show", label: "Ko'rsatish", to: "visible" }, reply];
    case "deleted":
      return [{ kind: "status", id: "restore", label: "Tiklash", to: "visible", primary: true }];
  }
}

/** Status o'zgarganda sanoqlarni lokal yangilaydi (`all` — jami, o'zgarmaydi). */
export function applyStatusChange(counts: AdminCommentCounts, from: CommentStatus, to: CommentStatus): AdminCommentCounts {
  if (from === to) return counts;
  return { ...counts, [from]: Math.max(0, counts[from] - 1), [to]: counts[to] + 1 };
}

/** Yangi element qo'shilganda (masalan admin javobi) sanoqlarni oshiradi. */
export function applyInsert(counts: AdminCommentCounts, status: CommentStatus): AdminCommentCounts {
  return { ...counts, all: counts.all + 1, [status]: counts[status] + 1 };
}

/** Hard delete'dan keyin sanoqlarni kamaytiradi. */
export function applyRemove(counts: AdminCommentCounts, status: CommentStatus): AdminCommentCounts {
  return { ...counts, all: Math.max(0, counts.all - 1), [status]: Math.max(0, counts[status] - 1) };
}

/** Karta aktiv status tabiga hali mos keladimi. */
export function matchesTab(tab: StatusTab, status: CommentStatus): boolean {
  return tab === "all" || tab === status;
}

/** "Bekor qilish" qaysi statusga qaytaradi — pending'ga API orqali qaytarib bo'lmaydi. */
export function undoTarget(previous: CommentStatus): WritableStatus | null {
  return previous === "pending" ? null : previous;
}

export type CommentQuery = {
  status?: string;
  source?: string;
  postId?: string;
  q?: string;
  from?: string;
  to?: string;
  page?: string | number;
};

/** `/admin/fikrlar` manzilini yig'adi: "all"/bo'sh qiymatlar tushiriladi, `overrides` bilan yangilanadi. */
export function commentsHref(base: CommentQuery, overrides: CommentQuery = {}): string {
  const merged: CommentQuery = { ...base, ...overrides };
  const search = new URLSearchParams();
  for (const key of ["status", "source", "postId", "q", "from", "to"] as const) {
    const value = merged[key];
    if (value && value !== "all") search.set(key, value);
  }
  const page = Number(merged.page);
  if (page > 1) search.set("page", String(page));
  const qs = search.toString();
  return qs ? `/admin/fikrlar?${qs}` : "/admin/fikrlar";
}

/** Status tabidan tashqari biror filtr (manba, post, qidiruv, sana) yoqilganmi. */
export function hasActiveFilters(query: CommentQuery): boolean {
  return Boolean((query.source && query.source !== "all") || query.postId || query.q || query.from || query.to);
}
