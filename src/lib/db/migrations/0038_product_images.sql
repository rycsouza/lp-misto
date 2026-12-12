-- Galeria de imagens do produto (loja).
-- Todas as imagens passam a ser do PRODUTO (product_images). A principal continua em
-- products.image_url. Cada variante pode apontar para uma imagem da galeria (image_id) ou
-- para nenhuma. A coluna antiga product_variants.color_image_url vira legado (só leitura).
-- Idempotente: pode rodar mais de uma vez. Rollback: 0038_product_images.rollback.sql
CREATE TABLE IF NOT EXISTS "product_images" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "product_id" uuid NOT NULL REFERENCES "products"("id") ON DELETE CASCADE,
  "url" text NOT NULL,
  "position" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "product_images_product_id_idx" ON "product_images" ("product_id");
ALTER TABLE "product_variants" ADD COLUMN IF NOT EXISTS "image_id" uuid REFERENCES "product_images"("id") ON DELETE SET NULL;

-- Backfill 1: a imagem principal de cada produto entra na galeria (posição 0).
INSERT INTO "product_images" ("product_id", "url", "position")
SELECT p."id", p."image_url", 0
FROM "products" p
WHERE p."image_url" IS NOT NULL AND p."image_url" <> ''
  AND NOT EXISTS (SELECT 1 FROM "product_images" i WHERE i."product_id" = p."id" AND i."url" = p."image_url");

-- Backfill 2: as fotos de cor das variantes entram na galeria, uma vez cada, depois da principal.
INSERT INTO "product_images" ("product_id", "url", "position")
SELECT x."product_id", x."url",
       (SELECT COALESCE(MAX(i."position"), -1) FROM "product_images" i WHERE i."product_id" = x."product_id")
         + ROW_NUMBER() OVER (PARTITION BY x."product_id" ORDER BY x."first_at", x."url")
FROM (
  SELECT v."product_id", v."color_image_url" AS "url", MIN(v."created_at") AS "first_at"
  FROM "product_variants" v
  WHERE v."color_image_url" IS NOT NULL AND v."color_image_url" <> ''
  GROUP BY v."product_id", v."color_image_url"
) x
WHERE NOT EXISTS (SELECT 1 FROM "product_images" i WHERE i."product_id" = x."product_id" AND i."url" = x."url");

-- Backfill 3: cada variante com foto de cor passa a apontar para a imagem da galeria; a URL solta é limpa.
UPDATE "product_variants" v
SET "image_id" = i."id", "color_image_url" = NULL, "updated_at" = now()
FROM "product_images" i
WHERE v."image_id" IS NULL
  AND v."color_image_url" IS NOT NULL
  AND i."product_id" = v."product_id"
  AND i."url" = v."color_image_url";
