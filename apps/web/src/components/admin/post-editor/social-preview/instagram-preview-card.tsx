"use client";

import { Bookmark, Heart, ImageOff, MessageCircle, Send } from "lucide-react";
import { useState } from "react";
import { Avatar, PreviewFrame, RichText } from "./parts";
import { INSTAGRAM_COLLAPSE } from "./text";
import type { SocialPreviewModel } from "./types";

/** API `images.ts` bilan bir xil chegara: 4:5 .. 1.91:1 (shundan tashqarisi markazdan kesiladi, ichidagisi kesilmaydi). */
export const INSTAGRAM_ASPECT_MIN = 4 / 5;
export const INSTAGRAM_ASPECT_MAX = 1.91;

/** Rasmning haqiqiy nisbati (en/bo'y) yuborilganda qanday bo'lishi. Noma'lum (yuklanmagan) bo'lsa — 1.91 (landshaft, kvadrat emas). */
export function instagramPreviewAspect(width: number, height: number): number {
  if (!(width > 0) || !(height > 0)) return INSTAGRAM_ASPECT_MAX;
  return Math.min(INSTAGRAM_ASPECT_MAX, Math.max(INSTAGRAM_ASPECT_MIN, width / height));
}

/* eslint-disable @next/next/no-img-element */
function InstagramImage({ url }: { url: string }) {
  const [aspect, setAspect] = useState(INSTAGRAM_ASPECT_MAX);
  return (
    <img
      src={url}
      alt=""
      data-testid="social-ig-image"
      className="w-full object-cover"
      style={{ aspectRatio: String(aspect) }}
      onLoad={(e) => setAspect(instagramPreviewAspect(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))}
      onError={(e) => { e.currentTarget.style.display = "none"; }}
    />
  );
}
/* eslint-enable @next/next/no-img-element */

export function InstagramPreviewCard({ model }: { model: SocialPreviewModel }) {
  const handle = (model.authorHandle ?? model.authorName).replace(/^@/, "");
  return (
    <PreviewFrame label="Instagram" testId="social-preview-instagram">
      <div className="-mx-3 -mt-3">
        <div className="flex items-center gap-2 px-3 py-2">
          <Avatar name={model.authorName} className="size-8" />
          <span className="truncate text-sm font-semibold">{handle}</span>
        </div>
        {model.imageUrl ? (
          <InstagramImage url={model.imageUrl} />
        ) : (
          <div className="flex aspect-[4/5] max-h-96 flex-col items-center justify-center gap-2 bg-amber-500/10 px-6 text-center text-xs text-amber-700 dark:text-amber-300" data-testid="social-ig-no-image" role="alert">
            <ImageOff className="size-6" aria-hidden />
            Instagram uchun rasm majburiy — rasm tanlang (aks holda yuborib bo&apos;lmaydi).
          </div>
        )}
        <div className="flex items-center justify-between px-3 pt-2 text-neutral-500 dark:text-neutral-400" aria-hidden>
          <span className="flex gap-3"><Heart className="size-5" strokeWidth={1.75} /><MessageCircle className="size-5" strokeWidth={1.75} /><Send className="size-5" strokeWidth={1.75} /></span>
          <Bookmark className="size-5" strokeWidth={1.75} />
        </div>
      </div>
      <div className="mt-2 text-sm leading-snug">
        <span className="font-semibold">{handle}</span>{" "}
        <RichTextInline model={model} />
      </div>
      <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">Havola caption&apos;da bosilmaydi — oddiy matn.</p>
    </PreviewFrame>
  );
}

function RichTextInline({ model }: { model: SocialPreviewModel }) {
  return <RichText model={model} collapse={INSTAGRAM_COLLAPSE} linkUrls={false} className="inline" />;
}
