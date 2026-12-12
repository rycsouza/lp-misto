import { getDb } from "./client";
import {
  games,
  news,
  players,
  boardMembers,
  accountabilityReports,
  legends,
  personalities,
  timelineEvents,
  sponsors,
  products,
  productImages,
  productVariants,
  orders,
  orderItems,
  payments,
  siteConfig,
} from "./schema";
import { eq, gt, asc, desc, and, sql, count, getTableColumns, inArray } from "drizzle-orm";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { headers } from "next/headers";
import type { UpsellOffer } from "./schema/upsell";
import { listGalleryUrls } from "@/lib/shop/gallery";
import { productListImages } from "@/lib/shop/product-images";

/** Imagem da variante: a da galeria vinculada, senão a URL antiga da cor (legado). Exige o leftJoin. */
const variantImageSql = sql<string | null>`coalesce(${productImages.url}, ${productVariants.colorImageUrl})`;

// Leituras PÚBLICAS quentes (home/vitrine) são cacheadas ENTRE requests por
// tenant, com TTL curto, para reduzir carga no banco e no runtime sob tráfego.
// Trade-off: conteúdo admin aparece no site público com até `PUBLIC_READ_TTL`
// de atraso (edições continuam instantâneas no próprio painel admin).
// Onde há leitura quente repetida no MESMO request, seguimos usando React cache().
const PUBLIC_READ_TTL = 60; // segundos

/** Slug do tenant atual — isola o cache. Fora de request-scope, usa "localhost" (dev). */
export async function currentTenantSlug(): Promise<string> {
  try {
    return (await headers()).get("x-tenant-slug") ?? "localhost";
  } catch {
    return "localhost";
  }
}

/**
 * Cache de leitura pública por tenant. A chave SEMPRE inclui o slug, então o
 * valor de um tenant nunca vaza para outro. Em cache-miss, `fn` roda com o `db`
 * já resolvido para este request (mesmo slug da chave); em hit, `fn` nem é chamada.
 * Invalidação futura: `revalidateTag('tenant:<slug>')`.
 */
export function tenantRead<T>(key: string, slug: string, fn: () => Promise<T>): Promise<T> {
  return unstable_cache(fn, [key, slug], {
    revalidate: PUBLIC_READ_TTL,
    tags: [`tenant:${slug}`],
  })();
}

/**
 * Condição SQL "venda aberta": agora < encerramento de venda do jogo. Quando o
 * jogo não define `ticket_sales_ends_at`, o padrão é o FIM DO DIA do jogo
 * (23:59:59 no fuso America/Sao_Paulo) — assim a venda não fecha no kickoff.
 * Use dentro de and(...) nas queries que gateiam a COMPRA (não a exibição).
 */
export function ticketSalesOpen() {
  return sql`now() < coalesce(${games.ticketSalesEndsAt}, ((${games.date} AT TIME ZONE 'America/Sao_Paulo')::date + interval '1 day') AT TIME ZONE 'America/Sao_Paulo')`;
}

export async function getNextHomeGame() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getNextHomeGame", slug, async () => {
    const result = await db
      .select()
      .from(games)
      .where(and(eq(games.isHome, true), eq(games.active, true), ticketSalesOpen()))
      .orderBy(asc(games.date))
      .limit(1);
    return result[0] ?? null;
  });
}

export async function getActiveHomeGames() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveHomeGames", slug, () =>
    db
      .select({
        id: games.id,
        competition: games.competition,
        round: games.round,
        date: games.date,
        opponent: games.opponent,
        opponentCrestUrl: games.opponentCrestUrl,
        venue: games.venue,
      })
      .from(games)
      .where(and(eq(games.isHome, true), eq(games.active, true), ticketSalesOpen()))
      .orderBy(asc(games.date))
  );
}

export async function getNextGame() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getNextGame", slug, async () => {
    const result = await db
      .select()
      .from(games)
      .where(and(eq(games.active, true), gt(games.date, new Date())))
      .orderBy(asc(games.date))
      .limit(1);
    return result[0] ?? null;
  });
}

export async function getActiveNews() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveNews", slug, () =>
    db
      .select()
      .from(news)
      .where(eq(news.active, true))
      .orderBy(desc(news.featured), desc(news.publishedAt))
  );
}

export async function getActivePlayers(season: number) {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead(`getActivePlayers:${season}`, slug, () =>
    db
      .select()
      .from(players)
      .where(and(eq(players.active, true), eq(players.season, season)))
      .orderBy(asc(players.number))
  );
}

export async function getActiveBoardMembers() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveBoardMembers", slug, () =>
    db
      .select()
      .from(boardMembers)
      .where(eq(boardMembers.active, true))
      .orderBy(asc(boardMembers.order))
  );
}

/** Prestação de contas ativa (público) — mais recente primeiro. */
export async function getActiveAccountabilityReports() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveAccountabilityReports", slug, () =>
    db
      .select({
        id: accountabilityReports.id,
        title: accountabilityReports.title,
        fileUrl: accountabilityReports.fileUrl,
      })
      .from(accountabilityReports)
      .where(eq(accountabilityReports.active, true))
      .orderBy(asc(accountabilityReports.order), desc(accountabilityReports.createdAt))
  ).catch(() => [] as { id: string; title: string; fileUrl: string }[]);
}

export async function getActiveLegends() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveLegends", slug, () =>
    db
      .select()
      .from(legends)
      .where(eq(legends.active, true))
      .orderBy(asc(legends.order))
  );
}

export async function getActivePersonalities() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActivePersonalities", slug, () =>
    db
      .select()
      .from(personalities)
      .where(eq(personalities.active, true))
      .orderBy(asc(personalities.order))
  );
}

export async function getTimelineEvents() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getTimelineEvents", slug, () =>
    db.select().from(timelineEvents).orderBy(asc(timelineEvents.order))
  );
}

export async function getActiveSponsors() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveSponsors", slug, () =>
    db
      .select()
      .from(sponsors)
      .where(eq(sponsors.active, true))
      .orderBy(asc(sponsors.tier), asc(sponsors.order))
  );
}

export async function getActiveProducts() {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getActiveProducts", slug, () => getActiveProductsUncached(db));
}

async function getActiveProductsUncached(db: Awaited<ReturnType<typeof getDb>>) {
  const productRows = await db
    .select({
      ...getTableColumns(products),
      variantCount: count(productVariants.id),
    })
    .from(products)
    .leftJoin(
      productVariants,
      and(eq(productVariants.productId, products.id), eq(productVariants.active, true))
    )
    .where(eq(products.active, true))
    .groupBy(products.id)
    .orderBy(asc(products.order), asc(products.createdAt));

  if (productRows.length === 0) return [];

  const productIds = productRows.map((p) => p.id);
  const allVariants = await db
    .select({
      productId: productVariants.productId,
      color: productVariants.color,
      colorImageUrl: variantImageSql,
      priceCents: productVariants.priceCents,
    })
    .from(productVariants)
    .leftJoin(productImages, eq(productImages.id, productVariants.imageId))
    .where(and(inArray(productVariants.productId, productIds), eq(productVariants.active, true)));
  const galleryMap = await listGalleryUrls(db, productIds);

  // Preços de variante por produto (para "a partir de" na vitrine).
  const variantPricesMap = new Map<string, (number | null)[]>();
  for (const v of allVariants) {
    const arr = variantPricesMap.get(v.productId) ?? [];
    arr.push(v.priceCents);
    variantPricesMap.set(v.productId, arr);
  }

  // Unique colors per product (preserves insertion order)
  const colorMap = new Map<string, { color: string | null; colorImageUrl: string | null }[]>();
  const seenColorKeys = new Set<string>();
  for (const v of allVariants) {
    const key = `${v.productId}__${v.color ?? ""}`;
    if (seenColorKeys.has(key)) continue;
    seenColorKeys.add(key);
    const arr = colorMap.get(v.productId) ?? [];
    arr.push({ color: v.color, colorImageUrl: v.colorImageUrl });
    colorMap.set(v.productId, arr);
  }

  const now = new Date();
  return productRows.map((p) => {
    const onSale =
      p.salePriceCents !== null &&
      p.salePriceCents !== undefined &&
      (p.saleEndsAt === null || p.saleEndsAt === undefined || p.saleEndsAt > now);
    const base = onSale ? p.salePriceCents! : p.priceCents;
    // Conjunto de preços possíveis: variante com preço próprio usa o dela;
    // variante sem preço (ou produto sem variantes) usa o preço-base do produto.
    const vPrices = variantPricesMap.get(p.id) ?? [];
    const priceSet = new Set<number>(
      vPrices.length === 0 ? [base] : vPrices.map((vp) => vp ?? base)
    );
    const fromPriceCents = Math.min(...priceSet);
    const hasMultiplePrices = priceSet.size > 1;
    return {
      ...p,
      colorVariants: colorMap.get(p.id) ?? [],
      images: galleryMap.get(p.id) ?? [],
      effectivePriceCents: base,
      onSale,
      fromPriceCents,
      hasMultiplePrices,
    };
  });
}

// site_config é a leitura mais quente do site (layout, metadata e ~13 consumidores
// por request). Duas camadas: React cache() dedupa no MESMO request; tenantRead
// (unstable_cache 60s por tenant) evita 1 query por pageview entre requests.
// Edições no admin invalidam na hora via revalidateTag(`tenant:<slug>`) nas
// server actions de escrita de config.
export const getAllSiteConfig = cache(async () => {
  const slug = await currentTenantSlug();
  const db = await getDb();
  return tenantRead("getAllSiteConfig", slug, () => db.select().from(siteConfig));
});

const SIZE_ORDER_MAP: Record<string, number> = { PP: 0, P: 1, M: 2, G: 3, GG: 4, XGG: 5, Único: 6 };

/**
 * Ordenação de tamanhos: letras conhecidas primeiro (PP→Único), depois tamanhos
 * numéricos em ordem crescente (12, 13, 14…), e por fim quaisquer outros (A-Z).
 */
function compareSizes(a: string, b: string): number {
  const key = (s: string): [number, number, string] => {
    const known = SIZE_ORDER_MAP[s];
    if (known !== undefined) return [0, known, s];
    const n = Number(s.replace(",", "."));
    if (s.trim() !== "" && !Number.isNaN(n)) return [1, n, s];
    return [2, 0, s];
  };
  const [ga, va, sa] = key(a);
  const [gb, vb, sb] = key(b);
  if (ga !== gb) return ga - gb;
  if (va !== vb) return va - vb;
  return sa.localeCompare(sb);
}

export const getProductBySlug = cache(async (slug: string) => {
  const tenant = await currentTenantSlug();
  const db = await getDb();
  return tenantRead(`getProductBySlug:${slug}`, tenant, async () => {
    const [product] = await db
      .select()
      .from(products)
      .where(and(eq(products.slug, slug), eq(products.active, true)))
      .limit(1);
    if (!product) return null;

    const rawVariants = await db
      .select({
        ...getTableColumns(productVariants),
        // Imagem da galeria vinculada; senão a URL antiga da cor (legado).
        colorImageUrl: variantImageSql,
      })
      .from(productVariants)
      .leftJoin(productImages, eq(productImages.id, productVariants.imageId))
      .where(and(eq(productVariants.productId, product.id), eq(productVariants.active, true)));

    // Sort by color then size (tamanhos numéricos em ordem crescente)
    const variants = rawVariants.sort((a, b) => {
      const colorCmp = (a.color ?? "").localeCompare(b.color ?? "");
      if (colorCmp !== 0) return colorCmp;
      return compareSizes(a.size, b.size);
    });

    // Cores na ordem em que aparecem; a imagem da cor é a da 1ª variante dela que tiver imagem.
    const colors: { color: string; colorImageUrl: string | null }[] = [];
    for (const v of variants) {
      if (!v.color) continue;
      const c = colors.find((x) => x.color === v.color);
      if (!c) colors.push({ color: v.color, colorImageUrl: v.colorImageUrl });
      else if (!c.colorImageUrl && v.colorImageUrl) c.colorImageUrl = v.colorImageUrl;
    }

    // Galeria: principal primeiro, depois as outras (e imagens antigas de variante, sem repetir).
    const gallery = (await listGalleryUrls(db, [product.id])).get(product.id) ?? [];
    const images = productListImages(product.imageUrl, [...gallery, ...variants.map((v) => v.colorImageUrl)]);

    return { ...product, variants, colors, images };
  });
});

export async function getApplicableUpsellOffer(input: {
  purchaseType: "ticket" | "product";
  totalCents: number;
  productIds?: string[];
}): Promise<(UpsellOffer & { discountedPriceCents: number }) | null> {
  try {
    const db = await getDb();
    const { upsellOffers } = await import("./schema");
    const rows = await db
      .select()
      .from(upsellOffers)
      .where(eq(upsellOffers.active, true))
      .orderBy(desc(upsellOffers.discountPct)); // best discount first

    for (const offer of rows) {
      // Check minimum order
      if (offer.minOrderCents > 0 && input.totalCents < offer.minOrderCents) continue;

      // Oferta de ingresso precisa de um jogo definido — sem jogo, não exibe
      // (evita cobrar/oferecer um ingresso que não pode ser materializado).
      if (offer.offerType === "ticket" && !offer.offerGameId) continue;

      // Check trigger type
      const matches =
        offer.triggerType === "any" ||
        (offer.triggerType === "ticket" && input.purchaseType === "ticket") ||
        (offer.triggerType === "product" && input.purchaseType === "product") ||
        (offer.triggerType === "specific_product" &&
          input.productIds?.includes(offer.triggerProductId ?? ""));

      if (!matches) continue;

      const qty = offer.offerQuantity ?? 1;
      const perUnitDiscounted = Math.round(offer.originalPriceCents * (1 - offer.discountPct / 100));
      const discountedPriceCents = perUnitDiscounted * qty;
      return { ...offer, discountedPriceCents };
    }
    return null;
  } catch {
    return null;
  }
}

export async function getOrdersByWhatsapp(whatsappDigits: string) {
  return getOrdersWhere(
    sql`regexp_replace(${orders.customerWhatsapp}, '[^0-9]', '', 'g') = ${whatsappDigits}`
  );
}

/** Pedidos do e-mail (área logada — só com e-mail CONFIRMADO da conta). */
export async function getOrdersByEmail(email: string) {
  return getOrdersWhere(sql`lower(${orders.customerEmail}) = ${email.trim().toLowerCase()}`);
}

/** Um pedido no mesmo formato da conta do cliente (itens, pagamento, jogo, imagens). */
export async function getOrderByIdForCustomerView(id: string) {
  return getOrdersWhere(sql`${orders.id} = ${id}`);
}

async function getOrdersWhere(condition: ReturnType<typeof sql>) {
  const db = await getDb();
  const matchingOrders = await db
    .select()
    .from(orders)
    .where(condition)
    .orderBy(desc(orders.createdAt));

  if (matchingOrders.length === 0) return [];

  const orderIds = matchingOrders.map((o) => o.id);

  const [items, orderPayments] = await Promise.all([
    db
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, orderIds))
      .orderBy(asc(orderItems.createdAt)),
    db
      .select()
      .from(payments)
      .where(inArray(payments.orderId, orderIds))
      .orderBy(desc(payments.createdAt)),
  ]);

  // Fetch game data for ticket items (via referenceId → games.id)
  const ticketGameIds = [
    ...new Set(
      items
        .filter((i) => i.type === "ticket" && i.referenceId)
        .map((i) => i.referenceId!)
    ),
  ];

  // Fetch product images: referenceId = productId, metadata.variantId = variantId
  const productItems = items.filter((i) => i.type === "product" && i.referenceId);
  const productIds = [...new Set(productItems.map((i) => i.referenceId!))];
  const variantIds = [
    ...new Set(
      productItems
        .map((i) => (i.metadata as Record<string, unknown> | null)?.variantId as string | undefined)
        .filter((v): v is string => !!v)
    ),
  ];

  const [ticketGames, productRows, variantRows] = await Promise.all([
    ticketGameIds.length > 0
      ? db
          .select({
            id: games.id,
            opponent: games.opponent,
            opponentCrestUrl: games.opponentCrestUrl,
            date: games.date,
            venue: games.venue,
            competition: games.competition,
          })
          .from(games)
          .where(inArray(games.id, ticketGameIds))
      : Promise.resolve([]),
    productIds.length > 0
      ? db
          .select({ id: products.id, imageUrl: products.imageUrl })
          .from(products)
          .where(inArray(products.id, productIds))
      : Promise.resolve([]),
    variantIds.length > 0
      ? db
          .select({ id: productVariants.id, colorImageUrl: variantImageSql })
          .from(productVariants)
          .leftJoin(productImages, eq(productImages.id, productVariants.imageId))
          .where(inArray(productVariants.id, variantIds))
      : Promise.resolve([]),
  ]);

  const gameMap = Object.fromEntries(ticketGames.map((g) => [g.id, g]));
  const productImageMap = Object.fromEntries(productRows.map((p) => [p.id, p.imageUrl]));
  const variantImageMap = Object.fromEntries(variantRows.map((v) => [v.id, v.colorImageUrl]));

  return matchingOrders.map((order) => ({
    ...order,
    items: items.filter((i) => i.orderId === order.id).map((item) => {
      const meta = item.metadata as Record<string, unknown> | null;
      const variantId = meta?.variantId as string | undefined;
      const imageUrl =
        (variantId ? variantImageMap[variantId] : null) ??
        (item.referenceId ? productImageMap[item.referenceId] : null) ??
        null;

      return {
        ...item,
        imageUrl,
        game:
          item.type === "ticket" && item.referenceId
            ? (gameMap[item.referenceId] ?? null)
            : null,
      };
    }),
    payment: orderPayments.find((p) => p.orderId === order.id) ?? null,
  }));
}
