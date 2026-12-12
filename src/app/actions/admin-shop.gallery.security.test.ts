import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Galeria de imagens do produto (painel): só quem tem o módulo "loja"; ids e URLs validados
 * antes do banco; variante só aponta para imagem do mesmo produto.
 */
const P1 = "11111111-1111-4111-8111-111111111111";
const IMG = "33333333-3333-4333-8333-333333333333";
const VAR = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  denied: false,
  dbCalls: 0,
  calls: [] as unknown[][],
  belongs: true,
  link: { ok: true, productId: "p", updated: 1 } as { ok: true; productId: string; updated: number } | { ok: false; error: string },
  audits: [] as unknown[][],
}));

vi.mock("@/lib/admin/auth-guard", () => ({
  checkModuleAccess: async () => (h.denied ? { error: "Sem permissão." } : { session: { role: "admin" } }),
  requireModuleFor: async () => {
    if (h.denied) throw new Error("forbidden");
    return {};
  },
}));
vi.mock("@/lib/audit", () => ({ logAudit: async (...a: unknown[]) => void h.audits.push(a) }));
vi.mock("@/lib/db/queries", () => ({ currentTenantSlug: async () => "clube-a" }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/db/client", () => ({
  getDb: async () => {
    h.dbCalls++;
    const chain: unknown = new Proxy(function () {}, {
      get: (_t, prop) => {
        if (prop === "then") return (res: (v: unknown) => void) => res([{ id: VAR, productId: P1 }]);
        return () => chain;
      },
      apply: () => chain,
    });
    return { update: () => chain, insert: () => chain, select: () => chain, delete: () => chain };
  },
}));
vi.mock("@/lib/shop/gallery", () => ({
  MAX_IMAGES_PER_PRODUCT: 30,
  listProductImages: async () => [],
  listGalleryUrls: async () => new Map(),
  ensureProductImage: async (...a: unknown[]) => {
    h.calls.push(["ensure", ...a.slice(1)]);
    return IMG;
  },
  imageBelongsToProduct: async () => h.belongs,
  linkVariantImage: async (...a: unknown[]) => {
    h.calls.push(["link", ...a.slice(1)]);
    return h.link;
  },
  deleteProductImage: async () => ({ productId: P1, unlinked: 0 }),
  setPrincipalImage: async () => ({ productId: P1 }),
  moveImage: async () => ({ productId: P1 }),
}));

import {
  addProductImages,
  createVariant,
  moveProductImage,
  removeProductImage,
  setProductPrincipalImage,
  setVariantImage,
  updateProduct,
} from "./admin-shop";

beforeEach(() => {
  h.denied = false;
  h.dbCalls = 0;
  h.calls = [];
  h.belongs = true;
  h.link = { ok: true, productId: P1, updated: 1 };
  h.audits = [];
});

describe("sem o módulo loja: nada é gravado", () => {
  it("todas as ações da galeria recusam antes do banco", async () => {
    h.denied = true;
    const results = await Promise.all([
      addProductImages(P1, ["https://cdn.example.com/a.jpg"]),
      removeProductImage(IMG),
      setProductPrincipalImage(IMG),
      moveProductImage(IMG, "left"),
      setVariantImage(VAR, IMG, true),
    ]);
    for (const r of results) expect(r.success).toBe(false);
    expect(h.dbCalls).toBe(0);
    expect(h.calls).toEqual([]);
  });
});

describe("validação de entrada", () => {
  it("ids que não são UUID são recusados sem tocar o banco", async () => {
    expect((await removeProductImage("1 OR 1=1")).success).toBe(false);
    expect((await setProductPrincipalImage("../x")).success).toBe(false);
    expect((await setVariantImage(VAR, "nao-uuid")).success).toBe(false);
    expect((await setVariantImage("x", null)).success).toBe(false);
    expect((await moveProductImage(IMG, "up" as never)).success).toBe(false);
    expect((await addProductImages("x", ["https://cdn.example.com/a.jpg"])).success).toBe(false);
    expect(h.dbCalls).toBe(0);
  });

  it("URL perigosa ou http é recusada (galeria, produto e variante)", async () => {
    for (const bad of ["javascript:alert(1)", "data:image/png;base64,AA", "http://cdn.example.com/a.jpg"]) {
      expect((await addProductImages(P1, [bad])).success, bad).toBe(false);
      expect((await updateProduct(P1, { imageUrl: bad })).success, bad).toBe(false);
    }
    expect(h.calls).toEqual([]);
    const r = await createVariant({ productId: P1, size: "M", active: true, colorImageUrl: "javascript:alert(1)" });
    expect(r.success).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("muitas imagens de uma vez são recusadas", async () => {
    const urls = Array.from({ length: 11 }, (_, i) => `https://cdn.example.com/${i}.jpg`);
    expect((await addProductImages(P1, urls)).success).toBe(false);
    expect(h.dbCalls).toBe(0);
  });
});

describe("vínculo da variante", () => {
  it("criar variante com imagem de OUTRO produto é recusado", async () => {
    h.belongs = false;
    const r = await createVariant({ productId: P1, size: "M", active: true, imageId: IMG });
    expect(r).toEqual({ success: false, error: "Imagem inválida para este produto." });
  });

  it("vínculo recusado pela regra do produto devolve o erro e não audita", async () => {
    h.link = { ok: false, error: "Essa imagem não é deste produto." };
    const r = await setVariantImage(VAR, IMG, false);
    expect(r).toEqual({ success: false, error: "Essa imagem não é deste produto." });
    expect(h.audits).toEqual([]);
  });

  it("vincular e desvincular registram auditoria; 'mesma cor' só com true explícito", async () => {
    await setVariantImage(VAR, IMG, true);
    await setVariantImage(VAR, null, "sim" as never);
    expect(h.calls).toEqual([
      ["link", VAR, IMG, true],
      ["link", VAR, null, false],
    ]);
    expect(h.audits.map((a) => a[0])).toEqual(["link_variant_image", "unlink_variant_image"]);
  });

  it("legado (agente de IA): colorImageUrl https entra na galeria e vira o vínculo", async () => {
    const r = await createVariant({ productId: P1, size: "G", active: true, colorImageUrl: "https://cdn.example.com/cor.jpg" });
    expect(r.success).toBe(true);
    expect(h.calls).toEqual([["ensure", P1, "https://cdn.example.com/cor.jpg"]]);
  });
});
