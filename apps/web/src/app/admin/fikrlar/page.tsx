import { headers } from "next/headers";
import Link from "next/link";
import type { Metadata } from "next";
import { TriangleAlert } from "lucide-react";
import { CommentFilters } from "@/components/admin/comment-filters";
import { CommentsFeed } from "@/components/admin/comments-feed";
import { EmptyState } from "@/components/admin/empty-state";
import { Button } from "@/components/ui/button";
import { PaginationNav } from "@/components/pagination-nav";
import { commentsHref, hasActiveFilters, type StatusTab } from "@/lib/admin-comments";
import { requireAdminPage } from "@/lib/admin-guard";
import { getAdminCommentPosts, getAdminComments } from "@/lib/api";

export const metadata: Metadata = { title: "Fikrlar" };

const STATUS_VALUES = ["all", "pending", "visible", "hidden", "deleted"] as const;

function isStatusFilter(value: string | undefined): value is StatusTab {
  return !!value && (STATUS_VALUES as readonly string[]).includes(value);
}

const SOURCE_VALUES = ["all", "web", "telegram"] as const;
type SourceFilter = (typeof SOURCE_VALUES)[number];

function isSourceFilter(value: string | undefined): value is SourceFilter {
  return !!value && (SOURCE_VALUES as readonly string[]).includes(value);
}

export default async function AdminCommentsPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    source?: string;
    postId?: string;
    q?: string;
    from?: string;
    to?: string;
    page?: string;
  }>;
}) {
  const { status: statusParam, source: sourceParam, postId, q, from, to, page: pageParam } = await searchParams;
  const status = isStatusFilter(statusParam) ? statusParam : "all";
  const source = isSourceFilter(sourceParam) ? sourceParam : "all";
  const page = Number(pageParam) > 0 ? Number(pageParam) : 1;

  const headersList = await headers();
  const cookie = headersList.get("cookie");
  await requireAdminPage(cookie);

  const [data, postsData] = await Promise.all([
    getAdminComments({ status, source, postId, q, from, to, page, limit: 20 }, cookie),
    getAdminCommentPosts(cookie),
  ]);

  const posts = postsData?.items ?? [];
  const sourceCounts = data?.sourceCounts ?? { all: 0, web: 0, telegram: 0 };
  const query = { status, source, postId, q, from, to };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Fikrlar</h1>
        <CommentFilters posts={posts} query={query} sourceCounts={sourceCounts} />
      </div>

      {data ? (
        <div className="max-w-3xl">
          <CommentsFeed
            initialItems={data.items}
            initialCounts={data.counts}
            query={query}
            tab={status}
            filtersActive={hasActiveFilters(query)}
          />
        </div>
      ) : (
        <EmptyState
          icon={TriangleAlert}
          message="Fikrlarni yuklab bo'lmadi. Server bilan aloqa yo'q yoki xatolik yuz berdi."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href={commentsHref({ ...query, page })}>Qayta urinish</Link>
            </Button>
          }
        />
      )}

      {data ? (
        <PaginationNav
          basePath="/admin/fikrlar"
          baseQuery={{ status: status !== "all" ? status : undefined, source: source !== "all" ? source : undefined, postId, q, from, to }}
          page={page}
          hasMore={data.hasMore}
        />
      ) : null}
    </div>
  );
}
