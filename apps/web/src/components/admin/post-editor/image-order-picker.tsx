"use client";

import type { ChannelPostImageOption } from "@blog/shared";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "cn";

/** Tanlangan rasmlar ro'yxatiga qo'shish/olib tashlash: tartib saqlanadi, takror va chegaradan ortiq qo'shilmaydi. */
export function toggleImageUrl(selected: readonly string[], url: string, max: number): string[] {
  if (selected.includes(url)) return selected.filter((u) => u !== url);
  if (selected.length >= max) return [...selected];
  return [...selected, url];
}

/** Elementni bir qadam yuqoriga/pastga siljitadi (chegaradan chiqsa o'zgarishsiz). */
export function moveImageUrl(selected: readonly string[], idx: number, delta: -1 | 1): string[] {
  const target = idx + delta;
  if (idx < 0 || idx >= selected.length || target < 0 || target >= selected.length) return [...selected];
  const next = [...selected];
  [next[idx], next[target]] = [next[target]!, next[idx]!];
  return next;
}

function fileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || url);
  } catch {
    return url.split("/").pop() || url;
  }
}

/* eslint-disable @next/next/no-img-element -- admin ichidagi kichik rasm ko'rinishlari */
function Thumb({ url }: { url: string }) {
  return <img src={url} alt="" className="size-10 shrink-0 rounded object-cover" />;
}
/* eslint-enable @next/next/no-img-element */

interface Props {
  /** Postdagi tanlanishi mumkin rasmlar (hujjat tartibida). */
  available: ChannelPostImageOption[];
  /** Tanlanganlar (URL), tartib bilan. */
  selected: string[];
  /** Ko'pi bilan nechta. */
  max: number;
  /** Kamida nechta (kam bo'lsa xabar ko'rsatiladi). */
  min?: number;
  onChange: (next: string[]) => void;
  disabled?: boolean;
  label?: string;
  /** `min` ga yetmagandagi xabar (standart: «kamida N ta rasm tanlang»). */
  minMessage?: string;
  testId?: string;
}

/** Rasm tanlash va tartiblash (Telegram rasmli rejimi va Instagram karuseli uchun umumiy): tanlanganlar tartibli ro'yxat, qolganlari — qo'shish uchun kichik rasmlar. */
export function ImageOrderPicker({ available, selected, max, min = 1, onChange, disabled = false, label = "Rasmlar", minMessage, testId = "image-order-picker" }: Props) {
  const unselected = available.filter((i) => !selected.includes(i.url));
  const full = selected.length >= max;
  const message = minMessage ?? (min <= 1 ? "Rasmli rejim uchun kamida bitta rasm tanlang" : `Kamida ${min} ta rasm tanlang`);

  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        <span className={cn("text-xs", selected.length > max ? "text-destructive" : "text-muted-foreground")} data-testid={`${testId}-count`}>
          {selected.length} / {max}
        </span>
      </div>
      {selected.length < min ? <p className="text-xs text-destructive" data-testid={`${testId}-min`}>{message}</p> : null}
      <ul className="flex flex-col gap-1">
        {selected.map((url, idx) => (
          <li key={url} className="flex items-center gap-2 rounded-md border border-border p-1.5">
            <label className="flex items-center justify-center max-sm:min-h-11 max-sm:min-w-11">
              <input type="checkbox" checked disabled={disabled} onChange={() => onChange(toggleImageUrl(selected, url, max))} aria-label={`${fileName(url)} ni olib tashlash`} />
            </label>
            <Thumb url={url} />
            <span className="min-w-0 flex-1 truncate text-xs">
              {idx + 1}. {fileName(url)}
              {available.find((i) => i.url === url)?.kind === "cover" ? " (kover)" : ""}
            </span>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 max-sm:h-11 max-sm:min-w-11" disabled={disabled || idx === 0} onClick={() => onChange(moveImageUrl(selected, idx, -1))} aria-label="Yuqoriga">
              ↑
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 max-sm:h-11 max-sm:min-w-11" disabled={disabled || idx === selected.length - 1} onClick={() => onChange(moveImageUrl(selected, idx, 1))} aria-label="Pastga">
              ↓
            </Button>
          </li>
        ))}
      </ul>
      {unselected.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {unselected.map((img) => (
            <label key={img.url} className={cn("flex cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-border p-1", (full || disabled) && "cursor-not-allowed opacity-50")}>
              <input type="checkbox" checked={false} disabled={full || disabled} onChange={() => onChange(toggleImageUrl(selected, img.url, max))} aria-label={`${fileName(img.url)} ni qo'shish`} />
              <Thumb url={img.url} />
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
