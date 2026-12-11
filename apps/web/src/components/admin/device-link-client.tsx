"use client";

import { useState } from "react";
import { CheckCircle2, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DEVICE_PHISHING_WARNING,
  describeDeviceError,
  describeDeviceRequest,
  formatUserCode,
  isCompleteUserCode,
  normalizeUserCode,
  type DeviceRequestInfo,
} from "@/lib/device-code";
import { site } from "@/lib/site";

type Phase = "input" | "verified" | "done";

interface DeviceResult {
  ok: boolean;
  status: number;
  data: ({ status?: string; error?: string } & DeviceRequestInfo) | null;
}

async function callDevice(path: string, init?: { body: Record<string, string> }): Promise<DeviceResult> {
  try {
    const res = await fetch(`${site.apiUrl}/api/auth/device${path}`, {
      method: init ? "POST" : "GET",
      credentials: "include",
      headers: init ? { "content-type": "application/json" } : undefined,
      body: init ? JSON.stringify(init.body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as DeviceResult["data"];
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

export function DeviceLinkClient() {
  // Kod havoladan oldindan to'ldirilmaydi (anti-phishing): admin telefonda ko'rgan kodni o'zi kiritadi.
  const [code, setCode] = useState("");
  const [info, setInfo] = useState<DeviceRequestInfo | null>(null);
  const [phase, setPhase] = useState<Phase>("input");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleVerify() {
    setBusy(true);
    setMessage(null);
    const result = await callDevice(`?user_code=${encodeURIComponent(normalizeUserCode(code))}`);
    setBusy(false);
    if (!result.ok) {
      const text = describeDeviceError(result.status, result.data?.error);
      setMessage(text);
      toast.error(text);
      return;
    }
    if (!result.data || result.data.status !== "pending") {
      const text = "Bu kod allaqachon ishlatilgan.";
      setMessage(text);
      toast.error(text);
      return;
    }
    setInfo({ requestIp: result.data.requestIp, userAgent: result.data.userAgent, createdAt: result.data.createdAt });
    setPhase("verified");
  }

  async function handleDecision(kind: "approve" | "deny") {
    setBusy(true);
    const result = await callDevice(`/${kind}`, { body: { userCode: normalizeUserCode(code) } });
    setBusy(false);
    if (!result.ok) {
      const text = describeDeviceError(result.status, result.data?.error);
      setMessage(text);
      toast.error(text);
      return;
    }
    toast.success(kind === "approve" ? "Qurilma ulandi" : "So'rov rad etildi");
    setMessage(kind === "approve" ? "Qurilma tasdiqlandi. Ilova bir necha soniyada kiradi." : "So'rov rad etildi.");
    setPhase("done");
  }

  return (
    <div className="flex max-w-md flex-col gap-4 rounded-lg border border-border p-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="device-code">Qurilma kodi</Label>
        <Input
          id="device-code"
          value={code}
          onChange={(e) => {
            setCode(formatUserCode(e.target.value));
            setPhase("input");
            setMessage(null);
          }}
          placeholder="XXXX-XXXX"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          disabled={busy || phase === "done"}
          className="font-mono text-lg tracking-widest"
        />
      </div>

      {phase === "input" ? (
        <Button onClick={handleVerify} disabled={busy || !isCompleteUserCode(code)}>
          Tekshirish
        </Button>
      ) : null}

      {phase === "verified" ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
            <Smartphone className="size-4" aria-hidden="true" />
            Kod to&apos;g&apos;ri: Android qurilma so&apos;rayapti (holat: kutilmoqda)
          </p>
          <p className="text-sm break-words text-muted-foreground">{describeDeviceRequest(info ?? {})}</p>
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm font-medium text-destructive">
            {DEVICE_PHISHING_WARNING}
          </p>
          <div className="flex gap-2">
            <Button onClick={() => handleDecision("approve")} disabled={busy}>
              Tasdiqlash
            </Button>
            <Button variant="outline" onClick={() => handleDecision("deny")} disabled={busy}>
              Rad etish
            </Button>
          </div>
        </div>
      ) : null}

      {phase === "done" ? (
        <p className="flex items-center gap-2 text-sm font-medium">
          <CheckCircle2 className="size-4" aria-hidden="true" />
          {message}
        </p>
      ) : message ? (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
    </div>
  );
}
