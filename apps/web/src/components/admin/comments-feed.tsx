"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import type { AdminCommentCounts, AdminCommentItem } from "@blog/shared";
import { CommentCard } from "@/components/admin/comment-card";
import { CommentStatusTabs } from "@/components/admin/comment-status-tabs";
import { EmptyState } from "@/components/admin/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { AdminApiError, adminApi } from "@/lib/admin-client";
import {
  applyInsert,
  applyRemove,
  applyStatusChange,
  commentsHref,
  EMPTY_TEXT,
  matchesTab,
  undoTarget,
  type CommentQuery,
  type CommentStatus,
  type StatusTab,
  type WritableStatus,
} from "@/lib/admin-comments";

const MAX_BULK = 100;

const DONE_TEXT: Record<WritableStatus, (from: CommentStatus) => string> = {
  visible: (from) => (from === "pending" ? "Tasdiqlandi" : from === "deleted" ? "Tiklandi" : "Ko'rinadigan qilindi"),
  hidden: () => "Yashirildi",
  deleted: () => "O'chirildi",
};

export function CommentsFeed({
  initialItems,
  initialCounts,
  query,
  tab,
  filtersActive,
}: {
  initialItems: AdminCommentItem[];
  initialCounts: AdminCommentCounts;
  /** Joriy URL filtrlari (page'siz). */
  query: CommentQuery;
  tab: StatusTab;
  filtersActive: boolean;
}) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const [counts, setCounts] = useState(initialCounts);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [replies, setReplies] = useState<Record<string, AdminCommentItem[]>>({});
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [prevInitial, setPrevInitial] = useState({ initialItems, initialCounts });
  /** Tab ko'rinishidan chiqib ketgan kartalar — "Bekor qilish" ularni joyiga qaytaradi. */
  const removedRef = useRef(new Map<string, { item: AdminCommentItem; index: number }>());

  // Server yangi ma'lumot bergach (router.refresh / navigatsiya) lokal holatni sinxronlaymiz.
  if (initialItems !== prevInitial.initialItems || initialCounts !== prevInitial.initialCounts) {
    setPrevInitial({ initialItems, initialCounts });
    setItems(initialItems);
    setCounts(initialCounts);
    setSelected(new Set());
    setReplies({});
  }

  const allSelected = items.length > 0 && selected.size === items.length;

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(items.slice(0, MAX_BULK).map((item) => item.id)));
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Lokal (optimistik) status o'zgarishi: ro'yxat + sanoqlar; tabga mos kelmasa karta olib tashlanadi. */
  function applyLocal(id: string, from: CommentStatus, to: CommentStatus) {
    setItems((prev) => {
      const index = prev.findIndex((item) => item.id === id);
      if (index >= 0) {
        if (!matchesTab(tab, to)) {
          removedRef.current.set(id, { item: prev[index]!, index });
          return prev.filter((item) => item.id !== id);
        }
        return prev.map((item) => (item.id === id ? { ...item, status: to } : item));
      }
      const removed = removedRef.current.get(id);
      if (removed && matchesTab(tab, to)) {
        removedRef.current.delete(id);
        const next = [...prev];
        next.splice(Math.min(removed.index, next.length), 0, { ...removed.item, status: to });
        return next;
      }
      return prev;
    });
    setCounts((prev) => applyStatusChange(prev, from, to));
    if (!matchesTab(tab, to)) {
      setSelected((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  async function revert(id: string, from: WritableStatus, back: WritableStatus) {
    applyLocal(id, from, back);
    try {
      await adminApi.updateCommentStatus(id, back);
      toast.success("Qaytarildi");
    } catch (error) {
      applyLocal(id, back, from);
      toast.error(error instanceof AdminApiError ? error.message : "Qaytarib bo'lmadi");
    }
  }

  async function changeStatus(comment: AdminCommentItem, to: WritableStatus) {
    const from = comment.status;
    if (from === to) return;
    applyLocal(comment.id, from, to);
    try {
      await adminApi.updateCommentStatus(comment.id, to);
    } catch (error) {
      applyLocal(comment.id, to, from);
      toast.error(error instanceof AdminApiError ? error.message : "Xatolik yuz berdi");
      return;
    }
    // Telegram izohi yashirilsa/o'chirilsa guruhdagi xabar o'chiriladi va qaytmaydi: bunda "Bekor qilish" berilmaydi.
    const telegramGone = comment.source === "telegram" && (to === "hidden" || to === "deleted");
    const back = telegramGone ? null : undoTarget(from);
    toast.success(DONE_TEXT[to](from), {
      ...(telegramGone ? { description: "Telegram guruhidagi xabar o'chirildi va qaytarilmaydi." } : {}),
      action: back ? { label: "Bekor qilish", onClick: () => void revert(comment.id, to, back) } : undefined,
    });
  }

  function patchItem(id: string, patch: Partial<AdminCommentItem>) {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function handleReplySent(parent: AdminCommentItem, item: AdminCommentItem) {
    setReplies((prev) => ({ ...prev, [parent.id]: [...(prev[parent.id] ?? []), item] }));
    setItems((prev) =>
      prev.map((c) =>
        c.id === parent.id ? { ...c, replyCount: c.replyCount + 1, hasAdminReply: c.hasAdminReply || item.authorIsAdmin } : c,
      ),
    );
    setCounts((prev) => applyInsert(prev, item.status));
  }

  function handleHardDeleted(comment: AdminCommentItem) {
    setItems((prev) => prev.filter((item) => item.id !== comment.id));
    setCounts((prev) => applyRemove(prev, comment.status));
    router.refresh();
  }

  async function bulk(status: WritableStatus, label: string) {
    if (selected.size === 0 || selected.size > MAX_BULK) return;
    setBulkPending(true);
    try {
      await adminApi.bulkUpdateComments([...selected], status);
      toast.success(label);
      setSelected(new Set());
      router.refresh();
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "Xatolik yuz berdi");
    } finally {
      setBulkPending(false);
    }
  }

  const clearHref = commentsHref({ status: query.status });

  return (
    <div className="flex flex-col gap-3">
      <CommentStatusTabs active={tab} counts={counts} query={query} />

      {tab !== "pending" && counts.pending > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <span>{counts.pending} ta fikr tasdiq kutmoqda</span>
          <Link
            href={commentsHref(query, { status: "pending", page: undefined })}
            className="rounded font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:py-2"
          >
            Kutilayotganlarni ko&apos;rish
          </Link>
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon={MessageCircle}
          message={filtersActive ? "Filtrga mos fikr topilmadi." : EMPTY_TEXT[tab]}
          action={
            filtersActive ? (
              <Button asChild variant="outline" size="sm">
                <Link href={clearHref}>Filtrlarni tozalash</Link>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {items.length > 1 ? (
            <label className="flex min-h-10 w-fit items-center gap-2 px-1 text-sm text-muted-foreground">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleAll}
                aria-label="Sahifadagi barcha fikrlarni tanlash"
                className="size-4 accent-foreground max-md:size-5"
              />
              Sahifadagilarni tanlash
            </label>
          ) : null}

          <div className="flex flex-col gap-3">
            {items.map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                activeTab={tab}
                selected={selected.has(comment.id)}
                onSelectedChange={toggleOne}
                replies={replies[comment.id] ?? []}
                onStatusChange={(c, to) => void changeStatus(c, to)}
                onReplySent={handleReplySent}
                onPatch={patchItem}
                onHardDeleted={handleHardDeleted}
                onBanned={() => router.refresh()}
                onFilterPost={(postId) => router.push(commentsHref(query, { postId, page: undefined }))}
              />
            ))}
          </div>
        </>
      )}

      {selected.size > 0 ? (
        <div
          role="region"
          aria-label="Tanlangan fikrlar amallari"
          className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm shadow-lg md:bottom-4"
        >
          <span className="font-medium">{selected.size} ta tanlandi</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="max-md:h-10" disabled={bulkPending} onClick={() => void bulk("visible", "Tasdiqlandi")}>
              Tasdiqlash
            </Button>
            <Button size="sm" variant="outline" className="max-md:h-10" disabled={bulkPending} onClick={() => void bulk("hidden", "Yashirildi")}>
              Yashirish
            </Button>
            <Button size="sm" variant="destructive" className="max-md:h-10" disabled={bulkPending} onClick={() => setBulkDeleteOpen(true)}>
              O&apos;chirish
            </Button>
          </div>
        </div>
      ) : null}

      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{selected.size} ta fikrni o&apos;chirish</AlertDialogTitle>
            <AlertDialogDescription>
              Tanlangan fikrlar &quot;O&apos;chirilgan&quot; holatiga o&apos;tadi va keyin &quot;O&apos;chirilgan&quot; bo&apos;limidan tiklash mumkin.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void bulk("deleted", "O'chirildi")}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              O&apos;chirish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
