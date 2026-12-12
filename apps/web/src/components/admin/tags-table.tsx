"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Plus, Tag as TagIcon, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { TagWithCount } from "@blog/shared";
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
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AdminApiError, adminApi } from "@/lib/admin-client";
import { validateTagName, validateTagSlug } from "@/lib/tag-edit";

function TagRow({
  tag,
  onUpdated,
  onDeleted,
}: {
  tag: TagWithCount;
  onUpdated: (tag: TagWithCount) => void;
  onDeleted: (id: string) => void;
}) {
  // `tag` — oxirgi muvaffaqiyatli saqlangan holat; xatoda maydonlar shunga qaytariladi.
  const [name, setName] = useState(tag.name);
  const [slug, setSlug] = useState(tag.slug);
  const [description, setDescription] = useState(tag.description ?? "");
  const [color, setColor] = useState(tag.color ?? "");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSlug, setPendingSlug] = useState<string | null>(null);
  const [slugBusy, setSlugBusy] = useState(false);
  const colorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (colorTimer.current) clearTimeout(colorTimer.current);
    },
    [],
  );

  /** PATCH; muvaffaqiyatda maydonlarni server qiymatiga tenglaydi, xatoda oxirgi saqlangan qiymatga qaytaradi. */
  async function save(patch: Partial<{ name: string; slug: string; description: string | null; color: string | null }>): Promise<boolean> {
    try {
      const updated = await adminApi.updateTag(tag.id, patch);
      // Faqat saqlangan maydon server qiymatiga tenglanadi — boshqa maydonda yozilayotgan matn buzilmasin.
      if (patch.name !== undefined) setName(updated.name);
      if (patch.slug !== undefined) setSlug(updated.slug);
      if (patch.description !== undefined) setDescription(updated.description ?? "");
      if (patch.color !== undefined) setColor(updated.color ?? "");
      onUpdated(updated);
      toast.success("Saqlandi");
      return true;
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "Saqlab bo'lmadi");
      if (patch.name !== undefined) setName(tag.name);
      if (patch.slug !== undefined) setSlug(tag.slug);
      if (patch.description !== undefined) setDescription(tag.description ?? "");
      if (patch.color !== undefined) setColor(tag.color ?? "");
      return false;
    }
  }

  function commitName() {
    if (name === tag.name) return;
    const result = validateTagName(name);
    if (!result.ok) {
      toast.error(result.message);
      setName(tag.name);
      return;
    }
    void save({ name: result.value });
  }

  function commitSlug() {
    if (slug === tag.slug) return;
    const result = validateTagSlug(slug);
    if (!result.ok) {
      toast.error(result.message);
      setSlug(tag.slug);
      return;
    }
    if (result.value === tag.slug) {
      setSlug(tag.slug);
      return;
    }
    // Ommaviy URL o'zgaradi — avval tasdiq so'raladi.
    setSlug(result.value);
    setPendingSlug(result.value);
  }

  async function confirmSlug() {
    if (pendingSlug === null || slugBusy) return;
    setSlugBusy(true);
    await save({ slug: pendingSlug });
    setSlugBusy(false);
    setPendingSlug(null);
  }

  function commitDescription() {
    if (description === (tag.description ?? "")) return;
    void save({ description: description.trim() || null });
  }

  function commitColor(value: string) {
    if (colorTimer.current) {
      clearTimeout(colorTimer.current);
      colorTimer.current = null;
    }
    if (value === (tag.color ?? "")) return;
    void save({ color: value });
  }

  async function handleDelete(force: boolean) {
    if (deleting) return;
    setDeleting(true);
    try {
      await adminApi.deleteTag(tag.id, force);
      onDeleted(tag.id);
      toast.success("Teg o'chirildi");
      setDeleteOpen(false);
      setConfirmForce(false);
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 409 && !force) {
        // Dialog ochiq qoladi va ikkinchi (majburiy) tasdiq ko'rsatiladi.
        setConfirmForce(true);
        return;
      }
      toast.error(error instanceof AdminApiError ? error.message : "O'chirib bo'lmadi");
    } finally {
      setDeleting(false);
    }
  }

  const blurOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
  };

  return (
    <TableRow>
      <TableCell>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={commitName}
          onKeyDown={blurOnEnter}
          aria-label={`Teg nomi: ${tag.name}`}
          className="h-8 max-md:h-10"
        />
      </TableCell>
      <TableCell>
        <Input
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
          onBlur={commitSlug}
          onKeyDown={blurOnEnter}
          aria-label={`Teg slug: ${tag.name}`}
          className="h-8 font-mono text-xs max-md:h-10"
        />
      </TableCell>
      <TableCell>
        <Input
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          onBlur={commitDescription}
          onKeyDown={blurOnEnter}
          placeholder="—"
          aria-label={`Teg tavsifi: ${tag.name}`}
          className="h-8 max-md:h-10"
        />
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-1.5">
          <input
            type="color"
            value={color || "#888888"}
            onChange={(event) => {
              const value = event.target.value;
              setColor(value);
              if (colorTimer.current) clearTimeout(colorTimer.current);
              colorTimer.current = setTimeout(() => commitColor(value), 400);
            }}
            onBlur={(event) => commitColor(event.target.value)}
            className="size-8 cursor-pointer rounded border border-border max-md:size-10"
            aria-label={`Teg rangi: ${tag.name}`}
          />
        </div>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">{tag.postsCount}</TableCell>
      <TableCell>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-destructive max-md:size-10"
          onClick={() => setDeleteOpen(true)}
          aria-label={`O'chirish: ${tag.name}`}
        >
          <Trash2 className="size-4" />
        </Button>
      </TableCell>

      <AlertDialog
        open={pendingSlug !== null}
        onOpenChange={(open) => {
          if (open || slugBusy) return;
          setPendingSlug(null);
          setSlug(tag.slug);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Slug o&apos;zgartirilsinmi?</AlertDialogTitle>
            <AlertDialogDescription>
              Teg sahifasining ommaviy manzili /teglar/{tag.slug} dan /teglar/{pendingSlug} ga o&apos;zgaradi. Eski havolalar
              ishlamay qoladi.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={slugBusy}>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={slugBusy}
              onClick={(event) => {
                event.preventDefault();
                void confirmSlug();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {slugBusy ? "Saqlanmoqda…" : "Slug'ni o'zgartirish"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (deleting) return;
          setDeleteOpen(open);
          if (!open) setConfirmForce(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Tegni o&apos;chirish</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmForce
                ? `Bu tegda ${tag.postsCount} ta post bor. Baribir o'chirilsinmi? Teg postlardan ajratiladi.`
                : `"${tag.name}" tegi o'chiriladi.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(event) => {
                // Radix Action dialogni o'zi yopadi — majburiy (force) tasdiq ko'rinishi uchun yopilishni to'xtatamiz.
                event.preventDefault();
                void handleDelete(confirmForce);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {confirmForce ? "Baribir o'chirish" : "O'chirish"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TableRow>
  );
}

export function TagsTable({ initialTags }: { initialTags: TagWithCount[] }) {
  const [tags, setTags] = useState(initialTags);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  async function handleCreate() {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const created = await adminApi.createTag({ name: newName.trim() });
      setTags((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      setNewName("");
      toast.success("Teg qo'shildi");
    } catch (error) {
      toast.error(error instanceof AdminApiError ? error.message : "Qo'shib bo'lmadi");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void handleCreate();
          }}
          placeholder="Yangi teg nomi…"
          className="w-56"
        />
        <Button type="button" size="sm" disabled={creating || !newName.trim()} onClick={() => void handleCreate()}>
          <Plus className="size-4" />
          Qo&apos;shish
        </Button>
      </div>

      {tags.length === 0 ? (
        <EmptyState icon={TagIcon} message="Hali teg yo'q." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nomi</TableHead>
                <TableHead>Slug</TableHead>
                <TableHead>Tavsif</TableHead>
                <TableHead>Rang</TableHead>
                <TableHead>Postlar</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {tags.map((tag) => (
                <TagRow
                  key={tag.id}
                  tag={tag}
                  onUpdated={(updated) =>
                    setTags((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
                  }
                  onDeleted={(id) => setTags((prev) => prev.filter((t) => t.id !== id))}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
