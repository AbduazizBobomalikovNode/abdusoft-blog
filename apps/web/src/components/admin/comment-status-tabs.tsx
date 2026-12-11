import Link from "next/link";
import type { AdminCommentCounts } from "@blog/shared";
import { commentsHref, type CommentQuery, type StatusTab } from "@/lib/admin-comments";
import { cn } from "@/lib/utils";

const TABS: { value: StatusTab; label: string }[] = [
  { value: "all", label: "Hammasi" },
  { value: "pending", label: "Kutilmoqda" },
  { value: "visible", label: "Ko'rinadigan" },
  { value: "hidden", label: "Yashirilgan" },
  { value: "deleted", label: "O'chirilgan" },
];

/** Status tablari: sanoqlar filtrlarga (post/qidiruv/sana) bog'liq; kutilayotganlar ajratib ko'rsatiladi. */
export function CommentStatusTabs({
  active,
  counts,
  query,
}: {
  active: StatusTab;
  counts: AdminCommentCounts;
  query: CommentQuery;
}) {
  return (
    <nav aria-label="Fikrlar holati" className="flex flex-wrap gap-1.5 border-b border-border pb-3">
      {TABS.map((tab) => {
        const isActive = active === tab.value;
        const highlight = tab.value === "pending" && counts.pending > 0;

        return (
          <Link
            key={tab.value}
            href={commentsHref(query, { status: tab.value, page: undefined })}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex items-center rounded-full border px-3 py-1 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11",
              isActive
                ? "border-foreground bg-foreground text-background"
                : "border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              highlight && !isActive && "border-amber-500/60 text-foreground",
            )}
          >
            {tab.label}{" "}
            <span
              className={cn(
                "ml-1",
                highlight && !isActive ? "rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-black" : "opacity-60",
              )}
            >
              {counts[tab.value]}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
