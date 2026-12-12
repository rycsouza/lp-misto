import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/pg-core";
import { productImages, productVariants } from "./schema";
import { TENANT_SCHEMA_STATEMENTS } from "./tenant-schema";

/**
 * Migração 0038 (galeria do produto): idempotente, backfill da principal e das fotos de cor,
 * rollback devolve a URL para a coluna antiga, e o DDL de clube novo bate com o Drizzle.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const migration = read("./migrations/0038_product_images.sql");
const rollback = read("./migrations/0038_product_images.rollback.sql");

describe("migração 0038 (galeria de imagens do produto)", () => {
  it("é idempotente", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS "product_images"/);
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS "product_images_product_id_idx"/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS "image_id" uuid REFERENCES "product_images"\("id"\) ON DELETE SET NULL/);
    // Os backfills não duplicam imagem ao rodar de novo.
    expect(migration.match(/NOT EXISTS \(SELECT 1 FROM "product_images"/g)).toHaveLength(2);
    expect(migration).toMatch(/WHERE v\."image_id" IS NULL/);
  });

  it("backfill: principal na posição 0, fotos de cor depois, e variantes vinculadas", () => {
    expect(migration).toMatch(/SELECT p\."id", p\."image_url", 0/);
    expect(migration).toMatch(/SET "image_id" = i\."id", "color_image_url" = NULL/);
  });

  it("rollback devolve a URL vinculada à variante antes de apagar a galeria", () => {
    const back = rollback.indexOf('SET "color_image_url" = i."url"');
    const drop = rollback.indexOf('DROP TABLE IF EXISTS "product_images"');
    expect(back).toBeGreaterThan(-1);
    expect(drop).toBeGreaterThan(back);
    expect(rollback).toMatch(/DROP COLUMN IF EXISTS "image_id"/);
    expect(rollback).toMatch(/ATENÇÃO/);
  });

  it("DDL de clube novo inclui a tabela e a coluna", () => {
    const sql = TENANT_SCHEMA_STATEMENTS.join("\n");
    expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "product_images"`);
    expect(sql).toContain(`ALTER TABLE "product_variants" ADD COLUMN IF NOT EXISTS "image_id" uuid`);
  });

  it("schema Drizzle: imagem obrigatória no produto, vínculo opcional na variante", () => {
    const img = getTableConfig(productImages);
    expect(img.columns.find((c) => c.name === "url")?.notNull).toBe(true);
    expect(img.columns.find((c) => c.name === "product_id")?.notNull).toBe(true);
    const v = getTableConfig(productVariants);
    expect(v.columns.find((c) => c.name === "image_id")?.notNull).toBe(false);
  });
});
