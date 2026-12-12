-- Rollback da 0038 (galeria de imagens do produto).
-- ATENÇÃO: devolve a URL da imagem vinculada para a coluna antiga da variante e apaga a galeria.
-- Imagens da galeria que não são a principal nem estão vinculadas a nenhuma variante são perdidas
-- (o arquivo continua no Cloudinary; só a referência some).
UPDATE "product_variants" v
SET "color_image_url" = i."url"
FROM "product_images" i
WHERE v."image_id" = i."id" AND v."color_image_url" IS NULL;
ALTER TABLE "product_variants" DROP COLUMN IF EXISTS "image_id";
DROP TABLE IF EXISTS "product_images";
