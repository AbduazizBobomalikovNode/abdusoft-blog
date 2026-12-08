import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(dirname, "../../drizzle");
const TAG = "0026_distribution_media";

/** 0026: avval 0025'gacha bo'lgan sxema, so'ng 0026'ning o'zi qo'llanadi (keyingi migratsiyalar olib tashlanadi). */
describe("migration 0026 distribution media", () => {
  it("is additive: adds distribution_images.last_used_at (NOT NULL, default now) and keeps existing cache rows", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig0025-"));
    fs.cpSync(drizzleDir, tmp, { recursive: true });
    const journalPath = path.join(tmp, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const isLater = (tag: string) => Number.parseInt(tag.slice(0, 4), 10) >= 26;
    for (const e of journal.entries) if (isLater(e.tag)) fs.rmSync(path.join(tmp, `${e.tag}.sql`));
    journal.entries = journal.entries.filter((e) => !isLater(e.tag));
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const client = new PGlite();
    await migrate(drizzle(client), { migrationsFolder: tmp });
    const before = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'distribution_images' AND column_name = 'last_used_at'`)).rows;
    expect(before).toHaveLength(0);
    const postId = (await client.query<{ id: string }>(`INSERT INTO posts (slug, title, content_json, content_html, toc) VALUES ('a', 'T', '{}'::jsonb, '', '[]'::jsonb) RETURNING id`)).rows[0]!.id;
    const insertImage = (fp: string, kind: string) =>
      client.query(`INSERT INTO distribution_images (post_id, source_kind, source_url, fingerprint, storage_key, url, width, height, size_bytes) VALUES ($1, $2, 'https://x.test/a.jpg', $3, 'k-' || $3, 'https://x.test/' || $3 || '.jpg', 1080, 1080, 1000)`, [postId, kind, fp]);
    await insertImage("old", "cover");

    const sql = fs.readFileSync(path.join(drizzleDir, `${TAG}.sql`), "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) if (stmt.trim()) await client.exec(stmt);

    const col = (await client.query<{ is_nullable: string; data_type: string }>(`SELECT is_nullable, data_type FROM information_schema.columns WHERE table_name = 'distribution_images' AND column_name = 'last_used_at'`)).rows;
    expect(col).toEqual([{ is_nullable: "NO", data_type: "timestamp with time zone" }]);
    // Eski qator: last_used_at hozirgi vaqt bilan to'ldirilgan (NULL emas), qator o'zgarmagan.
    const old = (await client.query<{ fingerprint: string; fresh: boolean }>(`SELECT fingerprint, last_used_at > now() - interval '1 minute' AS fresh FROM distribution_images`)).rows;
    expect(old).toEqual([{ fingerprint: "old", fresh: true }]);
    // Yangi source_kind qiymatlari (content, reel_cover) cheklovsiz qabul qilinadi; bitta post uchun bir nechta rasm saqlanadi.
    await insertImage("c1", "content");
    await insertImage("rc", "reel_cover");
    const kinds = (await client.query<{ source_kind: string }>(`SELECT source_kind FROM distribution_images ORDER BY source_kind`)).rows.map((r) => r.source_kind);
    expect(kinds).toEqual(["content", "cover", "reel_cover"]);
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }, 60_000);
});
