"use client";

import { Heart, MessageCircle, Repeat2, Send } from "lucide-react";
import { THREADS_POST_LIMIT, type DistributionMediaPreview, type ThreadsPartPreview } from "@blog/shared";
import { cn } from "cn";
import { ActionRow, Avatar, LinkCard, PreviewFrame, PreviewImage, RichText } from "./parts";
import { domainOf } from "./text";
import type { SocialPreviewModel } from "./types";

const ACTIONS = [{ icon: Heart, label: "" }, { icon: MessageCircle, label: "" }, { icon: Repeat2, label: "" }, { icon: Send, label: "" }];

/** Karusel elementi: o'z nisbati (kesilmaydi); o'lcham noma'lum bo'lsa `null` (rasm yuklangach brauzer o'zi aniqlaydi). */
export interface ThreadsCarouselItem {
  url: string;
  aspect: number | null;
}

/** Threads media ko'rinishi uchun sof model (testlanadi). `single` — bitta rasm (`model.imageUrl`) yoki media yo'q. */
export type ThreadsMediaView =
  | { mode: "single" }
  | { mode: "carousel"; items: ThreadsCarouselItem[]; errors: string[] }
  | { mode: "video"; posterUrl: string | null; /** Videoning o'z nisbati (en/bo'y). */ aspect: number; seconds: number };

export function threadsMediaView(media: DistributionMediaPreview | null | undefined): ThreadsMediaView {
  if (!media) return { mode: "single" };
  if (media.kind === "images" && media.layout === "carousel") {
    const ok = media.items.filter((i) => !i.error && i.url);
    if (ok.length === 0) return { mode: "single" };
    return {
      mode: "carousel",
      items: ok.map((i) => ({ url: i.url, aspect: i.width && i.height ? i.width / i.height : null })),
      errors: media.items.filter((i) => i.error).map((i) => i.error as string),
    };
  }
  if (media.kind === "video" && media.video) {
    const poster = media.items.find((i) => i.kind !== "video" && !i.error && i.url)?.url ?? media.video.posterUrl;
    const { width, height } = media.video;
    return { mode: "video", posterUrl: poster, aspect: width > 0 && height > 0 ? width / height : 9 / 16, seconds: media.video.seconds };
  }
  return { mode: "single" };
}

/** Kartada chiziladigan postlar: server/mahalliy `threadsParts` bo'lsa shu, aks holda bitta post (`model.text`). */
export function threadsPostsOf(model: SocialPreviewModel): { parts: ThreadsPartPreview[]; chain: boolean } {
  const parts = model.threadsParts ?? [];
  if (parts.length > 1) return { parts, chain: true };
  return { parts: [{ text: model.text, units: 0, over: false, linkAttachment: parts[0]?.linkAttachment ?? null }], chain: false };
}

/* eslint-disable @next/next/no-img-element */
function CarouselStrip({ view }: { view: Extract<ThreadsMediaView, { mode: "carousel" }> }) {
  return (
    <div data-testid="social-threads-carousel">
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {view.items.map((it, i) => (
          <img
            key={`${i}-${it.url}`}
            src={it.url}
            alt=""
            data-testid="social-threads-carousel-item"
            className="h-40 w-auto max-w-none shrink-0 rounded-xl border border-neutral-200 object-cover dark:border-neutral-700"
            style={it.aspect ? { aspectRatio: String(it.aspect) } : undefined}
            onError={(e) => { e.currentTarget.style.display = "none"; }}
          />
        ))}
      </div>
      <p className="text-[11px] text-neutral-500 dark:text-neutral-400" data-testid="social-threads-carousel-count">{view.items.length} ta rasm · kesilmaydi (har biri o&apos;z nisbatida)</p>
      {view.errors.length > 0 ? <p className="text-[11px] text-amber-700 dark:text-amber-300" role="alert">{view.errors[0]}</p> : null}
    </div>
  );
}

function VideoFrame({ view }: { view: Extract<ThreadsMediaView, { mode: "video" }> }) {
  const total = Math.max(0, Math.round(view.seconds));
  return (
    <div className="relative flex max-h-[26rem] w-full max-w-[18rem] items-center justify-center overflow-hidden rounded-xl bg-black" style={{ aspectRatio: String(view.aspect) }} data-testid="social-threads-video">
      {view.posterUrl ? (
        <img src={view.posterUrl} alt="" className="max-h-full w-full object-contain" data-testid="social-threads-video-poster" onError={(e) => { e.currentTarget.style.display = "none"; }} />
      ) : (
        <span className="px-4 text-center text-xs text-neutral-300">Muqova yo&apos;q</span>
      )}
      <span className="absolute right-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white" data-testid="social-threads-video-badge">Video · {Math.floor(total / 60)}:{String(total % 60).padStart(2, "0")}</span>
    </div>
  );
}
/* eslint-enable @next/next/no-img-element */

function Header({ model, topicTag }: { model: SocialPreviewModel; topicTag?: string | null }) {
  const handle = model.authorHandle ?? model.authorName;
  return (
    <p className="flex items-baseline gap-2 text-sm leading-tight">
      <span className="truncate font-semibold">{handle.replace(/^@/, "")}</span>
      {topicTag ? <span className="truncate rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300" data-testid="social-threads-topic-tag">{topicTag}</span> : null}
      <span className="text-neutral-500 dark:text-neutral-400">hozir</span>
    </p>
  );
}

function PartMedia({ model, view }: { model: SocialPreviewModel; view: ThreadsMediaView }) {
  if (view.mode === "carousel") return <div className="mt-2"><CarouselStrip view={view} /></div>;
  if (view.mode === "video") return <div className="mt-2"><VideoFrame view={view} /></div>;
  if (model.imageUrl) {
    return (
      <div className="mt-2 overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-700">
        <PreviewImage url={model.imageUrl} className="aspect-[4/3]" />
      </div>
    );
  }
  return null;
}

export function ThreadsPreviewCard({ model }: { model: SocialPreviewModel }) {
  const { parts, chain } = threadsPostsOf(model);
  const view = threadsMediaView(model.media);
  const hasMedia = view.mode !== "single" || Boolean(model.imageUrl);
  const domain = domainOf(model.postUrl);

  if (!chain) {
    const attachment = parts[0]?.linkAttachment ?? null;
    return (
      <PreviewFrame label="Threads" testId="social-preview-threads">
        <div className="flex gap-2.5">
          <Avatar name={model.authorName} className="size-9" />
          <div className="min-w-0 flex-1">
            <Header model={model} topicTag={model.topicTag} />
            <RichText model={model} className="mt-0.5 text-[15px] leading-snug" />
            <PartMedia model={model} view={view} />
            {attachment ? <LinkCard imageUrl={null} title={model.postTitle} domain={domainOf(attachment) || domain} className="mt-2 rounded-xl" /> : !hasMedia ? <LinkCard imageUrl={null} title={model.postTitle} domain={domain} className="mt-2 rounded-xl" /> : null}
            <ActionRow className="mt-2" items={ACTIONS} />
          </div>
        </div>
      </PreviewFrame>
    );
  }

  return (
    <PreviewFrame label="Threads zanjiri" testId="social-preview-threads">
      <div data-testid="social-threads-chain">
        {parts.map((part, i) => {
          const last = i === parts.length - 1;
          return (
            <div key={i} className="flex gap-2.5" data-testid="social-threads-chain-part" data-over={part.over ? "" : undefined}>
              <div className="flex flex-col items-center">
                <Avatar name={model.authorName} className="size-9" />
                {!last ? <div className="my-1 w-0.5 flex-1 rounded bg-neutral-300 dark:bg-neutral-600" aria-hidden /> : null}
              </div>
              <div className={cn("min-w-0 flex-1", !last && "pb-3")}>
                <Header model={model} topicTag={i === 0 ? model.topicTag : null} />
                <RichText model={{ ...model, text: part.text, limit: THREADS_POST_LIMIT, thread: null }} className="mt-0.5 text-[15px] leading-snug" />
                {i === 0 ? <PartMedia model={model} view={view} /> : null}
                {part.linkAttachment ? <LinkCard imageUrl={null} title={model.postTitle} domain={domainOf(part.linkAttachment) || domain} className="mt-2 rounded-xl" /> : null}
                <div className="mt-1.5 flex items-center justify-between">
                  <ActionRow items={ACTIONS} />
                  <span className={cn("text-[11px] tabular-nums", part.over ? "font-semibold text-destructive" : "text-neutral-500 dark:text-neutral-400")} data-testid="social-threads-chain-units">
                    {i + 1}/{parts.length} · {part.units}/{THREADS_POST_LIMIT}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </PreviewFrame>
  );
}
