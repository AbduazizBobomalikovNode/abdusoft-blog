import { cn } from "@/lib/utils";

function hashHue(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}

/** Izoh muallifi avatari: rasm bo'lsa rasm, aks holda ism bosh harflari va ismdan olingan rang. */
export function Avatar({ name, image, className }: { name: string; image?: string | null; className?: string }) {
  if (image) {
    // eslint-disable-next-line @next/next/no-img-element -- tashqi (GitHub) domendan rasm
    return <img src={image} alt="" className={cn("rounded-full object-cover", className)} />;
  }
  return (
    <span
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center rounded-full text-[0.65rem] font-semibold text-white", className)}
      style={{ backgroundColor: `hsl(${hashHue(name || "?")} 55% 42%)` }}
    >
      {initialsOf(name)}
    </span>
  );
}
