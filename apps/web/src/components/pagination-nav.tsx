import Link from "next/link";

interface PaginationNavProps {
  /** Joriy sahifa uchun URLSearchParams asosidagi bazaviy query (page'siz). */
  baseQuery: Record<string, string | undefined>;
  basePath: string;
  page: number;
  hasMore: boolean;
  /** Admin ro'yxatlari: 2-sahifadan boshlab "Oldingi" havolasi ham ko'rinadi (ommaviy saytda o'chiq). */
  showPrevious?: boolean;
}

function buildHref(basePath: string, query: Record<string, string | undefined>, page: number) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) search.set(key, value);
  }
  if (page > 1) search.set("page", String(page));
  const qs = search.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/** "Yana yuklash" — keyingi sahifaga server-rendered link (JS'siz ishlaydi). */
export function PaginationNav({ baseQuery, basePath, page, hasMore, showPrevious = false }: PaginationNavProps) {
  const hasPrevious = showPrevious && page > 1;
  if (!hasMore && !hasPrevious) return null;

  return (
    <nav aria-label="Sahifalar" className="flex justify-center gap-2 pt-2">
      {hasPrevious ? (
        <Link
          href={buildHref(basePath, baseQuery, page - 1)}
          rel="prev"
          className="rounded-full border border-border px-4 py-1.5 font-mono text-sm text-muted-foreground hover:border-foreground/30 hover:text-foreground max-md:min-h-10 max-md:leading-7"
        >
          Oldingi
        </Link>
      ) : null}
      {hasMore ? (
        <Link
          href={buildHref(basePath, baseQuery, page + 1)}
          rel="next"
          className="rounded-full border border-border px-4 py-1.5 font-mono text-sm text-muted-foreground hover:border-foreground/30 hover:text-foreground max-md:min-h-10 max-md:leading-7"
        >
          {hasPrevious ? "Keyingi" : "Yana yuklash"}
        </Link>
      ) : null}
    </nav>
  );
}
