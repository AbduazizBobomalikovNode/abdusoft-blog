"use client";

import { Bookmark, Heart, ImageOff, MessageCircle, Send } from "lucide-react";
import type { DistributionMediaPreview } from "@blog/shared";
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

/** Karusel/Reel ko'rinishi uchun sof model (testlanadi). `single` — bitta rasm (`model.imageUrl`). */
export type InstagramMediaView =
  | { mode: "single" }
  | { mode: "carousel"; firstUrl: string; /** Birinchi element haqiqiy (kesilgan) nisbati; noma'lum bo'lsa `null` (rasm yuklangach aniqlanadi). */ aspect: number | null; count: number; errors: string[] }
  | { mode: "reel"; posterUrl: string | null; /** Video gorizontalmi (Reel kadrida qora chiziqlar bilan). */ letterboxed: boolean; seconds: number };

export function instagramMediaView(media: DistributionMediaPreview | null | undefined): InstagramMediaView {
  if (!media) return { mode: "single" };
  if (media.kind === "images" && media.layout === "carousel") {
    const ok = media.items.filter((i) => !i.error && i.url);
    const first = ok[0];
    if (!first) return { mode: "single" };
    return {
      mode: "carousel",
      firstUrl: first.url,
      aspect: first.width && first.height ? instagramPreviewAspect(first.width, first.height) : null,
      count: media.items.length,
      errors: media.items.filter((i) => i.error).map((i) => i.error as string),
    };
  }
  if (media.kind === "video" && media.video) {
    const poster = media.items.find((i) => i.kind !== "video" && !i.error && i.url)?.url ?? media.video.posterUrl;
    return { mode: "reel", posterUrl: poster, letterboxed: media.video.width > media.video.height, seconds: media.video.seconds };
  }
  return { mode: "single" };
}

/* eslint-disable @next/next/no-img-element */
function InstagramImage({ url, initialAspect }: { url: string; initialAspect?: number | null }) {
  const [aspect, setAspect] = useState(initialAspect ?? INSTAGRAM_ASPECT_MAX);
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

function CarouselMedia({ view }: { view: Extract<InstagramMediaView, { mode: "carousel" }> }) {
  return (
    <div className="relative" data-testid="social-ig-carousel">
      <InstagramImage url={view.firstUrl} initialAspect={view.aspect} />
      <span className="absolute top-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white" data-testid="social-ig-carousel-count">1/{view.count}</span>
      <div className="mt-2 flex justify-center gap-1" aria-hidden data-testid="social-ig-carousel-dots">
        {Array.from({ length: view.count }, (_, i) => <span key={i} className={i === 0 ? "size-1.5 rounded-full bg-sky-500" : "size-1.5 rounded-full bg-neutral-300 dark:bg-neutral-600"} />)}
      </div>
      {view.errors.length > 0 ? <p className="px-3 pt-1 text-[11px] text-amber-700 dark:text-amber-300" role="alert">{view.errors[0]}</p> : null}
    </div>
  );
}

function ReelMedia({ view }: { view: Extract<InstagramMediaView, { mode: "reel" }> }) {
  const total = Math.max(0, Math.round(view.seconds));
  return (
    <div className="relative mx-auto flex max-h-[28rem] w-full max-w-[16rem] items-center justify-center overflow-hidden bg-black" style={{ aspectRatio: "9 / 16" }} data-testid="social-ig-reel" data-letterboxed={view.letterboxed ? "true" : undefined}>
      {view.posterUrl ? (
        <img src={view.posterUrl} alt="" className="max-h-full w-full object-contain" data-testid="social-ig-reel-poster" onError={(e) => { e.currentTarget.style.display = "none"; }} />
      ) : (
        <span className="px-4 text-center text-xs text-neutral-300">Muqova yo&apos;q</span>
      )}
      <span className="absolute right-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white" data-testid="social-ig-reel-badge">Reel · {Math.floor(total / 60)}:{String(total % 60).padStart(2, "0")}</span>
    </div>
  );
}
/* eslint-enable @next/next/no-img-element */

export function InstagramPreviewCard({ model }: { model: SocialPreviewModel }) {
  const handle = (model.authorHandle ?? model.authorName).replace(/^@/, "");
  const view = instagramMediaView(model.media);
  return (
    <PreviewFrame label="Instagram" testId="social-preview-instagram">
      <div className="-mx-3 -mt-3">
        <div className="flex items-center gap-2 px-3 py-2">
          <Avatar name={model.authorName} className="size-8" />
          <span className="truncate text-sm font-semibold">{handle}</span>
        </div>
        {view.mode === "carousel" ? (
          <CarouselMedia view={view} />
        ) : view.mode === "reel" ? (
          <ReelMedia view={view} />
        ) : model.imageUrl ? (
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
