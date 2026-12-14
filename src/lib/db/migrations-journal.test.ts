import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import journal from "./migrations/meta/_journal.json";

/**
 * O migrator do drizzle só aplica o que está no journal, e só se o "when" da entrada for maior
 * que o da última aplicada: fora de ordem, a migração é pulada sem aviso. Toda migração .sql
 * (menos os .rollback.sql) precisa estar no journal, na ordem do número do arquivo.
 */
const dir = path.join(__dirname, "migrations");
const sqlTags = readdirSync(dir)
  .filter((f) => /^\d{4}_.+\.sql$/.test(f) && !f.endsWith(".rollback.sql"))
  .map((f) => f.slice(0, -4))
  .sort();

describe("journal das migrações", () => {
  it("idx sequencial e timestamps estritamente crescentes", () => {
    const entries = journal.entries;
    entries.forEach((e, i) => expect(e.idx).toBe(i));
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].when, `${entries[i].tag} deve ser depois de ${entries[i - 1].tag}`).toBeGreaterThan(entries[i - 1].when);
    }
  });

  it("toda migração .sql está no journal, na ordem do número do arquivo", () => {
    expect(journal.entries.map((e) => e.tag)).toEqual(sqlTags);
    for (const e of journal.entries) expect(e.tag.slice(0, 4)).toBe(String(e.idx).padStart(4, "0"));
  });
});
