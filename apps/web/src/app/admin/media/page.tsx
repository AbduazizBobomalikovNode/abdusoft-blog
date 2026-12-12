import { headers } from "next/headers";
import Link from "next/link";
import type { Metadata } from "next";
import { TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { MediaGrid } from "@/components/admin/media-grid";
import { Button } from "@/components/ui/button";
import { getAdminMedia } from "@/lib/api";

export const metadata: Metadata = { title: "Media" };

const PAGE_LIMIT = 60;

export default async function AdminMediaPage() {
  const headersList = await headers();
  const data = await getAdminMedia({ page: 1, limit: PAGE_LIMIT }, headersList.get("cookie"));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Media</h1>
        <p className="mt-1 text-sm text-muted-foreground">Rasmlarni yuklang va boshqaring.</p>
      </div>

      {data ? (
        <MediaGrid initialItems={data.items} initialHasMore={data.hasMore} />
      ) : (
        <EmptyState
          icon={TriangleAlert}
          message="Mediani yuklab bo'lmadi. Server bilan aloqa yo'q yoki xatolik yuz berdi."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/media">Qayta urinish</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
