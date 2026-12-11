"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  Filter,
  MessageCircle,
  MoreHorizontal,
  Reply,
  RotateCcw,
  Send,
  ShieldBan,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { AdminCommentItem } from "@blog/shared";
import { Avatar } from "@/components/avatar";
import { CommentReplyForm } from "@/components/admin/comment-reply-form";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { AdminApiError, adminApi } from "@/lib/admin-client";
import { primaryActions, STATUS_LABEL, type StatusTab, type WritableStatus } from "@/lib/admin-comments";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { site } from "@/lib/site";
import { cn } from "@/lib/utils";

const STATUS_VARIANT: Record<AdminCommentItem["status"], "default" | "secondary" | "outline" | "destructive"> = {
  visible: "default",
  pending: "secondary",
  hidden: "outline",
  deleted: "destructive",
};

const ACTION_ICON = { approve: Check, hide: EyeOff, show: Eye, restore: RotateCcw } as const;

/** ~8 qator (text-sm: 1.25rem/qator) — undan uzun matn yig'iladi. */
const COLLAPSED_PX = 160;

function SourceBadge({ comment }: { comment: AdminCommentItem }) {
  if (comment.source !== "telegram") {
    return (
      <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[0.6rem]">
        Web
      </Badge>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[0.6rem] text-sky-600 dark:text-sky-400">
        Telegram
      </Badge>
      {comment.tgUsername ? <span className="text-xs text-muted-foreground">@{comment.tgUsername}</span> : null}
    </span>
  );
}

/** Matn ~8 qatordan oshsagina "Ko'proq/Kamroq" tugmasi chiqadi. */
function CommentBody({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, html]);

  return (
    <div className="flex flex-col items-start gap-1">
      <div
        ref={ref}
        className={cn("prose-article w-full text-sm break-words", !expanded && "overflow-hidden")}
        style={expanded ? undefined : { maxHeight: COLLAPSED_PX }}
        // bodyHtml saqlash vaqtida sanitize qilingan (markdown-it html:false + sanitize-html allowlist).
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {overflows || expanded ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="rounded text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-10"
        >
          {expanded ? "Kamroq" : "Ko'proq"}
        </button>
      ) : null}
    </div>
  );
}

function ReplyPreview({ reply }: { reply: AdminCommentItem }) {
  return (
    <div className="flex gap-2 border-l-2 border-border pl-3">
      <Avatar name={reply.authorName} image={reply.authorImage} className="mt-0.5 size-5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-medium">{reply.authorName}</span>
          {reply.authorIsAdmin ? (
            <Badge variant="secondary" className="h-4 px-1.5 text-[0.6rem]">
              Admin
            </Badge>
          ) : null}
          <span className="text-muted-foreground">hozirgina</span>
        </div>
        <div className="prose-article text-sm break-words" dangerouslySetInnerHTML={{ __html: reply.bodyHtml }} />
      </div>
    </div>
  );
}

export function CommentCard({
  comment,
  activeTab,
  selected,
  onSelectedChange,
  replies,
  onStatusChange,
  onReplySent,
  onPatch,
  onHardDeleted,
  onBanned,
  onFilterPost,
}: {
  comment: AdminCommentItem;
  activeTab: StatusTab;
  selected: boolean;
  onSelectedChange: (id: string) => void;
  replies: AdminCommentItem[];
  onStatusChange: (comment: AdminCommentItem, to: WritableStatus) => void;
  onReplySent: (parent: AdminCommentItem, item: AdminCommentItem) => void;
  onPatch: (id: string, patch: Partial<AdminCommentItem>) => void;
  onHardDeleted: (comment: AdminCommentItem) => void;
  onBanned: () => void;
  onFilterPost: (postId: string) => void;
}) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [banOpen, setBanOpen] = useState(false);
  const [banReason, setBanReason] = useState("");
  const [banPending, setBanPending] = useState(false);
  const [hardDeleteOpen, setHardDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const actions = primaryActions(comment.status, comment.source);
  const parent = comment.parent;
  const postUrl = `${site.url}/${comment.postSlug}`;

  async function handleSendToTelegram() {
    setBusy(true);
    try {
      await adminApi.sendCommentToTelegram(comment.id);
      onPatch(comment.id, { canSendToTelegram: false });
      toast.success("Telegram guruhiga yuborildi");
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "Yuborib bo'lmadi");
    } finally {
      setBusy(false);
    }
  }

  async function handleBan() {
    setBanPending(true);
    try {
      await adminApi.banCommentDevice(comment.id, banReason.trim() || undefined);
      toast.success("Qurilma bloklandi");
      setBanOpen(false);
      setBanReason("");
      onBanned();
    } catch (error) {
      // 409 ("bloklash uchun hech narsa yo'q") va boshqa xatolar — server xabari bilan.
      toast.error(error instanceof AdminApiError ? error.message : "Bloklab bo'lmadi");
    } finally {
      setBanPending(false);
    }
  }

  async function handleHardDelete() {
    setBusy(true);
    try {
      await adminApi.deleteComment(comment.id);
      toast.success("Fikr butunlay o'chirildi");
      setHardDeleteOpen(false);
      onHardDeleted(comment);
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "O'chirib bo'lmadi");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      aria-label={`${comment.authorName} fikri`}
      className={cn(
        "flex flex-col gap-3 rounded-lg border border-border p-3 sm:p-4",
        selected && "border-foreground/40 bg-muted/30",
        comment.status === "pending" && "border-l-4 border-l-amber-500",
      )}
    >
      {/* Sarlavha */}
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onSelectedChange(comment.id)}
          aria-label={`${comment.authorName} fikrini tanlash`}
          className="mt-2 size-4 shrink-0 accent-foreground max-md:size-5"
        />
        <Avatar name={comment.authorName} image={comment.authorImage} className="size-8" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className="text-sm font-medium break-all">{comment.authorName}</span>
            {comment.authorIsAdmin ? (
              <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[0.6rem]">
                Admin
              </Badge>
            ) : null}
            <SourceBadge comment={comment} />
            <Badge variant={STATUS_VARIANT[comment.status]} className="h-4 px-1.5 text-[0.6rem]">
              {STATUS_LABEL[comment.status]}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            <time dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
              {formatRelativeTime(comment.createdAt)}
            </time>
            {comment.editedAt ? <span title={formatDateTime(comment.editedAt)}> (tahrirlangan)</span> : null}
          </p>
        </div>
      </div>

      {/* Post konteksti */}
      <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <a
          href={postUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={comment.postTitle}
          className="min-w-0 truncate text-primary underline underline-offset-2"
        >
          {comment.postTitle}
        </a>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Shu post bo'yicha filtrlash"
          title="Shu post bo'yicha filtrlash"
          onClick={() => onFilterPost(comment.postId)}
          className="shrink-0 max-md:size-10"
        >
          <Filter />
        </Button>
      </div>

      {/* Ota izoh iqtibosi */}
      {parent ? (
        <blockquote className="border-l-2 border-border pl-3 text-xs text-muted-foreground">
          <span>
            ↳ {parent.authorName}: {parent.excerpt}
          </span>
          {parent.status === "hidden" || parent.status === "deleted" ? (
            <span className="ml-1.5 italic">({parent.status === "hidden" ? "yashirilgan" : "o'chirilgan"})</span>
          ) : null}
        </blockquote>
      ) : null}

      <CommentBody html={comment.bodyHtml} />

      {/* Pastki satr */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1" title="Yoqtirishlar">
          <ThumbsUp className="size-3.5" aria-hidden="true" /> {comment.likes}
        </span>
        <span className="flex items-center gap-1" title="Yoqtirmaslik">
          <ThumbsDown className="size-3.5" aria-hidden="true" /> {comment.dislikes}
        </span>
        {comment.ipHashShort ? (
          <span className="font-mono text-[0.7rem]" title="Qurilma izi">
            {comment.ipHashShort}…
          </span>
        ) : null}
        {comment.replyCount > 0 ? (
          <span className="flex items-center gap-1">
            <MessageCircle className="size-3.5" aria-hidden="true" />
            {comment.replyCount} ta javob
          </span>
        ) : null}
        {comment.hasAdminReply ? (
          <Badge variant="outline" className="h-4 px-1.5 text-[0.6rem]">
            <ShieldCheck className="size-3" aria-hidden="true" />
            Admin javob bergan
          </Badge>
        ) : null}
        {comment.tgThreadUrl ? (
          <a
            href={comment.tgThreadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 rounded text-sky-600 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:text-sky-400"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            Telegram
          </a>
        ) : null}
      </div>

      {/* Amallar */}
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => {
          if (action.kind === "reply") {
            return (
              <Button
                key="reply"
                variant="outline"
                size="sm"
                aria-expanded={replyOpen}
                onClick={() => setReplyOpen((v) => !v)}
                className="max-md:h-10"
              >
                <Reply />
                {action.label}
              </Button>
            );
          }
          const Icon = ACTION_ICON[action.id];
          return (
            <Button
              key={action.id}
              variant={action.primary ? "default" : "outline"}
              size="sm"
              onClick={() => onStatusChange(comment, action.to)}
              className="max-md:h-10"
            >
              <Icon />
              {action.label}
            </Button>
          );
        })}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" disabled={busy} aria-label="Boshqa amallar" className="ml-auto max-md:size-10">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {comment.tgThreadUrl ? (
              <DropdownMenuItem asChild>
                <a href={comment.tgThreadUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink />
                  Telegram&apos;da ochish
                </a>
              </DropdownMenuItem>
            ) : null}
            {comment.canSendToTelegram ? (
              <DropdownMenuItem onSelect={() => void handleSendToTelegram()}>
                <Send />
                Telegramga yuborish
              </DropdownMenuItem>
            ) : null}
            {comment.canBan ? (
              <DropdownMenuItem onSelect={() => setBanOpen(true)}>
                <ShieldBan />
                Bloklash
              </DropdownMenuItem>
            ) : null}
            {comment.tgThreadUrl || comment.canSendToTelegram || comment.canBan ? <DropdownMenuSeparator /> : null}
            {comment.status !== "deleted" ? (
              <DropdownMenuItem variant="destructive" onSelect={() => onStatusChange(comment, "deleted")}>
                <Trash2 />
                O&apos;chirish
              </DropdownMenuItem>
            ) : null}
            {activeTab === "deleted" ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setHardDeleteOpen(true)}>
                <Trash2 />
                Butunlay o&apos;chirish
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {replyOpen ? (
        <CommentReplyForm
          comment={comment}
          onCancel={() => setReplyOpen(false)}
          onSent={(item) => {
            setReplyOpen(false);
            toast.success(comment.source === "telegram" ? "Javob Telegram guruhiga yuborildi" : "Javob yuborildi");
            onReplySent(comment, item);
          }}
        />
      ) : null}

      {replies.length > 0 ? (
        <div className="flex flex-col gap-3">
          {replies.map((reply) => (
            <ReplyPreview key={reply.id} reply={reply} />
          ))}
        </div>
      ) : null}

      <AlertDialog open={banOpen} onOpenChange={setBanOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Qurilmani bloklash</AlertDialogTitle>
            <AlertDialogDescription>
              Bu qurilmaning barcha ko&apos;rinadigan fikrlari yashiriladi va keyingi fikr bildirishlari bloklanadi.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea
            value={banReason}
            onChange={(event) => setBanReason(event.target.value)}
            placeholder="Sabab (ixtiyoriy)"
            aria-label="Bloklash sababi"
            className="min-h-16"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={banPending}
              onClick={(event) => {
                event.preventDefault();
                void handleBan();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Bloklash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={hardDeleteOpen} onOpenChange={setHardDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Fikrni butunlay o&apos;chirish</AlertDialogTitle>
            <AlertDialogDescription>
              Fikr bazadan butunlay o&apos;chiriladi. Bu amalni ortga qaytarib bo&apos;lmaydi.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void handleHardDelete();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Butunlay o&apos;chirish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
