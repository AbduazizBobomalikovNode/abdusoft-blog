import Link from "next/link";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { FileText, MessageCircle, TriangleAlert, ThumbsDown, ThumbsUp, Eye as EyeIcon } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { PaginationNav } from "@/components/pagination-nav";
import { NewPostButton } from "@/components/admin/new-post-button";
import { PostRowActions } from "@/components/admin/post-row-actions";
import { PostChannelChoiceHint, PostChannelPlanHint, PostStatusBadge } from "@/components/admin/post-status-badge";
import { PostStatusTabs } from "@/components/admin/post-status-tabs";
import { TrashList } from "@/components/admin/trash-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getAdminPosts, getAdminTrash, getMe } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Postlar" };

const STATUS_VALUES = [
  "all",
  "draft",
  "in_review",
  "changes_requested",
  "scheduled",
  "published",
  "archived",
] as const;
type StatusFilter = (typeof STATUS_VALUES)[number];

function isStatusFilter(value: string | undefined): value is StatusFilter {
  return !!value && (STATUS_VALUES as readonly string[]).includes(value);
}

export default async function AdminPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  const { status: statusParam, q, page: pageParam } = await searchParams;
  const status = isStatusFilter(statusParam) ? statusParam : "all";
  const wantsTrash = statusParam === "trash";
  const page = Number(pageParam) > 0 ? Number(pageParam) : 1;

  const headersList = await headers();
  const cookie = headersList.get("cookie");
  // Savat so'rovi ham parallel ketadi: xodimga API 403 qaytaradi (ApiError) — u natijasi ishlatilmaydi.
  const trashPage = wantsTrash ? page : 1;
  const [data, me, trashResult] = await Promise.all([
    getAdminPosts({ status, q, page, limit: 20 }, cookie),
    getMe(cookie),
    getAdminTrash({ page: trashPage, limit: wantsTrash ? 20 : 1 }, cookie).catch(() => null),
  ]);
  const isAdmin = me?.role === "admin";
  // Savat faqat admin uchun (API ham xodimga 403 beradi); xodim `?status=trash` yozsa — oddiy ro'yxat.
  const showTrash = isAdmin && wantsTrash;
  const trash = isAdmin ? trashResult : null;
  const posts = data?.items ?? [];
  const retryHref = (() => {
    const search = new URLSearchParams();
    if (showTrash) search.set("status", "trash");
    else if (status !== "all") search.set("status", status);
    if (q && !showTrash) search.set("q", q);
    if (page > 1) search.set("page", String(page));
    const qs = search.toString();
    return qs ? `/admin/postlar?${qs}` : "/admin/postlar";
  })();
  const loadError = (
    <EmptyState
      icon={TriangleAlert}
      message="Postlarni yuklab bo'lmadi. Server bilan aloqa yo'q yoki xatolik yuz berdi."
      action={
        <Button asChild variant="outline" size="sm">
          <Link href={retryHref}>Qayta urinish</Link>
        </Button>
      }
    />
  );
  const totals = data?.totals ?? {
    all: 0,
    draft: 0,
    in_review: 0,
    changes_requested: 0,
    scheduled: 0,
    published: 0,
    archived: 0,
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Postlar</h1>
          <p className="mt-1 text-sm text-muted-foreground">Barcha postlaringizni boshqaring.</p>
        </div>
        <div className="flex items-center gap-2">
          {showTrash ? null : (
          <form action="/admin/postlar" method="get" className="flex items-center gap-2">
            {status !== "all" ? <input type="hidden" name="status" value={status} /> : null}
            <Input
              type="search"
              name="q"
              placeholder="Qidirish…"
              defaultValue={q}
              aria-label="Postlarni qidirish"
              className="w-48"
            />
          </form>
          )}
          <NewPostButton />
        </div>
      </div>

      <PostStatusTabs
        active={showTrash ? "trash" : status}
        totals={totals}
        q={showTrash ? undefined : q}
        trashCount={isAdmin ? (trash?.total ?? 0) : undefined}
      />

      {showTrash ? (
        <>
          <p className="text-sm text-muted-foreground">
            O&apos;chirilgan postlar shu yerda saqlanadi — tiklash mumkin. &quot;Butunlay o&apos;chirish&quot; dan keyin qaytarib bo&apos;lmaydi.
          </p>
          {trash ? <TrashList items={trash.items} isAdmin={isAdmin} /> : loadError}
        </>
      ) : data === null ? (
        loadError
      ) : posts.length === 0 ? (
        <EmptyState
          icon={FileText}
          message="Bu bo'limda hali postlar yo'q."
          action={q || status !== "all" ? undefined : <NewPostButton />}
        />
      ) : (
        <>
          {/* Mobil kartalar — jadval torgina ekranda tor va o'qib bo'lmaydigan bo'lgani uchun */}
          <div className="flex flex-col gap-2 md:hidden">
            {posts.map((post) => (
              <div key={post.id} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/admin/postlar/${post.id}`} className="line-clamp-2 min-w-0 flex-1 text-sm font-medium">
                    {post.pinned ? "📌 " : ""}
                    {post.title}
                  </Link>
                  <PostRowActions post={post} isAdmin={isAdmin} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PostStatusBadge status={post.status} />
                  <PostChannelPlanHint status={post.status} hasChannelPlan={post.hasChannelPlan} />
                  <PostChannelChoiceHint hasChannelChoice={post.hasChannelChoice} />
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatDateTime(post.publishedAt ?? post.scheduledAt ?? post.updatedAt)}
                  </span>
                  {isAdmin && post.createdBy ? (
                    <span className="text-xs text-muted-foreground">· {post.createdBy.name ?? "Xodim"}</span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <EyeIcon className="size-3.5" /> {post.counts.views}
                  </span>
                  <span className="flex items-center gap-1">
                    <ThumbsUp className="size-3.5" /> {post.counts.likes}
                  </span>
                  <span className="flex items-center gap-1">
                    <ThumbsDown className="size-3.5" /> {post.counts.dislikes}
                  </span>
                  <span className="flex items-center gap-1">
                    <MessageCircle className="size-3.5" /> {post.counts.comments}
                  </span>
                </div>
                {post.status === "changes_requested" && post.reviewNote ? (
                  <p className="rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-400">
                    {post.reviewNote}
                  </p>
                ) : null}
                {post.tags.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {post.tags.map((tag) => (
                      <span
                        key={tag.id}
                        className="rounded-full border border-border px-1.5 py-0.5 text-[0.65rem] text-muted-foreground"
                      >
                        {tag.name}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          {/* Desktop jadval */}
          <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sarlavha</TableHead>
                <TableHead>Holat</TableHead>
                {isAdmin ? <TableHead>Yozgan</TableHead> : null}
                <TableHead>Sana</TableHead>
                <TableHead>Ko&apos;rsatkichlar</TableHead>
                <TableHead>Teglar</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {posts.map((post) => (
                <TableRow key={post.id} className="group">
                  <TableCell className="max-w-64">
                    <Link
                      href={`/admin/postlar/${post.id}`}
                      title={post.title}
                      className="block truncate font-medium hover:underline"
                    >
                      {post.pinned ? "📌 " : ""}
                      {post.title}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <PostStatusBadge status={post.status} />
                      <PostChannelPlanHint status={post.status} hasChannelPlan={post.hasChannelPlan} />
                  <PostChannelChoiceHint hasChannelChoice={post.hasChannelChoice} />
                    </div>
                  </TableCell>
                  {isAdmin ? (
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {post.createdBy?.name ?? "—"}
                    </TableCell>
                  ) : null}
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                    {formatDateTime(post.publishedAt ?? post.scheduledAt ?? post.updatedAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <EyeIcon className="size-3.5" /> {post.counts.views}
                      </span>
                      <span className="flex items-center gap-1">
                        <ThumbsUp className="size-3.5" /> {post.counts.likes}
                      </span>
                      <span className="flex items-center gap-1">
                        <ThumbsDown className="size-3.5" /> {post.counts.dislikes}
                      </span>
                      <span className="flex items-center gap-1">
                        <MessageCircle className="size-3.5" /> {post.counts.comments}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex max-w-40 flex-wrap gap-1">
                      {post.tags.map((tag) => (
                        <span
                          key={tag.id}
                          className="rounded-full border border-border px-1.5 py-0.5 text-[0.65rem] text-muted-foreground"
                        >
                          {tag.name}
                        </span>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    <PostRowActions post={post} isAdmin={isAdmin} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        </>
      )}

      {showTrash ? (
        trash ? (
          <PaginationNav
            basePath="/admin/postlar"
            baseQuery={{ status: "trash" }}
            page={page}
            hasMore={trash.hasMore}
            showPrevious
          />
        ) : null
      ) : data ? (
        <PaginationNav
          basePath="/admin/postlar"
          baseQuery={{ status: status !== "all" ? status : undefined, q }}
          page={page}
          hasMore={data.hasMore}
          showPrevious
        />
      ) : null}
    </div>
  );
}
