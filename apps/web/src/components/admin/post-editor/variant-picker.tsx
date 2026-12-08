"use client";

import type { DistributionChoiceDto, DistributionPresetPreview } from "@blog/shared";
import { Button } from "@/components/ui/button";
import { PRESET_TONE_CLASS, choiceActionLabel, isChosenPreset, presetCardView } from "@/lib/distribution-variants";
import { cn } from "cn";

interface Props {
  /** `null` — hali yuklanmoqda. */
  presets: DistributionPresetPreview[] | null;
  choice: DistributionChoiceDto | null;
  /** Tahrirlagichga yuklangan preset (bo'lsa). Nomli versiya tanlangan bo'lsa `null`. */
  activeKey: string | null;
  disabled: boolean;
  /** Preset almashtirish tasdiqlanishini kutmoqda (saqlanmagan qo'lda matn bor). */
  pendingKey: string | null;
  onPick: (key: string) => void;
  onConfirmPending: () => void;
  onCancelPending: () => void;
  onChoose: (key: string) => void;
  onClearChoice: () => void;
  onCustom: () => void;
  canCustom: boolean;
  /** Preset sozlamalari yoki matni o'zgartirilgan: asosiy qilish uchun avval "Custom qilish". */
  modified: boolean;
}

/** Nomli versiyalar qatori ustidagi preset kartalari: nom, uzunlik N/chegara, havola, hashtag soni va tekshiruv holati. */
export function VariantPicker({ presets, choice, activeKey, disabled, pendingKey, onPick, onConfirmPending, onCancelPending, onChoose, onClearChoice, onCustom, canCustom, modified }: Props) {
  if (presets === null) return <div className="h-20 animate-pulse rounded-md bg-muted" aria-busy data-testid="dist-presets-loading" />;
  if (presets.length === 0) return null;
  const active = presets.find((p) => p.key === activeKey) ?? null;
  const chosen = active ? isChosenPreset(choice, active.key) : false;
  const pending = presets.find((p) => p.key === pendingKey) ?? null;

  return (
    <div className="flex flex-col gap-2" data-testid="dist-presets">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Tayyor variantlar</span>
        <span className="text-[11px] text-muted-foreground">Har safar hisoblanadi, saqlanmaydi</span>
      </div>
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="Tayyor variantlar">
        {presets.map((p) => {
          const v = presetCardView(p);
          const isActive = p.key === activeKey;
          return (
            <button key={p.key} type="button" disabled={disabled} aria-pressed={isActive} onClick={() => onPick(p.key)} data-testid={`dist-preset-${p.key}`} title={p.description}
              className={cn("flex min-w-0 flex-col gap-1 rounded-lg border p-2 text-left text-xs disabled:opacity-60", isActive ? "border-foreground/50 bg-background shadow-sm" : "border-border bg-muted/40 hover:bg-muted")}>
              <span className="flex items-center gap-1.5">
                <span className={cn("size-2 shrink-0 rounded-full", PRESET_TONE_CLASS[v.tone])} title={v.toneLabel} aria-label={v.toneLabel} />
                <span className="min-w-0 truncate text-sm font-medium">{v.label}</span>
                {isChosenPreset(choice, p.key) ? <span className="ml-auto rounded bg-emerald-500/15 px-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300" data-testid="dist-preset-chosen">Asosiy</span> : null}
              </span>
              <span className={cn("tabular-nums", v.over ? "font-medium text-destructive" : "text-muted-foreground")} data-testid={`dist-preset-counter-${p.key}`}>{v.counter}</span>
              <span className="truncate text-muted-foreground">{v.linkLabel} · {v.hashtagLabel}</span>
            </button>
          );
        })}
      </div>

      {pending ? (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" role="alertdialog" aria-label="Matn almashtirishni tasdiqlash" data-testid="dist-preset-confirm">
          <p>Qo&apos;lda tahrirlangan, saqlanmagan matn bor. «{pending.label}» ni yuklasangiz u o&apos;chadi. Davom etilsinmi?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" onClick={onConfirmPending} data-testid="dist-preset-confirm-yes">Ha, almashtirish</Button>
            <Button size="xs" variant="outline" onClick={onCancelPending}>Bekor qilish</Button>
          </div>
        </div>
      ) : null}

      {active ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="dist-preset-actions">
          <span className="text-xs font-medium">{active.label}</span>
          <Button size="xs" variant={chosen ? "ghost" : "outline"} disabled={disabled || (modified && !chosen)} title={modified && !chosen ? "O'zgartirilgan variantni avval «Custom qilish» bilan saqlang" : undefined} onClick={() => (chosen ? onClearChoice() : onChoose(active.key))} data-testid="dist-preset-choose">{choiceActionLabel(chosen)}</Button>
          {canCustom ? <Button size="xs" variant="outline" disabled={disabled} onClick={onCustom} data-testid="dist-preset-custom">Custom qilish</Button> : null}
        </div>
      ) : null}
    </div>
  );
}
