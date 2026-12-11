"use client";

import { Eye, Heart, MessageCircle, Repeat2, Share } from "lucide-react";
import { X_TWEET_LIMIT, type XThreadPart } from "@blog/shared";
import { cn } from "cn";
import { ActionRow, Avatar, LinkCard, PreviewFrame, PreviewImage, RichText } from "./parts";
import { domainOf } from "./text";
import { threadsMediaView } from "./threads-preview-card";
import type { SocialPreviewModel } from "./types";

const ACTIONS = [{ icon: MessageCircle, label: "" }, { icon: Repeat2, label: "" }, { icon: Heart, label: "" }, { icon: Eye, label: "" }, { icon: Share, label: "" }];

function Header({ model }: { model: SocialPreviewModel }) {
  return (
    <p className="flex items-baseline gap-1 text-sm leading-tight">
      <span className="truncate font-bold">{model.authorName}</span>
      {model.authorHandle ? <span className="truncate text-neutral-500 dark:text-neutral-400">{model.authorHandle}</span> : null}
      <span className="text-neutral-500 dark:text-neutral-400">· hozir</span>
    </p>
  );
}

/** X media: 2–4 rasm to'ri (X'dagi joylashuv), video (muqova + davomiylik) yoki bitta rasm (`model.imageUrl`). Hech narsa bo'lmasa `null`. */
/* eslint-disable @next/next/no-img-element */
function XMedia({ model }: { model: SocialPreviewModel }) {
  const view = threadsMediaView(model.media);
  if (view.mode === "carousel") {
    const items = view.items.slice(0, 4);
    return (
      <div className="mt-2" data-testid="social-x-images">
        <div className={cn("grid gap-0.5 overflow-hidden rounded-2xl border border-neutral-200 dark:border-neutral-700", "grid-cols-2")}>
          {items.map((it, i) => (
            <img key={`${i}-${it.url}`} src={it.url} alt="" data-testid="social-x-images-item" className={cn("h-full w-full object-cover", items.length === 3 && i === 0 ? "row-span-2 aspect-[3/4]" : "aspect-[4/3]")} onError={(e) => { e.currentTarget.style.display = "none"; }} />
          ))}
        </div>
        <p className="text-[11px] text-neutral-500 dark:text-neutral-400" data-testid="social-x-images-count">{items.length} ta rasm · birinchi tvitda</p>
        {view.errors.length > 0 ? <p className="text-[11px] text-amber-700 dark:text-amber-300" role="alert">{view.errors[0]}</p> : null}
      </div>
    );
  }
  if (view.mode === "video") {
    const total = Math.max(0, Math.round(view.seconds));
    return (
      <div className="relative mt-2 flex max-h-[26rem] w-full items-center justify-center overflow-hidden rounded-2xl border border-neutral-200 bg-black dark:border-neutral-700" style={{ aspectRatio: String(view.aspect) }} data-testid="social-x-video">
        {view.posterUrl ? <img src={view.posterUrl} alt="" className="max-h-full w-full object-contain" onError={(e) => { e.currentTarget.style.display = "none"; }} /> : <span className="px-4 text-center text-xs text-neutral-300">Muqova yo&apos;q</span>}
        <span className="absolute right-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white" data-testid="social-x-video-badge">Video · {Math.floor(total / 60)}:{String(total % 60).padStart(2, "0")}</span>
      </div>
    );
  }
  if (model.imageUrl) {
    return (
      <div className="mt-2 overflow-hidden rounded-2xl border border-neutral-200 dark:border-neutral-700" data-testid="social-x-image">
        <PreviewImage url={model.imageUrl} className="aspect-video" />
      </div>
    );
  }
  return null;
}
/* eslint-enable @next/next/no-img-element */

/** Havola javob tviti (`link.placement = reply`): asosiy tvit/zanjirning davomi, havola kartasi bilan. */
function LinkReply({ model }: { model: SocialPreviewModel }) {
  if (!model.xLinkReply) return null;
  return (
    <div className="mt-3 flex gap-2.5" data-testid="social-x-link-reply">
      <Avatar name={model.authorName} className="size-10" />
      <div className="min-w-0 flex-1">
        <Header model={model} />
        <p className="mt-0.5 text-[15px] leading-snug break-words whitespace-pre-wrap">{model.xLinkReply}</p>
        <LinkCard imageUrl={null} title={model.postTitle} domain={domainOf(model.postUrl)} className="mt-2 rounded-2xl" />
      </div>
    </div>
  );
}

/** Zanjir: tvitlar ustma-ust, avatarlar orasida bog'lovchi chiziq (X'dagi thread ko'rinishi). Har bir tvitda o'z hisobi. */
function ThreadChain({ model, parts }: { model: SocialPreviewModel; parts: XThreadPart[] }) {
  return (
    <div data-testid="social-x-thread">
      {parts.map((part, i) => {
        const last = i === parts.length - 1;
        return (
          <div key={i} className="flex gap-2.5" data-testid="social-x-thread-part" data-over={part.over ? "" : undefined}>
            <div className="flex flex-col items-center">
              <Avatar name={model.authorName} className="size-10" />
              {!last ? <div className="my-1 w-0.5 flex-1 rounded bg-neutral-300 dark:bg-neutral-600" data-testid="social-x-thread-connector" aria-hidden /> : null}
            </div>
            <div className={cn("min-w-0 flex-1", !last && "pb-3")}>
              <Header model={model} />
              <RichText model={{ ...model, text: part.text, limit: X_TWEET_LIMIT, thread: null }} className="mt-0.5 text-[15px] leading-snug" />
              {i === 0 ? <XMedia model={model} /> : null}
              {last && !hasMedia(model) && !model.xLinkReply && model.postUrl ? <LinkCard imageUrl={null} title={model.postTitle} domain={domainOf(model.postUrl)} className="mt-2 rounded-2xl" /> : null}
              <div className="mt-1.5 flex items-center justify-between">
                <ActionRow className="justify-between pr-6" items={ACTIONS} />
                <span className={cn("text-[11px] tabular-nums", part.over ? "font-semibold text-destructive" : "text-neutral-500 dark:text-neutral-400")} data-testid="social-x-thread-weight">
                  {i + 1}/{parts.length} · {part.weight}/{X_TWEET_LIMIT}
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function hasMedia(model: SocialPreviewModel): boolean {
  return Boolean(model.imageUrl) || threadsMediaView(model.media).mode !== "single";
}

export function XPreviewCard({ model }: { model: SocialPreviewModel }) {
  if (model.thread && model.thread.parts.length > 0) {
    return (
      <PreviewFrame label="X zanjiri" testId="social-preview-x">
        <ThreadChain model={model} parts={model.thread.parts} />
        <LinkReply model={model} />
      </PreviewFrame>
    );
  }
  return (
    <PreviewFrame label="X" testId="social-preview-x">
      <div className="flex gap-2.5">
        <Avatar name={model.authorName} className="size-10" />
        <div className="min-w-0 flex-1">
          <Header model={model} />
          <RichText model={model} className="mt-0.5 text-[15px] leading-snug" />
          {hasMedia(model) ? <XMedia model={model} /> : model.xLinkReply ? null : <LinkCard imageUrl={null} title={model.postTitle} domain={domainOf(model.postUrl)} className="mt-2 rounded-2xl" />}
          <ActionRow className="mt-2 justify-between pr-6" items={ACTIONS} />
        </div>
      </div>
      <LinkReply model={model} />
    </PreviewFrame>
  );
}
