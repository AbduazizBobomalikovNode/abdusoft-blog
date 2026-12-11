"use client";

import { DISTRIBUTION_IMAGE_CHOICES, X_VIDEO_MAX_SECONDS, carouselBounds, mediaToImageChoice, type DistributionMediaPreview, type DistributionOptions, type DistributionProviderId } from "@blog/shared";
import { Label } from "@/components/ui/label";
import { IMAGE_CHOICE_LABEL } from "@/lib/distribution-ui";
import { LENGTH_KEYS, LENGTH_LABEL, carouselChangeFor, carouselSelection, changeOptions, hashtagMaxFor, linkPlacementsFor, mediaKindChoices, placementLabel, reelAspectNotice, reelVideoLine, supportsMultiMedia, supportsThreadChain, type OptionsChange, type UiMediaKind } from "@/lib/distribution-variants";
import { cn } from "cn";
import { ImageOrderPicker } from "./image-order-picker";

const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

interface Props {
  provider: DistributionProviderId;
  options: DistributionOptions;
  /** Kanal rasm qo'llaydimi (`capabilities.image`). */
  imageSupported: boolean;
  disabled: boolean;
  /** Zanjir qisman yuborilgan: zanjir sozlamalari o'zgarmaydi. */
  threadFrozen: boolean;
  /** Zanjir bo'laklarining ko'pi bilan soni (matn tahlilidan). */
  threadMaxParts: number;
  onChange: (next: DistributionOptions) => void;
  /** Serverdagi preview `media` qismi: postdagi rasmlar va asosiy video (Instagram/Threads karusel va video tanlovi uchun). */
  media?: DistributionMediaPreview | null;
  /** "Standart" holat: eski shablon matni variant sozlamalaridan (uzunlik, hashtag) HOSIL BO'LMAGAN, shuning uchun ular ko'rsatilmaydi (matn bilan ziddiyat bo'lmasin). */
  legacy?: boolean;
}

/** Variant sozlamalari: matn uzunligi, havola, hashtag (Threads: "Mavzu tegi"), rasm/karusel/video va (X, Threads) zanjir. O'zgarish `onChange` orqali to'liq sozlama sifatida qaytadi. */
export function OptionsFields({ provider, options, imageSupported, disabled, threadFrozen, threadMaxParts, onChange, media = null, legacy = false }: Props) {
  const apply = (change: OptionsChange) => onChange(changeOptions(provider, options, change));
  const placements = linkPlacementsFor(provider);
  const maxTags = hashtagMaxFor(provider);
  const image = mediaToImageChoice(options.media);
  const isThreads = provider === "threads";
  const isX = provider === "x";
  const chainSupported = supportsThreadChain(provider);
  const threadOn = options.thread?.enabled === true;
  const threadDisabled = disabled || threadFrozen;
  const multiMedia = supportsMultiMedia(provider);
  const mediaKind: UiMediaKind = options.media.kind;
  const mediaChoices = mediaKindChoices(provider, media);
  const available = media?.available ?? [];
  const carouselUrls = carouselSelection(options, media, provider);
  const bounds = carouselBounds(provider);
  const unit = isThreads ? "post" : "tvit";

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-3" data-testid="dist-options">
      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Sozlamalar</h4>

      {legacy ? (
        <p className="text-xs text-muted-foreground" data-testid="dist-opt-legacy-note">
          Standart shablon: matn uzunligi va hashtag sozlamasi yo&apos;q. Yuqoridan variant tanlang yoki quyidagi sozlamani o&apos;zgartiring — matn variant sifatida qayta quriladi.
        </p>
      ) : (
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">Matn</Label>
        <div className="inline-flex w-fit rounded-lg bg-muted p-1" role="group" aria-label="Matn uzunligi" data-testid="dist-opt-length">
          {LENGTH_KEYS.map((k) => (
            <button key={k} type="button" disabled={disabled} aria-pressed={options.length === k} onClick={() => apply({ kind: "length", value: k })}
              className={cn("rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-60", options.length === k ? "bg-background shadow-sm" : "text-muted-foreground")}>
              {LENGTH_LABEL[k]}
            </button>
          ))}
        </div>
      </div>
      )}

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">Havola</Label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={options.link.include} disabled={disabled} onChange={(e) => apply({ kind: "linkInclude", value: e.target.checked })} data-testid="dist-opt-link-include" />
          Havolani qo&apos;shish
        </label>
        {options.link.include && placements.length > 1 ? (
          <select className={selectClass} value={options.link.placement} disabled={disabled} aria-label="Havola joyi" data-testid="dist-opt-link-placement"
            onChange={(e) => apply({ kind: "linkPlacement", value: e.target.value as (typeof placements)[number] })}>
            {placements.map((p) => <option key={p} value={p}>{placementLabel(p, provider)}</option>)}
          </select>
        ) : options.link.include ? (
          <p className="text-xs text-muted-foreground">Joyi: {placementLabel(options.link.placement, provider)}</p>
        ) : null}
        {isThreads && options.link.include && options.link.placement === "reply" ? (
          <p className="text-xs text-muted-foreground" data-testid="dist-opt-reply-note">Havola alohida javob postida havola kartasi bo&apos;lib chiqadi (Threads&apos;da «javoblarni boshqarish» ruxsati kerak).</p>
        ) : null}
        {provider === "x" && options.link.include && options.link.placement === "reply" ? (
          <p className="text-xs text-muted-foreground" data-testid="dist-opt-x-reply-note">Havola oxirida alohida javob tvitida chiqadi (zanjir sanog&apos;iga kiradi). URL&apos;li post X API kreditini ko&apos;proq sarflashi mumkin (narx tasdiqlanmagan).</p>
        ) : null}
        {provider === "instagram" && options.link.include && options.link.placement === "bio" ? (
          <p className="text-xs text-muted-foreground">Matnga «havola profil havolasida» iborasi qo&apos;shiladi (bio&apos;da blog havolasi borligini o&apos;zingiz tekshiring).</p>
        ) : null}
      </div>

      {legacy ? null : isThreads ? (
      <div className="flex flex-col gap-1.5" data-testid="dist-opt-topic-tag">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={options.hashtags.max > 0} disabled={disabled} onChange={(e) => apply({ kind: "hashtags", value: e.target.checked ? 1 : 0 })} data-testid="dist-opt-topic-tag-toggle" />
          Mavzu tegi
        </label>
        <p className="text-xs text-muted-foreground">Postning birinchi tegi ishlatiladi; Threads matnida hashtag yozilmaydi.</p>
      </div>
      ) : (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`dist-opt-tags-${provider}`} className="text-xs">Hashtag (0–{maxTags})</Label>
        <div className="flex items-center gap-2">
          <input id={`dist-opt-tags-${provider}`} type="range" min={0} max={maxTags} step={1} value={options.hashtags.max} disabled={disabled} className="min-w-0 flex-1"
            onChange={(e) => apply({ kind: "hashtags", value: Number(e.target.value) })} data-testid="dist-opt-hashtags" />
          <span className="w-6 text-right text-sm tabular-nums">{options.hashtags.max}</span>
        </div>
        {provider === "instagram" ? <p className="text-xs text-muted-foreground">Instagram: 5 tadan ortig&apos;i ishlamaydi (# belgisi yo&apos;qoladi).</p> : null}
      </div>
      )}

      {multiMedia ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="dist-opt-media" className="text-xs">Media</Label>
          <select id="dist-opt-media" className={selectClass} value={mediaKind} disabled={disabled} aria-label="Media turi" data-testid="dist-opt-media"
            onChange={(e) => apply({ kind: "mediaKind", value: e.target.value as UiMediaKind, available })}>
            {mediaChoices.map((c) => <option key={c.value} value={c.value} disabled={c.disabled} title={c.reason ?? undefined}>{c.label}{c.reason ? ` — ${c.reason}` : ""}</option>)}
          </select>
          {mediaKind === "images" ? (
            <ImageOrderPicker
              available={available}
              selected={carouselUrls}
              max={bounds.autoMax}
              min={bounds.min}
              disabled={disabled}
              label={isX ? "Rasmlar" : "Karusel rasmlari"}
              minMessage={isX ? `Kamida ${bounds.min} ta rasm tanlang (ko'pi bilan ${bounds.max})` : `Karusel uchun kamida ${bounds.min} ta rasm tanlang`}
              testId="dist-opt-carousel"
              onChange={(urls) => apply(carouselChangeFor(urls, available))}
            />
          ) : null}
          {mediaKind === "video" ? (
            media?.video ? (
              <div className="flex flex-col gap-0.5 text-xs text-muted-foreground" data-testid="dist-opt-reel-info">
                <span>{reelVideoLine(media.video)}</span>
                {reelAspectNotice(media.video, provider) ? <span className="text-amber-700 dark:text-amber-300" data-testid="dist-opt-reel-aspect">{reelAspectNotice(media.video, provider)}</span> : null}
                {isX ? <span data-testid="dist-opt-x-video-note">Video X&apos;ga bo&apos;laklab yuklanadi (<span>{`≤ ${X_VIDEO_MAX_SECONDS} s, ≤ 512 MB, H.264/AAC`}</span>; tasdiqlanmagan) va birinchi tvitga qo&apos;shiladi.</span> : isThreads ? <span>Video o&apos;z nisbatida yuboriladi (kesilmaydi).</span> : <span>Reel ayni paytda lentaga ham chiqadi.</span>}
              </div>
            ) : (
              <p className="text-xs text-destructive" data-testid="dist-opt-reel-missing">Postda asosiy video yo&apos;q — {isThreads || isX ? "video" : "Reel"} yuborib bo&apos;lmaydi.</p>
            )
          ) : null}
        </div>
      ) : null}

      {imageSupported && (!multiMedia || mediaKind === "image") ? (
        <div className="flex flex-col gap-1.5">
          <Label className="text-xs">Rasm</Label>
          <select className={selectClass} value={image} disabled={disabled} aria-label="Rasm tanlovi" data-testid="dist-opt-image"
            onChange={(e) => apply({ kind: "image", value: e.target.value as (typeof DISTRIBUTION_IMAGE_CHOICES)[number] })}>
            {DISTRIBUTION_IMAGE_CHOICES.map((k) => <option key={k} value={k}>{IMAGE_CHOICE_LABEL[k]}</option>)}
          </select>
        </div>
      ) : null}

      {chainSupported ? (
        <div className="flex flex-col gap-2" data-testid={isThreads ? "dist-threads-chain" : "dist-x-thread"}>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={threadOn} disabled={threadDisabled} onChange={(e) => apply({ kind: "threadEnabled", value: e.target.checked })} data-testid={isThreads ? "dist-threads-chain-toggle" : "dist-x-thread-toggle"} />
            <span>
              <span className="font-medium">Zanjir (thread)</span>
              {isThreads ? (
                <span className="block text-xs text-muted-foreground">Matn ketma-ket javob postlariga bo&apos;linadi: «---» satri — yangi post; 500 dan uzun qism o&apos;zi bo&apos;linadi (ko&apos;pi bilan {threadMaxParts} ta). O&apos;chiq bo&apos;lsa — bitta post.</span>
              ) : (
                <span className="block text-xs text-muted-foreground">Matn ketma-ket javob tvitlariga bo&apos;linadi: «---» satri — yangi tvit; 280 dan uzun qism o&apos;zi bo&apos;linadi (ko&apos;pi bilan {threadMaxParts} ta). O&apos;chiq bo&apos;lsa — bitta tvit.</span>
              )}
            </span>
          </label>
          {threadOn ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={options.thread?.numbering === true} disabled={threadDisabled} onChange={(e) => apply({ kind: "threadNumbering", value: e.target.checked })} data-testid={isThreads ? "dist-threads-chain-numbering" : "dist-x-thread-numbering"} />
              <span>Raqamlash (« 1/n » har bir {unit} oxiriga; hisobga olinadi)</span>
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
