"use client";

import { useState } from "react";
import Link from "next/link";
import { ShieldBan } from "lucide-react";
import { toast } from "sonner";
import type { BannedDevice } from "@blog/shared";
import { EmptyState } from "@/components/admin/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AdminApiError, adminApi } from "@/lib/admin-client";
import { formatDateTime } from "@/lib/format";

function shortHash(hash: string | null): string {
  if (!hash) return "—";
  return `${hash.slice(0, 10)}…`;
}

function BanRow({ ban, onRemoved }: { ban: BannedDevice; onRemoved: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function handleUnban() {
    if (busy) return;
    setBusy(true);
    try {
      await adminApi.unban(ban.id);
      toast.success("Blok olib tashlandi");
      setOpen(false);
      onRemoved(ban.id);
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "Blokni olib tashlab bo'lmadi");
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <TableRow>
      <TableCell className="font-mono text-xs">{shortHash(ban.deviceHash)}</TableCell>
      <TableCell className="font-mono text-xs">{shortHash(ban.ipHash)}</TableCell>
      <TableCell className="text-sm text-muted-foreground">{ban.reason ?? "—"}</TableCell>
      <TableCell className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(ban.createdAt)}</TableCell>
      <TableCell>
        <Button variant="outline" size="sm" className="max-md:min-h-10" onClick={() => setOpen(true)}>
          Blokdan chiqarish
        </Button>
      </TableCell>

      <AlertDialog open={open} onOpenChange={(next) => (busy ? undefined : setOpen(next))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Blokdan chiqarish</AlertDialogTitle>
            <AlertDialogDescription>Bu qurilma qaytadan fikr bildira oladi.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void handleUnban();
              }}
            >
              {busy ? "Olib tashlanmoqda…" : "Blokni olib tashlash"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TableRow>
  );
}

export function BansTable({ initialBans }: { initialBans: BannedDevice[] }) {
  const [bans, setBans] = useState(initialBans);

  if (bans.length === 0) {
    return (
      <EmptyState
        icon={ShieldBan}
        message="Hozircha bloklangan qurilmalar yo'q."
        action={
          <Button variant="outline" size="sm" asChild>
            <Link href="/admin/fikrlar">Fikrlarga o&apos;tish</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Qurilma</TableHead>
            <TableHead>IP</TableHead>
            <TableHead>Sabab</TableHead>
            <TableHead>Sana</TableHead>
            <TableHead className="w-10" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {bans.map((ban) => (
            <BanRow key={ban.id} ban={ban} onRemoved={(id) => setBans((prev) => prev.filter((b) => b.id !== id))} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
