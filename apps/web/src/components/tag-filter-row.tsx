import Link from "next/link";
import { cn } from "@/lib/utils";
import type { TagWithCount } from "@blog/shared";

/** Doim ko'rinadigan teglar soni; qolganlari "Yana N ta" ostida yig'iladi. */
const VISIBLE_LIMIT = 12;

const CHIP = "rounded-full border px-2.5 py-1 font-mono text-xs";
const CHIP_IDLE =
  "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground";
const CHIP_ACTIVE = "border-foreground bg-foreground text-background";

/**
 * Bosh sahifadagi teg bo'yicha filtr chiplari — link-based (?tag=), server component.
 * Faqat posti bor teglar ko'rsatiladi (eng ko'p postlilar birinchi). Teglar ko'p bo'lsa,
 * ortiqchasi JS'siz <details> ichida yig'iladi, shuning uchun UI qatorlarga to'lib ketmaydi.
 */
export function TagFilterRow({
  tags,
  activeSlug,
}: {
  tags: TagWithCount[];
  activeSlug?: string;
}) {
  const withPosts = tags
    .filter((tag) => tag.postsCount > 0 || tag.slug === activeSlug)
    .sort((a, b) => b.postsCount - a.postsCount || a.name.localeCompare(b.name));

  if (withPosts.length === 0) return null;

  const visible = withPosts.slice(0, VISIBLE_LIMIT);
  const hidden = withPosts.slice(VISIBLE_LIMIT);
  const activeIsHidden = hidden.some((tag) => tag.slug === activeSlug);

  const renderChip = (tag: TagWithCount) => (
    <Link
      key={tag.id}
      href={`/?tag=${tag.slug}`}
      className={cn(CHIP, activeSlug === tag.slug ? CHIP_ACTIVE : CHIP_IDLE)}
    >
      {tag.name} <span className="opacity-60">{tag.postsCount}</span>
    </Link>
  );

  return (
    <nav aria-label="Teglar bo'yicha filtr" className="flex flex-wrap items-start gap-1.5">
      <Link href="/" className={cn(CHIP, !activeSlug ? CHIP_ACTIVE : CHIP_IDLE)}>
        Hammasi
      </Link>
      {visible.map(renderChip)}
      {hidden.length > 0 && (
        <details open={activeIsHidden} className="group open:basis-full">
          <summary
            className={cn(
              CHIP,
              CHIP_IDLE,
              "inline-block cursor-pointer list-none select-none border-dashed [&::-webkit-details-marker]:hidden",
            )}
          >
            <span className="group-open:hidden">Yana {hidden.length} ta</span>
            <span className="hidden group-open:inline">Yig&apos;ish</span>
          </summary>
          <div className="mt-1.5 flex flex-wrap gap-1.5">{hidden.map(renderChip)}</div>
        </details>
      )}
    </nav>
  );
}
