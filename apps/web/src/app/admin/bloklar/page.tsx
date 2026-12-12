import { headers } from "next/headers";
import Link from "next/link";
import type { Metadata } from "next";
import { TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { BansTable } from "@/components/admin/bans-table";
import { Button } from "@/components/ui/button";
import { requireAdminPage } from "@/lib/admin-guard";
import { getAdminBans } from "@/lib/api";

export const metadata: Metadata = { title: "Bloklar" };

export default async function AdminBansPage() {
  const headersList = await headers();
  await requireAdminPage(headersList.get("cookie"));
  const data = await getAdminBans(headersList.get("cookie"));

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Bloklar</h1>
        <p className="mt-1 text-sm text-muted-foreground">Fikr bildirishdan bloklangan qurilmalar.</p>
      </div>

      {data ? (
        <BansTable initialBans={data.items} />
      ) : (
        <EmptyState
          icon={TriangleAlert}
          message="Bloklarni yuklab bo'lmadi. Server bilan aloqa yo'q yoki xatolik yuz berdi."
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/bloklar">Qayta urinish</Link>
            </Button>
          }
        />
      )}
    </div>
  );
}
