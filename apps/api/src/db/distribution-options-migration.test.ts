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
const TAG = "0025_distribution_options";

/** 0025 ning ma'lumot bosqichi: avval 0024'gacha bo'lgan sxema, so'ng 0025'ning o'zi qo'llanadi. */
describe("migration 0025 distribution options", () => {
  it("is additive: adds the new columns/table and turns every is_primary row into a 'version' choice", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig0024-"));
    fs.cpSync(drizzleDir, tmp, { recursive: true });
    // 0025 va undan keyingi HAMMA migratsiyalar olib tashlanadi (keyingilari qo'shilsa ham test ishlayveradi).
    const journalPath = path.join(tmp, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
    const isLater = (tag: string) => Number.parseInt(tag.slice(0, 4), 10) >= 25;
    for (const e of journal.entries) if (isLater(e.tag)) fs.rmSync(path.join(tmp, `${e.tag}.sql`));
    journal.entries = journal.entries.filter((e) => !isLater(e.tag));
    fs.writeFileSync(journalPath, JSON.stringify(journal));

    const client = new PGlite();
    await migrate(drizzle(client), { migrationsFolder: tmp });
    const postId = async (slug: string) => (await client.query<{ id: string }>(`INSERT INTO posts (slug, title, content_json, content_html, toc) VALUES ($1, 'T', '{}'::jsonb, '', '[]'::jsonb) RETURNING id`, [slug])).rows[0]!.id;
    const p1 = await postId("a");
    const p2 = await postId("b");
    const ver = async (post: string, provider: string, name: string, primary: boolean) =>
      (await client.query<{ id: string }>(`INSERT INTO distribution_versions (post_id, provider, name, text, is_primary) VALUES ($1, $2, $3, 'matn', $4) RETURNING id`, [post, provider, name, primary])).rows[0]!.id;
    const li1 = await ver(p1, "linkedin", "1-versiya", true);
    await ver(p1, "linkedin", "2-versiya", false);
    await ver(p1, "x", "1-versiya", false); // asosiy emas -> tanlov yo'q
    const x2 = await ver(p2, "x", "1-versiya", true);
    // Eski faol qator: yangi ustunlar NULL qoladi (hozirgi xatti-harakat).
    await client.query(`INSERT INTO distributions (post_id, provider, status, text) VALUES ($1, 'threads', 'draft', 'eski')`, [p1]);

    const sql = fs.readFileSync(path.join(drizzleDir, `${TAG}.sql`), "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) if (stmt.trim()) await client.exec(stmt);

    const choices = (await client.query<{ post_id: string; provider: string; kind: string; preset_key: string | null; version_id: string | null; set_by: string | null }>(`SELECT post_id, provider, kind, preset_key, version_id, set_by FROM distribution_choices ORDER BY provider, post_id`)).rows;
    expect(choices).toHaveLength(2);
    expect(choices).toEqual(expect.arrayContaining([
      { post_id: p1, provider: "linkedin", kind: "version", preset_key: null, version_id: li1, set_by: null },
      { post_id: p2, provider: "x", kind: "version", preset_key: null, version_id: x2, set_by: null },
    ]));
    // is_primary ustuni saqlanadi (keyingi tozalash migratsiyasida olib tashlanadi), qiymatlar tegilmaydi.
    expect((await client.query(`SELECT 1 FROM distribution_versions WHERE is_primary`)).rows).toHaveLength(2);
    const cols = (await client.query<{ table_name: string; column_name: string; is_nullable: string }>(`SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE (table_name = 'distributions' AND column_name IN ('options', 'preset_key')) OR (table_name = 'distribution_versions' AND column_name IN ('options', 'base_preset')) ORDER BY table_name, column_name`)).rows;
    expect(cols).toEqual([
      { table_name: "distribution_versions", column_name: "base_preset", is_nullable: "YES" },
      { table_name: "distribution_versions", column_name: "options", is_nullable: "YES" },
      { table_name: "distributions", column_name: "options", is_nullable: "YES" },
      { table_name: "distributions", column_name: "preset_key", is_nullable: "YES" },
    ]);
    const old = (await client.query<{ options: unknown; preset_key: string | null }>(`SELECT options, preset_key FROM distributions`)).rows;
    expect(old).toEqual([{ options: null, preset_key: null }]);

    // Cheklovlar: bitta post+kanal uchun bitta tanlov; tur va maydonlar mos bo'lishi shart.
    await expect(client.query(`INSERT INTO distribution_choices (post_id, provider, kind, preset_key) VALUES ($1, 'linkedin', 'preset', 'short-card')`, [p1])).rejects.toThrow();
    await expect(client.query(`INSERT INTO distribution_choices (post_id, provider, kind) VALUES ($1, 'threads', 'preset')`, [p1])).rejects.toThrow();
    await client.query(`INSERT INTO distribution_choices (post_id, provider, kind, preset_key) VALUES ($1, 'threads', 'preset', 'short-link')`, [p1]);

    // Versiya o'chsa uning tanlovi ham o'chadi (CASCADE); boshqalarga tegilmaydi.
    await client.query(`DELETE FROM distribution_versions WHERE id = $1`, [li1]);
    const left = (await client.query<{ provider: string }>(`SELECT provider FROM distribution_choices ORDER BY provider`)).rows.map((r) => r.provider);
    expect(left).toEqual(["threads", "x"]);
    await client.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }, 60_000);
});
