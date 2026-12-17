import type { Metadata } from "next";
import { JsonLd } from "@/components/json-ld";
import { PaginationNav } from "@/components/pagination-nav";
import { PostList } from "@/components/post-list";
import { SearchForm } from "@/components/search-form";
import { TagFilterRow } from "@/components/tag-filter-row";
import { getPosts, getTags } from "@/lib/api";
import { buildHomeJsonLd } from "@/lib/json-ld";
import { site } from "@/lib/site";

export const revalidate = 60;

const HOME_DESCRIPTION = "IT, sun'iy intellekt va dasturlash haqida yozuvlar.";

const HOME_SEO_DESCRIPTION =
  "O'zbek tilidagi texnologik blog: Telegram botlar, CRM va boshqaruv tizimlari, AI agentlar, IoT va veb-ilovalar qanday qurilgani — arxitektura, qarorlar va xatolar bilan.";

type HomeSearchParams = Promise<{ tag?: string; page?: string }>;

/**
 * Bosh sahifa SEO: asosiy ko'rinish indekslanadi va o'ziga canonical.
 * `?tag=` va `?page=` variantlari dublikat bo'lmasligi uchun `noindex, follow`
 * (teg bo'yicha indekslanadigan sahifa — `/teglar/<slug>`).
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: HomeSearchParams;
}): Promise<Metadata> {
  const { tag, page } = await searchParams;
  const isFiltered = Boolean(tag) || Number(page) > 1;

  return {
    title: { absolute: `${site.name} — IT, AI va dasturlash bo'yicha o'zbekcha blog` },
    description: HOME_SEO_DESCRIPTION,
    alternates: {
      canonical: "/",
      types: { "application/rss+xml": `${site.url}/rss.xml` },
    },
    openGraph: {
      type: "website",
      url: site.url,
      title: `${site.name} — IT, AI va dasturlash bo'yicha o'zbekcha blog`,
      description: HOME_SEO_DESCRIPTION,
    },
    robots: isFiltered ? { index: false, follow: true } : { index: true, follow: true },
  };
}

export default async function HomePage({ searchParams }: { searchParams: HomeSearchParams }) {
  const { tag, page: pageParam } = await searchParams;
  const page = Number(pageParam) > 0 ? Number(pageParam) : 1;

  const [data, tags] = await Promise.all([getPosts({ tag, page }), getTags()]);
  const posts = data?.items ?? [];

  return (
    <div className="flex flex-col gap-6">
      {/* Faqat asosiy (filtrsiz, 1-sahifa) ko'rinishda — filtrlangan/sahifalangan ro'yxatlar uchun emas. */}
      {!tag && page === 1 ? <JsonLd data={buildHomeJsonLd(site, HOME_DESCRIPTION)} /> : null}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Postlar</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          IT, sun&apos;iy intellekt va dasturlash haqida yozuvlar.
        </p>
      </div>

      <SearchForm />
      <TagFilterRow tags={tags} activeSlug={tag} />

      {posts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {tag
            ? `"${tag}" mavzusida hali sarguzasht boshlanmagan.`
            : "Bu yerda hali sukunat hukmron — birinchi post tez orada chiqadi."}
        </p>
      ) : (
        <>
          <PostList posts={posts} />
          <PaginationNav
            basePath="/"
            baseQuery={{ tag }}
            page={page}
            hasMore={data?.hasMore ?? false}
          />
        </>
      )}
    </div>
  );
}
