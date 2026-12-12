"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { currentTenantSlug } from "@/lib/db/queries";
import { getDb } from "@/lib/db/client";
import { productImages, products, productVariants } from "@/lib/db/schema";
import {
  eq,
  desc,
  ilike,
  and,
  or,
  sql,
  count,
  inArray,
} from "drizzle-orm";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { checkModuleAccess, requireModuleFor } from "@/lib/admin/auth-guard";
import { INVALID_IMAGE_URL_ERROR, safeProductImageUrl } from "@/lib/shop/image-url";
import {
  MAX_IMAGES_PER_PRODUCT,
  deleteProductImage as deleteGalleryImage,
  ensureProductImage,
  imageBelongsToProduct,
  linkVariantImage,
  listGalleryUrls,
  listProductImages,
  moveImage,
  setPrincipalImage,
  type GalleryImage,
} from "@/lib/shop/gallery";

const idSchema = z.string().uuid();

/** URL da imagem da variante: a da galeria vinculada, senão a antiga da cor (legado). */
const variantImageSql = sql<string | null>`coalesce(${productImages.url}, ${productVariants.colorImageUrl})`;

/** Valida a URL de imagem opcional: undefined = não mexe, null/"" = limpa, inválida = erro. */
function parseOptionalImageUrl(value: string | null | undefined): { ok: true; url: string | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, url: undefined };
  if (value === null || value.trim() === "") return { ok: true, url: null };
  const url = safeProductImageUrl(value);
  return url ? { ok: true, url } : { ok: false };
}

/**
 * Depois de qualquer escrita em produto/variação: atualiza o painel e limpa o cache público
 * do clube (a vitrine lê os produtos por tenantRead, com TTL). Sem isso, o site seguia com a
 * imagem/preço antigos até o cache expirar.
 */
async function revalidateShop(): Promise<void> {
  revalidatePath("/admin/loja");
  revalidatePath("/loja", "layout");
  revalidateTag(`tenant:${await currentTenantSlug()}`, { expire: 0 });
}

// ─── Types ─────────────────────────────────────────────────────────────────

export interface ColorVariant {
  color: string | null;
  colorImageUrl: string | null;
}

export interface ProductRow {
  id: string;
  name: string;
  slug: string;
  category: string;
  priceCents: number;
  salePriceCents: number | null;
  saleEndsAt: Date | null;
  imageUrl: string | null;
  active: boolean;
  comingSoon: boolean;
  limitedStock: boolean;
  order: number;
  stock: number | null;
  requiresShipping: boolean;
  weightGrams: number | null;
  widthCm: number | null;
  heightCm: number | null;
  lengthCm: number | null;
  colorVariants: ColorVariant[];
  /** URLs da galeria do produto, em ordem (listagem do painel). */
  galleryUrls?: string[];
}

export interface ProductInput {
  name: string;
  slug: string;
  category: "camisa_oficial" | "camisa_torcedor";
  priceCents: number;
  salePriceCents?: number | null;
  saleEndsAt?: Date | null;
  imageUrl?: string | null;
  active: boolean;
  comingSoon?: boolean;
  limitedStock?: boolean;
  order?: number;
  stock?: number | null;
  requiresShipping?: boolean;
  weightGrams?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  lengthCm?: number | null;
}

export interface VariantRow {
  id: string;
  productId: string;
  color: string | null;
  /** URL da imagem da variante (galeria vinculada ou, legado, a URL antiga da cor). */
  colorImageUrl: string | null;
  /** Imagem da galeria vinculada (null = sem vínculo, usa a principal). */
  imageId: string | null;
  size: string;
  stock: number | null;
  priceCents: number | null;
  active: boolean;
}

export type ProductImageRow = GalleryImage;

export interface VariantInput {
  productId: string;
  color?: string | null;
  /** LEGADO (agente de IA): URL solta — entra na galeria e é vinculada. Prefira imageId. */
  colorImageUrl?: string | null;
  /** Imagem da galeria do mesmo produto (null = sem imagem). */
  imageId?: string | null;
  size: string;
  stock?: number | null;
  priceCents?: number | null;
  active: boolean;
}

// ─── PRODUCTS ───────────────────────────────────────────────────────────────

export async function getAdminProducts(params: {
  page: number;
  category?: string;
  search?: string;
  limit?: number;
}): Promise<{ rows: ProductRow[]; total: number }> {
  await requireModuleFor("loja");
  const db = await getDb();
  const { page, category, search, limit = 20 } = params;
  const offset = (page - 1) * limit;

  const conditions = [];

  if (category && category !== "all") {
    conditions.push(
      eq(
        products.category,
        category as "camisa_oficial" | "camisa_torcedor"
      )
    );
  }

  if (search && search.trim()) {
    const pattern = `%${search.trim()}%`;
    conditions.push(
      or(ilike(products.name, pattern), ilike(products.slug, pattern))
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalRow] = await db
    .select({ total: count() })
    .from(products)
    .where(whereClause);

  const rows = await db
    .select({
      id: products.id,
      name: products.name,
      slug: products.slug,
      category: products.category,
      priceCents: products.priceCents,
      salePriceCents: products.salePriceCents,
      saleEndsAt: products.saleEndsAt,
      imageUrl: products.imageUrl,
      active: products.active,
      comingSoon: products.comingSoon,
      limitedStock: products.limitedStock,
      order: products.order,
      stock: products.stock,
      requiresShipping: products.requiresShipping,
      weightGrams: products.weightGrams,
      widthCm: products.widthCm,
      heightCm: products.heightCm,
      lengthCm: products.lengthCm,
    })
    .from(products)
    .where(whereClause)
    .orderBy(desc(products.createdAt))
    .limit(limit)
    .offset(offset);

  const productIds = rows.map((r) => r.id);

  const colorVariantRows =
    productIds.length > 0
      ? await db
          .select({
            productId: productVariants.productId,
            color: productVariants.color,
            colorImageUrl: variantImageSql,
          })
          .from(productVariants)
          .leftJoin(productImages, eq(productImages.id, productVariants.imageId))
          .where(and(inArray(productVariants.productId, productIds), eq(productVariants.active, true)))
      : [];

  const galleryMap = await listGalleryUrls(db, productIds);

  const colorMap = new Map<string, ColorVariant[]>();
  const seen = new Set<string>();
  for (const v of colorVariantRows) {
    const key = `${v.productId}__${v.color ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const arr = colorMap.get(v.productId) ?? [];
    arr.push({ color: v.color, colorImageUrl: v.colorImageUrl });
    colorMap.set(v.productId, arr);
  }

  return {
    rows: rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      category: r.category,
      priceCents: r.priceCents,
      salePriceCents: r.salePriceCents ?? null,
      saleEndsAt: r.saleEndsAt ?? null,
      imageUrl: r.imageUrl ?? null,
      active: r.active,
      comingSoon: r.comingSoon,
      limitedStock: r.limitedStock,
      order: r.order,
      stock: r.stock ?? null,
      requiresShipping: r.requiresShipping,
      weightGrams: r.weightGrams ?? null,
      widthCm: r.widthCm ?? null,
      heightCm: r.heightCm ?? null,
      lengthCm: r.lengthCm ?? null,
      colorVariants: colorMap.get(r.id) ?? [],
      galleryUrls: galleryMap.get(r.id) ?? [],
    })),
    total: Number(totalRow.total),
  };
}

export async function getAdminProductById(
  id: string
): Promise<(ProductRow & { variants: VariantRow[]; images: ProductImageRow[] }) | null> {
  await requireModuleFor("loja");
  if (!idSchema.safeParse(id).success) return null;
  const db = await getDb();
  const productRows = await db
    .select()
    .from(products)
    .where(eq(products.id, id))
    .limit(1);

  if (!productRows[0]) return null;

  const product = productRows[0];

  const variants = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      color: productVariants.color,
      imageUrl: variantImageSql,
      imageId: productVariants.imageId,
      size: productVariants.size,
      stock: productVariants.stock,
      priceCents: productVariants.priceCents,
      active: productVariants.active,
    })
    .from(productVariants)
    .leftJoin(productImages, eq(productImages.id, productVariants.imageId))
    .where(eq(productVariants.productId, id))
    .orderBy(desc(productVariants.createdAt));
  const images = await listProductImages(db, id);

  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    category: product.category,
    priceCents: product.priceCents,
    salePriceCents: product.salePriceCents ?? null,
    saleEndsAt: product.saleEndsAt ?? null,
    imageUrl: product.imageUrl ?? null,
    active: product.active,
    comingSoon: product.comingSoon,
    limitedStock: product.limitedStock,
    order: product.order,
    stock: product.stock ?? null,
    requiresShipping: product.requiresShipping,
    weightGrams: product.weightGrams ?? null,
    widthCm: product.widthCm ?? null,
    heightCm: product.heightCm ?? null,
    lengthCm: product.lengthCm ?? null,
    colorVariants: [],
    images,
    variants: variants.map((v) => ({
      id: v.id,
      productId: v.productId,
      color: v.color ?? null,
      colorImageUrl: v.imageUrl ?? null,
      imageId: v.imageId ?? null,
      size: v.size,
      stock: v.stock ?? null,
      priceCents: v.priceCents ?? null,
      active: v.active,
    })),
  };
}

export async function createProduct(
  data: ProductInput
): Promise<{ success: boolean; id?: string; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  const image = parseOptionalImageUrl(data.imageUrl);
  if (!image.ok) return { success: false, error: INVALID_IMAGE_URL_ERROR };
  const db = await getDb();
  try {
    const [product] = await db
      .insert(products)
      .values({
        name: data.name,
        slug: data.slug,
        category: data.category,
        priceCents: data.priceCents,
        salePriceCents: data.salePriceCents ?? null,
        saleEndsAt: data.saleEndsAt ?? null,
        imageUrl: image.url ?? null,
        active: data.active,
        comingSoon: data.comingSoon ?? false,
        limitedStock: data.limitedStock ?? false,
        stock: data.stock ?? null,
        requiresShipping: data.requiresShipping ?? true,
        weightGrams: data.weightGrams ?? null,
        widthCm: data.widthCm ?? null,
        heightCm: data.heightCm ?? null,
        lengthCm: data.lengthCm ?? null,
      })
      .returning({ id: products.id });
    // A imagem principal também é a 1ª da galeria.
    if (image.url) await ensureProductImage(db, product.id, image.url);

    await logAudit("create_product", "product", product.id, { name: data.name, slug: data.slug });
    await revalidateShop();
    return { success: true, id: product.id };
  } catch (err) {
    console.error("createProduct error:", err);
    return { success: false, error: "Erro ao criar produto" };
  }
}

export async function updateProduct(
  id: string,
  data: Partial<ProductInput>
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(id).success) return { success: false, error: "Produto inválido." };
  const image = parseOptionalImageUrl(data.imageUrl);
  if (!image.ok) return { success: false, error: INVALID_IMAGE_URL_ERROR };
  const db = await getDb();
  try {
    const updateData: Partial<typeof products.$inferInsert> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.slug !== undefined) updateData.slug = data.slug;
    if (data.category !== undefined) updateData.category = data.category;
    if (data.priceCents !== undefined) updateData.priceCents = data.priceCents;
    if (data.salePriceCents !== undefined) updateData.salePriceCents = data.salePriceCents ?? null;
    if (data.saleEndsAt !== undefined) updateData.saleEndsAt = data.saleEndsAt ?? null;
    if (image.url !== undefined) updateData.imageUrl = image.url;
    if (data.active !== undefined) updateData.active = data.active;
    if (data.comingSoon !== undefined) updateData.comingSoon = data.comingSoon;
    if (data.limitedStock !== undefined) updateData.limitedStock = data.limitedStock;
    if (data.stock !== undefined) updateData.stock = data.stock ?? null;
    if (data.requiresShipping !== undefined) updateData.requiresShipping = data.requiresShipping;
    if (data.weightGrams !== undefined) updateData.weightGrams = data.weightGrams ?? null;
    if (data.widthCm !== undefined) updateData.widthCm = data.widthCm ?? null;
    if (data.heightCm !== undefined) updateData.heightCm = data.heightCm ?? null;
    if (data.lengthCm !== undefined) updateData.lengthCm = data.lengthCm ?? null;

    if (Object.keys(updateData).length === 0) return { success: false, error: "Nenhum campo para atualizar." };
    await db.update(products).set(updateData).where(eq(products.id, id));
    // Nova principal (ex.: agente de IA) também entra na galeria.
    if (image.url) await ensureProductImage(db, id, image.url);

    await logAudit("update_product", "product", id, data.name ? { name: data.name } : null);
    await revalidateShop();
    revalidatePath(`/admin/loja/${id}`);
    return { success: true };
  } catch (err) {
    console.error("updateProduct error:", err);
    return { success: false, error: "Erro ao atualizar produto" };
  }
}

export async function toggleProductActive(
  id: string,
  active: boolean
): Promise<void> {
  await requireModuleFor("loja");
  const db = await getDb();
  await db.update(products).set({ active }).where(eq(products.id, id));
  await revalidateShop();
}

export async function deleteProduct(
  id: string
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  const db = await getDb();
  await db.update(products).set({ active: false }).where(eq(products.id, id));
  await logAudit("delete_product", "product", id);
  await revalidateShop();
  return { success: true };
}

// ─── PRODUCT STOCK AGGREGATE ─────────────────────────────────────────────────

export async function getProductStockTotals(
  productIds: string[]
): Promise<Record<string, number>> {
  await requireModuleFor("loja");
  if (productIds.length === 0) return {};
  const db = await getDb();
  const rows = await db
    .select({
      productId: productVariants.productId,
      totalStock: sql<number>`coalesce(sum(${productVariants.stock}), 0)`,
    })
    .from(productVariants)
    .where(eq(productVariants.active, true))
    .groupBy(productVariants.productId);

  const map: Record<string, number> = {};
  for (const row of rows) {
    map[row.productId] = Number(row.totalStock);
  }
  return map;
}

// ─── VARIANTS ───────────────────────────────────────────────────────────────

/**
 * Imagem da variante a gravar: `imageId` da galeria (precisa ser do mesmo produto) ou, legado,
 * `colorImageUrl` solta (entra na galeria). undefined = não mexe; null = sem imagem; false = inválida.
 */
async function resolveVariantImageId(
  db: Awaited<ReturnType<typeof getDb>>,
  productId: string,
  data: { imageId?: string | null; colorImageUrl?: string | null }
): Promise<string | null | undefined | false> {
  if (data.imageId !== undefined) {
    if (data.imageId === null) return null;
    if (!idSchema.safeParse(data.imageId).success) return false;
    return (await imageBelongsToProduct(db, data.imageId, productId)) ? data.imageId : false;
  }
  if (data.colorImageUrl !== undefined) {
    const parsed = parseOptionalImageUrl(data.colorImageUrl);
    if (!parsed.ok) return false;
    if (!parsed.url) return null;
    return (await ensureProductImage(db, productId, parsed.url)) ?? false;
  }
  return undefined;
}

export async function createVariant(
  data: VariantInput
): Promise<{ success: boolean; id?: string; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(data.productId).success) return { success: false, error: "Produto inválido." };
  const db = await getDb();
  try {
    const imageId = await resolveVariantImageId(db, data.productId, data);
    if (imageId === false) return { success: false, error: "Imagem inválida para este produto." };
    const [variant] = await db
      .insert(productVariants)
      .values({
        productId: data.productId,
        color: data.color ?? null,
        imageId: imageId ?? null,
        size: data.size,
        stock: data.stock ?? null,
        priceCents: data.priceCents ?? null,
        active: data.active,
      })
      .returning({ id: productVariants.id });

    await revalidateShop();
    revalidatePath(`/admin/loja/${data.productId}`);
    return { success: true, id: variant.id };
  } catch (err) {
    console.error("createVariant error:", err);
    return { success: false, error: "Erro ao criar variante" };
  }
}

// ─── DUPLICATE PRODUCT ───────────────────────────────────────────────────────

export async function duplicateProduct(
  id: string
): Promise<{ success: boolean; id?: string; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  const db = await getDb();
  try {
    const original = await getAdminProductById(id);
    if (!original) return { success: false, error: "Produto não encontrado." };

    // Generate unique slug
    let slug = `${original.slug}-copia`;
    let counter = 1;
    while (true) {
      const [existing] = await db
        .select({ id: products.id })
        .from(products)
        .where(eq(products.slug, slug))
        .limit(1);
      if (!existing) break;
      slug = `${original.slug}-copia-${++counter}`;
    }

    const [newProduct] = await db
      .insert(products)
      .values({
        name: `${original.name} (Cópia)`,
        slug,
        category: original.category as "camisa_oficial" | "camisa_torcedor",
        priceCents: original.priceCents,
        imageUrl: original.imageUrl,
        active: false,
        stock: original.stock,
      })
      .returning({ id: products.id });

    // Galeria copiada; os vínculos das variantes apontam para as cópias.
    const imageIdMap = new Map<string, string>();
    for (const img of original.images) {
      const [copy] = await db
        .insert(productImages)
        .values({ productId: newProduct.id, url: img.url, position: img.position })
        .returning({ id: productImages.id });
      imageIdMap.set(img.id, copy.id);
    }

    if (original.variants.length > 0) {
      await db.insert(productVariants).values(
        original.variants.map((v) => ({
          productId: newProduct.id,
          color: v.color,
          imageId: v.imageId ? imageIdMap.get(v.imageId) ?? null : null,
          // Legado sem vínculo: mantém a URL antiga (ela já é a imagem efetiva).
          colorImageUrl: v.imageId ? null : v.colorImageUrl,
          size: v.size,
          stock: v.stock,
          priceCents: v.priceCents,
          active: v.active,
        }))
      );
    }

    await logAudit("duplicate_product", "product", newProduct.id, { sourceId: id });
    await revalidateShop();
    return { success: true, id: newProduct.id };
  } catch (err) {
    console.error("duplicateProduct error:", err);
    return { success: false, error: "Erro ao duplicar produto." };
  }
}

export async function updateVariant(
  id: string,
  data: Partial<Omit<VariantInput, "productId">>
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(id).success) return { success: false, error: "Variante inválida." };
  const db = await getDb();
  try {
    const updateData: Partial<typeof productVariants.$inferInsert> = {};
    if (data.color !== undefined) updateData.color = data.color ?? null;
    if (data.imageId !== undefined || data.colorImageUrl !== undefined) {
      const [current] = await db
        .select({ productId: productVariants.productId })
        .from(productVariants)
        .where(eq(productVariants.id, id))
        .limit(1);
      if (!current) return { success: false, error: "Variante não encontrada." };
      const imageId = await resolveVariantImageId(db, current.productId, data);
      if (imageId === false) return { success: false, error: "Imagem inválida para este produto." };
      updateData.imageId = imageId ?? null;
      updateData.colorImageUrl = null;
    }
    if (data.size !== undefined) updateData.size = data.size;
    if (data.stock !== undefined) updateData.stock = data.stock ?? null;
    if (data.priceCents !== undefined) updateData.priceCents = data.priceCents ?? null;
    if (data.active !== undefined) updateData.active = data.active;

    if (Object.keys(updateData).length === 0) return { success: false, error: "Nenhum campo para atualizar." };
    await db
      .update(productVariants)
      .set(updateData)
      .where(eq(productVariants.id, id));

    await revalidateShop();
    return { success: true };
  } catch (err) {
    console.error("updateVariant error:", err);
    return { success: false, error: "Erro ao atualizar variante" };
  }
}

export async function deleteVariant(
  id: string
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  const db = await getDb();
  await db.delete(productVariants).where(eq(productVariants.id, id));
  await revalidateShop();
  return { success: true };
}

export async function toggleVariantActive(
  id: string,
  active: boolean
): Promise<void> {
  await requireModuleFor("loja");
  const db = await getDb();
  await db
    .update(productVariants)
    .set({ active })
    .where(eq(productVariants.id, id));
  await revalidateShop();
}

// ─── GALERIA DE IMAGENS ──────────────────────────────────────────────────────

const addImagesSchema = z.object({
  productId: idSchema,
  urls: z.array(z.string()).min(1).max(10),
});

/** Adiciona imagens à galeria do produto (upload ou URL colada). Repetidas são ignoradas. */
export async function addProductImages(
  productId: string,
  urls: string[]
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  const parsed = addImagesSchema.safeParse({ productId, urls });
  if (!parsed.success) return { success: false, error: "Dados inválidos." };
  const clean = parsed.data.urls.map(safeProductImageUrl);
  if (clean.some((u) => !u)) return { success: false, error: INVALID_IMAGE_URL_ERROR };

  const db = await getDb();
  try {
    const existing = await listProductImages(db, parsed.data.productId);
    const fresh = [...new Set(clean as string[])].filter((u) => !existing.some((e) => e.url === u));
    if (existing.length + fresh.length > MAX_IMAGES_PER_PRODUCT) {
      return { success: false, error: `Limite de ${MAX_IMAGES_PER_PRODUCT} imagens por produto.` };
    }
    for (const url of fresh) {
      const id = await ensureProductImage(db, parsed.data.productId, url);
      if (!id) return { success: false, error: "Produto não encontrado." };
    }
    await logAudit("add_product_images", "product", parsed.data.productId, { count: fresh.length });
    await revalidateShop();
    revalidatePath(`/admin/loja/${parsed.data.productId}`);
    return { success: true };
  } catch (err) {
    console.error("addProductImages error:", err instanceof Error ? err.name : "erro");
    return { success: false, error: "Erro ao adicionar imagem." };
  }
}

/** Exclui a imagem da galeria. As variantes vinculadas a ela passam a usar a principal. */
export async function removeProductImage(imageId: string): Promise<{ success: boolean; error?: string; unlinked?: number }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(imageId).success) return { success: false, error: "Imagem inválida." };
  const db = await getDb();
  try {
    const result = await deleteGalleryImage(db, imageId);
    if (!result) return { success: false, error: "Imagem não encontrada." };
    await logAudit("delete_product_image", "product", result.productId, { imageId, unlinked: result.unlinked });
    await revalidateShop();
    revalidatePath(`/admin/loja/${result.productId}`);
    return { success: true, unlinked: result.unlinked };
  } catch (err) {
    console.error("removeProductImage error:", err instanceof Error ? err.name : "erro");
    return { success: false, error: "Erro ao excluir imagem." };
  }
}

/** Torna a imagem a principal do produto (capa da loja, carrinho e pedidos). */
export async function setProductPrincipalImage(imageId: string): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(imageId).success) return { success: false, error: "Imagem inválida." };
  const db = await getDb();
  try {
    const result = await setPrincipalImage(db, imageId);
    if (!result) return { success: false, error: "Imagem não encontrada." };
    await logAudit("set_product_principal_image", "product", result.productId, { imageId });
    await revalidateShop();
    revalidatePath(`/admin/loja/${result.productId}`);
    return { success: true };
  } catch (err) {
    console.error("setProductPrincipalImage error:", err instanceof Error ? err.name : "erro");
    return { success: false, error: "Erro ao definir a imagem principal." };
  }
}

/** Reordena a galeria: move a imagem uma posição. */
export async function moveProductImage(
  imageId: string,
  direction: "left" | "right"
): Promise<{ success: boolean; error?: string }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(imageId).success || (direction !== "left" && direction !== "right")) {
    return { success: false, error: "Dados inválidos." };
  }
  const db = await getDb();
  try {
    const result = await moveImage(db, imageId, direction);
    if (!result) return { success: false, error: "Imagem não encontrada." };
    await revalidateShop();
    revalidatePath(`/admin/loja/${result.productId}`);
    return { success: true };
  } catch (err) {
    console.error("moveProductImage error:", err instanceof Error ? err.name : "erro");
    return { success: false, error: "Erro ao reordenar." };
  }
}

/**
 * Vincula a variante a uma imagem da galeria (ou desvincula com null). Com `sameColor`, vale
 * para todas as variantes da mesma cor. A imagem precisa ser do mesmo produto.
 */
export async function setVariantImage(
  variantId: string,
  imageId: string | null,
  sameColor = false
): Promise<{ success: boolean; error?: string; updated?: number }> {
  const access = await checkModuleAccess("loja");
  if ("error" in access) return { success: false, error: access.error };
  if (!idSchema.safeParse(variantId).success || (imageId !== null && !idSchema.safeParse(imageId).success)) {
    return { success: false, error: "Dados inválidos." };
  }
  const db = await getDb();
  try {
    const result = await linkVariantImage(db, variantId, imageId, sameColor === true);
    if (!result.ok) return { success: false, error: result.error };
    await logAudit(imageId ? "link_variant_image" : "unlink_variant_image", "product", result.productId, {
      variantId,
      imageId,
      updated: result.updated,
    });
    await revalidateShop();
    revalidatePath(`/admin/loja/${result.productId}`);
    return { success: true, updated: result.updated };
  } catch (err) {
    console.error("setVariantImage error:", err instanceof Error ? err.name : "erro");
    return { success: false, error: "Erro ao vincular imagem." };
  }
}

// ─── BULK ACTIONS ────────────────────────────────────────────────────────────

export async function bulkUpdateProductsActive(
  ids: string[],
  active: boolean
): Promise<{ updated: number }> {
  await requireModuleFor("loja");
  if (ids.length === 0) return { updated: 0 };
  const db = await getDb();
  await db
    .update(products)
    .set({ active })
    .where(inArray(products.id, ids));

  await logAudit("bulk_update_products_active", "product", null, { ids, active, count: ids.length });

  await revalidateShop();
  return { updated: ids.length };
}

export async function reorderProducts(
  items: { id: string; order: number }[]
): Promise<void> {
  await requireModuleFor("loja");
  if (items.length === 0) return;
  const db = await getDb();
  await Promise.all(
    items.map(({ id, order }) =>
      db.update(products).set({ order }).where(eq(products.id, id))
    )
  );
  await revalidateShop();
}

export async function bulkDeleteProducts(
  ids: string[]
): Promise<{ deleted: number }> {
  await requireModuleFor("loja");
  if (ids.length === 0) return { deleted: 0 };
  const db = await getDb();
  await db
    .update(products)
    .set({ active: false })
    .where(inArray(products.id, ids));

  await logAudit("bulk_delete_products", "product", null, { ids, count: ids.length });

  await revalidateShop();
  return { deleted: ids.length };
}
