import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { productImages, products, productVariants } from "@/lib/db/schema";

/**
 * Galeria de imagens do produto (servidor). Regras:
 * - toda imagem pertence a UM produto; a principal fica em `products.image_url`;
 * - uma variante só aponta para imagem do PRÓPRIO produto (conferido aqui, nunca na tela);
 * - excluir imagem desvincula as variantes (FK `ON DELETE SET NULL`); se era a principal,
 *   a próxima da galeria assume.
 * Quem chama confere a permissão do painel (módulo "loja") antes.
 */

export const MAX_IMAGES_PER_PRODUCT = 30;

type Db = Awaited<ReturnType<typeof getDb>>;

export interface GalleryImage {
  id: string;
  url: string;
  position: number;
}

/** Imagens do produto na ordem da galeria. */
export async function listProductImages(db: Db, productId: string): Promise<GalleryImage[]> {
  return db
    .select({ id: productImages.id, url: productImages.url, position: productImages.position })
    .from(productImages)
    .where(eq(productImages.productId, productId))
    .orderBy(asc(productImages.position), asc(productImages.createdAt));
}

/** Galeria de vários produtos (vitrine): productId → URLs em ordem. */
export async function listGalleryUrls(db: Db, productIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (productIds.length === 0) return map;
  const rows = await db
    .select({ productId: productImages.productId, url: productImages.url })
    .from(productImages)
    .where(inArray(productImages.productId, productIds))
    .orderBy(asc(productImages.position), asc(productImages.createdAt));
  for (const r of rows) {
    const arr = map.get(r.productId) ?? [];
    arr.push(r.url);
    map.set(r.productId, arr);
  }
  return map;
}

/**
 * Garante que a URL está na galeria do produto e devolve o id da imagem. Se o produto
 * ainda não tem principal, ela vira a principal. Não duplica (mesma URL = mesma imagem).
 * Devolve null se o produto não existe ou se a galeria já está cheia.
 */
export async function ensureProductImage(db: Db, productId: string, url: string): Promise<string | null> {
  const [existing] = await db
    .select({ id: productImages.id })
    .from(productImages)
    .where(and(eq(productImages.productId, productId), eq(productImages.url, url)))
    .limit(1);
  if (existing) return existing.id;

  const [product] = await db
    .select({ id: products.id, imageUrl: products.imageUrl })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!product) return null;

  const [agg] = await db
    .select({ n: sql<number>`count(*)::int`, maxPos: sql<number>`coalesce(max(${productImages.position}), -1)::int` })
    .from(productImages)
    .where(eq(productImages.productId, productId));
  if (Number(agg?.n ?? 0) >= MAX_IMAGES_PER_PRODUCT) return null;

  const [created] = await db
    .insert(productImages)
    .values({ productId, url, position: Number(agg?.maxPos ?? -1) + 1 })
    .returning({ id: productImages.id });

  if (!product.imageUrl) {
    await db.update(products).set({ imageUrl: url }).where(eq(products.id, productId));
  }
  return created.id;
}

/** Imagem da galeria, com o produto dono. */
export async function getProductImage(db: Db, imageId: string): Promise<{ id: string; productId: string; url: string } | null> {
  const [row] = await db
    .select({ id: productImages.id, productId: productImages.productId, url: productImages.url })
    .from(productImages)
    .where(eq(productImages.id, imageId))
    .limit(1);
  return row ?? null;
}

/**
 * Exclui a imagem. As variantes vinculadas ficam sem imagem (usam a principal). Se ela era a
 * principal, a próxima da galeria assume (ou o produto fica sem imagem).
 * Devolve quantas variantes foram desvinculadas, ou null se a imagem não existe.
 */
export async function deleteProductImage(db: Db, imageId: string): Promise<{ productId: string; unlinked: number } | null> {
  const image = await getProductImage(db, imageId);
  if (!image) return null;

  // Desvincula explicitamente (também limpa a URL antiga), sem depender só da FK.
  const unlinked = await db
    .update(productVariants)
    .set({ imageId: null, colorImageUrl: null })
    .where(eq(productVariants.imageId, imageId))
    .returning({ id: productVariants.id });

  await db.delete(productImages).where(eq(productImages.id, imageId));

  const [product] = await db
    .select({ imageUrl: products.imageUrl })
    .from(products)
    .where(eq(products.id, image.productId))
    .limit(1);
  if (product?.imageUrl === image.url) {
    const [next] = await listProductImages(db, image.productId);
    await db.update(products).set({ imageUrl: next?.url ?? null }).where(eq(products.id, image.productId));
  }
  return { productId: image.productId, unlinked: unlinked.length };
}

/** Torna a imagem a principal do produto e a leva para o início da galeria. */
export async function setPrincipalImage(db: Db, imageId: string): Promise<{ productId: string } | null> {
  const image = await getProductImage(db, imageId);
  if (!image) return null;
  await db.update(products).set({ imageUrl: image.url }).where(eq(products.id, image.productId));
  const ordered = await listProductImages(db, image.productId);
  await renumber(db, [image.id, ...ordered.map((i) => i.id).filter((id) => id !== image.id)]);
  return { productId: image.productId };
}

/** Move a imagem uma posição para a esquerda/direita na galeria. */
export async function moveImage(db: Db, imageId: string, direction: "left" | "right"): Promise<{ productId: string } | null> {
  const image = await getProductImage(db, imageId);
  if (!image) return null;
  const ids = (await listProductImages(db, image.productId)).map((i) => i.id);
  const from = ids.indexOf(imageId);
  const to = direction === "left" ? from - 1 : from + 1;
  if (from >= 0 && to >= 0 && to < ids.length) {
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await renumber(db, ids);
  }
  return { productId: image.productId };
}

async function renumber(db: Db, orderedIds: string[]): Promise<void> {
  for (let i = 0; i < orderedIds.length; i++) {
    await db.update(productImages).set({ position: i }).where(eq(productImages.id, orderedIds[i]));
  }
}

/**
 * Vincula (imageId) ou desvincula (null) a imagem da variante. Com `sameColor`, aplica a todas
 * as variantes do produto com a mesma cor. A imagem precisa ser do MESMO produto da variante.
 */
export async function linkVariantImage(
  db: Db,
  variantId: string,
  imageId: string | null,
  sameColor: boolean
): Promise<{ ok: true; productId: string; updated: number } | { ok: false; error: string }> {
  const [variant] = await db
    .select({ id: productVariants.id, productId: productVariants.productId, color: productVariants.color })
    .from(productVariants)
    .where(eq(productVariants.id, variantId))
    .limit(1);
  if (!variant) return { ok: false, error: "Variante não encontrada." };

  if (imageId) {
    const image = await getProductImage(db, imageId);
    if (!image || image.productId !== variant.productId) {
      return { ok: false, error: "Essa imagem não é deste produto." };
    }
  }

  const target =
    sameColor && variant.color
      ? and(eq(productVariants.productId, variant.productId), eq(productVariants.color, variant.color))
      : eq(productVariants.id, variant.id);
  const updated = await db
    .update(productVariants)
    .set({ imageId, colorImageUrl: null })
    .where(target)
    .returning({ id: productVariants.id });
  return { ok: true, productId: variant.productId, updated: updated.length };
}

/** A imagem pertence ao produto? (vínculo ao criar/editar variante) */
export async function imageBelongsToProduct(db: Db, imageId: string, productId: string): Promise<boolean> {
  const image = await getProductImage(db, imageId);
  return !!image && image.productId === productId;
}
