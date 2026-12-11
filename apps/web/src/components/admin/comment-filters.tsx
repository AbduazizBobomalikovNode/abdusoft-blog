"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { AdminCommentPostOption } from "@blog/shared";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { commentsHref, hasActiveFilters, type CommentQuery } from "@/lib/admin-comments";
import { cn } from "@/lib/utils";

const SEARCH_DEBOUNCE_MS = 350;
const SEARCH_MAX = 200;

function toDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

type TimePreset = "all" | "today" | "7d" | "30d" | "custom";

function presetFor(from?: string, to?: string): TimePreset {
  if (!from && !to) return "all";
  const today = toDateOnly(new Date());
  if (from === today && to === today) return "today";
  if (to === today && from) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    if (days === 6) return "7d";
    if (days === 29) return "30d";
  }
  return "custom";
}

function rangeForPreset(preset: TimePreset): { from?: string; to?: string } {
  if (preset === "all") return {};
  const today = new Date();
  const to = toDateOnly(today);
  if (preset === "today") return { from: to, to };
  const days = preset === "7d" ? 6 : preset === "30d" ? 29 : 0;
  const from = new Date(today);
  from.setDate(from.getDate() - days);
  return { from: toDateOnly(from), to };
}

/** Izohi bor postlar bo'yicha qidiriladigan combobox (kutilayotganlar soni sarlavha yonida). */
function PostCombobox({
  posts,
  value,
  onChange,
}: {
  posts: AdminCommentPostOption[];
  value?: string;
  onChange: (postId: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = posts.find((post) => post.id === value);
  const label = value ? (selected?.title ?? "Tanlangan post") : "Barcha postlar";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label="Post bo'yicha filtr"
          className="w-56 justify-between max-md:h-10 max-md:w-full"
        >
          <span className="truncate">{label}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <Command>
          <CommandInput placeholder="Post qidirish…" aria-label="Post qidirish" />
          <CommandList>
            <CommandEmpty>Post topilmadi.</CommandEmpty>
            <CommandItem
              value="__all__ barcha postlar"
              onSelect={() => {
                setOpen(false);
                onChange(undefined);
              }}
            >
              <Check className={cn("size-4", value ? "opacity-0" : "opacity-100")} />
              Barcha postlar
            </CommandItem>
            {posts.map((post) => (
              <CommandItem
                key={post.id}
                value={`${post.title} ${post.id}`}
                onSelect={() => {
                  setOpen(false);
                  onChange(post.id);
                }}
              >
                <Check className={cn("size-4 shrink-0", value === post.id ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0 flex-1 truncate">{post.title}</span>
                {post.pending > 0 ? (
                  <span className="rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-black" title="Tasdiq kutmoqda">
                    {post.pending}
                  </span>
                ) : null}
                <span className="text-xs text-muted-foreground">{post.total}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function CommentFilters({
  posts,
  query,
  sourceCounts,
}: {
  posts: AdminCommentPostOption[];
  /** Joriy URL filtrlari (status ham shu yerda). */
  query: CommentQuery;
  sourceCounts?: { all: number; web: number; telegram: number };
}) {
  const router = useRouter();
  const source = query.source ?? "all";
  const urlQ = query.q ?? "";
  const [search, setSearch] = useState(urlQ);
  const [prevUrlQ, setPrevUrlQ] = useState(urlQ);

  // URL'dan tashqaridan o'zgarsa (masalan "Filtrlarni tozalash") input'ni moslaymiz.
  if (urlQ !== prevUrlQ) {
    setPrevUrlQ(urlQ);
    setSearch(urlQ);
  }

  // Debounce: yozish to'xtagach URL yangilanadi (sahifa 1-ga qaytadi).
  useEffect(() => {
    const next = search.trim();
    if (next === urlQ) return;
    const id = setTimeout(() => {
      router.replace(commentsHref(query, { q: next || undefined, page: undefined }));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
    // `query` har renderda yangi obyekt — kerakli qismlari bilan bog'laymiz.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, urlQ, router, query.status, query.source, query.postId, query.from, query.to]);

  function navigate(overrides: CommentQuery) {
    router.push(commentsHref(query, { ...overrides, page: undefined }));
  }

  const activePreset = presetFor(query.from, query.to);
  const filtersActive = hasActiveFilters(query);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="search"
        value={search}
        maxLength={SEARCH_MAX}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Qidirish…"
        aria-label="Fikrlarni qidirish"
        className="w-48 max-md:h-10 max-md:w-full"
      />

      <PostCombobox posts={posts} value={query.postId} onChange={(postId) => navigate({ postId })} />

      <Select value={source} onValueChange={(value) => navigate({ source: value === "all" ? undefined : value })}>
        <SelectTrigger size="sm" className="w-40 max-md:h-10" aria-label="Manba">
          <SelectValue placeholder="Manba" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Manba: Hammasi{sourceCounts ? ` (${sourceCounts.all})` : ""}</SelectItem>
          <SelectItem value="web">Web{sourceCounts ? ` (${sourceCounts.web})` : ""}</SelectItem>
          <SelectItem value="telegram">Telegram{sourceCounts ? ` (${sourceCounts.telegram})` : ""}</SelectItem>
        </SelectContent>
      </Select>

      <Select value={activePreset} onValueChange={(value) => navigate(rangeForPreset(value as TimePreset))}>
        <SelectTrigger size="sm" className="w-36 max-md:h-10" aria-label="Vaqt">
          <SelectValue placeholder="Vaqt" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Hammasi</SelectItem>
          <SelectItem value="today">Bugun</SelectItem>
          <SelectItem value="7d">7 kun</SelectItem>
          <SelectItem value="30d">30 kun</SelectItem>
          <SelectItem value="custom">Boshqa oraliq…</SelectItem>
        </SelectContent>
      </Select>

      {activePreset === "custom" ? (
        <div className="flex items-center gap-1.5">
          <Input
            type="date"
            aria-label="Boshlanish sanasi"
            defaultValue={query.from}
            className="w-36"
            onChange={(e) => navigate({ from: e.target.value || undefined })}
          />
          <span className="text-xs text-muted-foreground">—</span>
          <Input
            type="date"
            aria-label="Tugash sanasi"
            defaultValue={query.to}
            className="w-36"
            onChange={(e) => navigate({ to: e.target.value || undefined })}
          />
        </div>
      ) : null}

      {filtersActive ? (
        <Button
          variant="ghost"
          size="sm"
          className="max-md:h-10"
          onClick={() => router.push(commentsHref({ status: query.status }))}
        >
          <X />
          Filtrlarni tozalash
        </Button>
      ) : null}
    </div>
  );
}
