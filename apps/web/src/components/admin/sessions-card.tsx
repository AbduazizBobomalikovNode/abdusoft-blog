"use client";

import { useCallback, useEffect, useState } from "react";
import { LogOut, Monitor, Smartphone, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { describeUserAgent, sortSessions, type SessionLike } from "@/lib/sessions";

type LoadState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; sessions: SessionLike[]; currentId: string | null };

/** Tokenlar faqat shu holatda (xotirada) turadi — DOMga yozilmaydi. */
type Target = { kind: "one"; id: string; token: string; label: string } | { kind: "others" } | null;

function isAndroidApp(userAgent: string | null | undefined): boolean {
  return /^okhttp\//i.test((userAgent ?? "").trim());
}

export function SessionsCard() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [target, setTarget] = useState<Target>(null);
  const [busy, setBusy] = useState(false);
  const [announce, setAnnounce] = useState("");

  const fetchState = useCallback(async (): Promise<LoadState> => {
    try {
      const [list, current] = await Promise.all([authClient.listSessions(), authClient.getSession()]);
      if (list.error || !list.data) return { status: "error" };
      const currentId = current.data?.session?.id ?? null;
      const sessions: SessionLike[] = list.data.map((s) => ({
        id: s.id,
        token: s.token,
        userAgent: s.userAgent,
        ipAddress: s.ipAddress,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }));
      return { status: "ready", sessions: sortSessions(sessions, currentId), currentId };
    } catch {
      return { status: "error" };
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchState().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchState]);

  function retry() {
    setState({ status: "loading" });
    void fetchState().then(setState);
  }

  async function confirmRevoke() {
    if (!target || busy) return;
    setBusy(true);
    try {
      const res = target.kind === "one" ? await authClient.revokeSession({ token: target.token }) : await authClient.revokeOtherSessions();
      if (res.error) throw new Error("revoke");
      const message = target.kind === "one" ? "Qurilma sessiyasi tugatildi" : "Boshqa barcha qurilmalardan chiqarildi";
      toast.success(message);
      setAnnounce(message);
      setTarget(null);
      setState(await fetchState());
    } catch {
      toast.error("Sessiyani tugatib bo'lmadi. Qayta urinib ko'ring.");
      setTarget(null);
    } finally {
      setBusy(false);
    }
  }

  const sessions = state.status === "ready" ? state.sessions : [];
  const otherCount = state.status === "ready" ? sessions.filter((s) => s.id !== state.currentId).length : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Faol qurilmalar</CardTitle>
        <CardDescription>Hisobingizga kirgan brauzer va ilovalar. Tanimagan qurilmani shu yerdan chiqarib yuboring.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div aria-live="polite" className="sr-only">
          {announce}
        </div>

        {state.status === "loading" ? (
          <p className="text-sm text-muted-foreground" aria-busy="true">
            Yuklanmoqda…
          </p>
        ) : null}

        {state.status === "error" ? (
          <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-border px-4 py-6">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <TriangleAlert className="size-4" aria-hidden="true" />
              Qurilmalar ro&apos;yxatini yuklab bo&apos;lmadi.
            </p>
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              Qayta urinish
            </Button>
          </div>
        ) : null}

        {state.status === "ready" ? (
          <>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {sessions.map((session) => {
                const isCurrent = session.id === state.currentId;
                const android = isAndroidApp(session.userAgent);
                const Icon = android ? Smartphone : Monitor;
                const label = describeUserAgent(session.userAgent);
                return (
                  <li key={session.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                    <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{label}</span>
                        {isCurrent ? <Badge variant="secondary">Bu qurilma</Badge> : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {session.ipAddress ? `IP: ${session.ipAddress} · ` : ""}
                        Oxirgi faollik: {formatRelativeTime(new Date(session.updatedAt).toISOString())} · Kirgan:{" "}
                        {formatDateTime(new Date(session.createdAt).toISOString())}
                      </p>
                    </div>
                    {isCurrent ? null : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="max-md:size-auto max-md:min-h-10 max-md:px-3"
                        onClick={() => setTarget({ kind: "one", id: session.id, token: session.token, label })}
                      >
                        <LogOut className="size-3.5" aria-hidden="true" />
                        Chiqarish
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            {sessions.length === 0 ? <p className="text-sm text-muted-foreground">Faol sessiya topilmadi.</p> : null}
            {otherCount > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit max-md:min-h-10"
                onClick={() => setTarget({ kind: "others" })}
              >
                Boshqa barcha qurilmalardan chiqarish
              </Button>
            ) : null}
          </>
        ) : null}
      </CardContent>

      <AlertDialog open={target !== null} onOpenChange={(open) => (!open && !busy ? setTarget(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{target?.kind === "others" ? "Boshqa barcha qurilmalardan chiqarish" : "Qurilmadan chiqarish"}</AlertDialogTitle>
            <AlertDialogDescription>
              {target?.kind === "others"
                ? "Shu qurilmadan tashqari barcha brauzer va ilovalar hisobdan chiqariladi. Ular qayta kirishi kerak bo'ladi."
                : `"${target?.kind === "one" ? target.label : ""}" hisobdan chiqariladi va qayta kirishi kerak bo'ladi.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Bekor qilish</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirmRevoke();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy ? "Chiqarilmoqda…" : "Chiqarish"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
