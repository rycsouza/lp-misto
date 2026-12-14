import { describe, it, expect } from "vitest";
import journal from "./migrations/meta/_journal.json";

/**
 * O migrator do drizzle aplica uma entrada do journal só se o "when" dela for maior que o da
 * última aplicada: fora de ordem, a migração é pulada sem aviso. idx e when sempre crescentes.
 */
describe("journal das migrações", () => {
  it("idx sequencial e timestamps estritamente crescentes", () => {
    const entries = journal.entries;
    entries.forEach((e, i) => expect(e.idx).toBe(i));
    for (let i = 1; i < entries.length; i++) {
      expect(entries[i].when, `${entries[i].tag} deve ser depois de ${entries[i - 1].tag}`).toBeGreaterThan(entries[i - 1].when);
    }
  });
});
