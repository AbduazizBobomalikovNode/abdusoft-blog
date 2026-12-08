"use client";

import { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Server chegarasining standart qiymati (`MAIN_VIDEO_MAX_BYTES`, 300 MB). Aniq chegarani server tekshiradi; bu — tez mijoz tekshiruvi. */
export const MAIN_VIDEO_MAX_BYTES = 300 * 1024 * 1024;

/** Mijoz tomonidan oldindan tekshirish: faqat MP4 va hajm. Xato matni yoki `null`. (Haqiqiy tekshiruv serverda, fayl baytlari bo'yicha.) */
export function validateVideoFile(file: { name: string; type: string; size: number }, maxBytes: number = MAIN_VIDEO_MAX_BYTES): string | null {
  const looksMp4 = file.type === "video/mp4" || (file.type === "" && /\.mp4$/i.test(file.name));
  if (!looksMp4) return "Faqat MP4 (H.264) fayl qabul qilinadi";
  if (file.size <= 0) return "Fayl bo'sh";
  if (file.size > maxBytes) return `Fayl juda katta: ${Math.round(file.size / 1024 / 1024)} MB (eng ko'pi bilan ${Math.floor(maxBytes / 1024 / 1024)} MB)`;
  return null;
}

/** "Asosiy video" kartasi ostidagi yuklash tugmasi: faylni tanlaydi, tekshiradi, `onUpload` orqali yuklaydi (progress 0..1). */
export function MainVideoUpload({
  hasVideo,
  disabled = false,
  onUpload,
  onError,
}: {
  hasVideo: boolean;
  disabled?: boolean;
  onUpload: (file: File, onProgress: (fraction: number) => void) => Promise<void>;
  onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const busy = progress !== null;

  async function pick(file: File | undefined) {
    if (!file) return;
    const problem = validateVideoFile(file);
    if (problem) {
      onError(problem);
      return;
    }
    setProgress(0);
    try {
      await onUpload(file, setProgress);
    } finally {
      setProgress(null);
    }
  }

  return (
    <div className="flex flex-col gap-1.5" data-editor-field="main-video-upload">
      <input
        ref={input}
        type="file"
        accept="video/mp4"
        className="hidden"
        data-testid="main-video-upload-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void pick(file);
        }}
      />
      <Button type="button" size="sm" variant="outline" className="self-start max-md:h-11" disabled={disabled || busy} data-testid="main-video-upload-button" onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
        {busy ? (progress < 1 ? `Yuklanmoqda… ${Math.round(progress * 100)}%` : "Tekshirilmoqda…") : hasVideo ? "Videoni almashtirish (MP4)" : "O'z videomni yuklash (MP4)"}
      </Button>
      {busy ? <progress className="h-1.5 w-full" value={Math.round(progress * 100)} max={100} aria-label="Video yuklanishi" /> : null}
      <p className="text-xs text-muted-foreground">MP4 (H.264, AAC), eng ko&apos;pi 300 MB. Post sahifasida muqova o&apos;rnida ko&apos;rsatiladi.</p>
    </div>
  );
}
