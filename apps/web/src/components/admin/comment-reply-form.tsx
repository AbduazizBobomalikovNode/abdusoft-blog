"use client";

import { useEffect, useRef, useState } from "react";
import type { AdminCommentItem } from "@blog/shared";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AdminApiError, adminApi } from "@/lib/admin-client";

/** Karta ichidagi inline javob formasi: Ctrl/Cmd+Enter yuboradi, Esc bekor qiladi, xatoda matn saqlanadi. */
export function CommentReplyForm({
  comment,
  onCancel,
  onSent,
}: {
  comment: AdminCommentItem;
  onCancel: () => void;
  onSent: (item: AdminCommentItem) => void;
}) {
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const isTelegram = comment.source === "telegram";

  useEffect(() => {
    ref.current?.focus();
  }, []);

  async function send() {
    const text = body.trim();
    if (!text || pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await adminApi.replyToComment(comment.id, text);
      onSent(res.item);
    } catch (err) {
      setError(err instanceof AdminApiError ? err.message : "Javob yuborilmadi");
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
      <p className="text-xs text-muted-foreground">
        {isTelegram
          ? "Javob Telegram guruhiga bot nomidan yuboriladi"
          : "Admin nomidan yuboriladi va darhol ko'rinadi"}
      </p>
      <Textarea
        ref={ref}
        value={body}
        maxLength={4000}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void send();
          }
        }}
        aria-label={`${comment.authorName} fikriga javob`}
        placeholder="Javob matni…"
        className="min-h-24"
        disabled={pending}
      />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="hidden text-xs text-muted-foreground sm:inline">Ctrl/Cmd + Enter — yuborish, Esc — bekor qilish</span>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" className="max-md:h-10" onClick={onCancel} disabled={pending}>
            Bekor qilish
          </Button>
          <Button size="sm" className="max-md:h-10" onClick={() => void send()} disabled={!body.trim() || pending}>
            {pending ? "Yuborilmoqda…" : isTelegram ? "Telegramga yuborish" : "Yuborish"}
          </Button>
        </div>
      </div>
    </div>
  );
}
