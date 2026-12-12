import { headers } from "next/headers";
import Link from "next/link";
import type { Metadata } from "next";
import { TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { TagsTable } from "@/components/admin/tags-table";
import { Button } from "@/components/ui/button";
import { requireAdminPage } from "@/lib/admin-guard";
import { getAdminTags } from "@/lib/api";

export const metadata: Metadata = { title: "Teglar" };

export default async function AdminTagsPage() {
  const headersList = await headers();
  await requireAdminPage(headersList.get("cookie"));
  const tags = await getAdminTags(headersList.get("cookie"));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Teglar</h1>
        <p className="mt-1 text-sm text-muted-foreground">Postlarni mavzu bo&apos;yicha guruhlash uchun teglar.</p>
      </div>

      {tags ? (
        <TagsTable initialTags={tags} />
      ) : (
        <EmptyState
          icon={TriangleAlert}
          message="Teglarni yuklab bo'lmadi. Server bilan aloqa yo'q yoki xatolik yuz berdi."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/teglar">Qayta urinish</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
