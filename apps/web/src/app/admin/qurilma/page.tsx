import { headers } from "next/headers";
import type { Metadata } from "next";
import { DeviceLinkClient } from "@/components/admin/device-link-client";
import { requireAdminPage } from "@/lib/admin-guard";

export const metadata: Metadata = { title: "Qurilmani ulash" };

// Anti-phishing (RFC 8628 5.4): `?code=` ATAYLAB e'tiborsiz — kod havoladan oldindan to'ldirilmaydi, admin uni telefondan o'zi kiritadi.
export default async function AdminDeviceLinkPage() {
  const headersList = await headers();
  await requireAdminPage(headersList.get("cookie"));

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Qurilmani ulash</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Android admin ilovada ko&apos;rsatilgan kodni kiriting va tasdiqlang — ilova parolsiz kiradi. Kod 10 daqiqa amal qiladi.
        </p>
      </div>

      <DeviceLinkClient />
    </div>
  );
}
