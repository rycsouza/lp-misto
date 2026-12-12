import { describe, it, expect, beforeEach } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { productImages, products, productVariants } from "@/lib/db/schema";
import {
  MAX_IMAGES_PER_PRODUCT,
  deleteProductImage,
  ensureProductImage,
  linkVariantImage,
  moveImage,
  setPrincipalImage,
} from "./gallery";

/**
 * Galeria do produto: a imagem é do produto; a variante só aponta para imagem do MESMO
 * produto; excluir desvincula e passa a principal adiante; sem duplicar nem passar do limite.
 *
 * Banco falso: cada consulta aguardada recebe a próxima resposta da fila; escritas são gravadas.
 */
type Write = { op: "insert" | "update" | "delete"; table: unknown; values?: Record<string, unknown>; where?: string; params?: unknown[] };

let queue: unknown[][] = [];
let writes: Write[] = [];
const dialect = new PgDialect();

function chain(op: "select" | "insert" | "update" | "delete", table?: unknown) {
  const w: Write | null = op === "select" ? null : { op, table };
  if (w) writes.push(w);
  const p: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") {
          return (res: (v: unknown) => unknown) => Promise.resolve(queue.length ? queue.shift() : []).then(res);
        }
        return (...args: unknown[]) => {
          if (w && (prop === "values" || prop === "set")) w.values = args[0] as Record<string, unknown>;
          if (w && prop === "where") {
            const q = dialect.sqlToQuery(args[0] as never);
            w.where = q.sql;
            w.params = q.params;
          }
          return p;
        };
      },
    }
  );
  return p;
}

const db = {
  select: () => chain("select"),
  insert: (t: unknown) => chain("insert", t),
  update: (t: unknown) => chain("update", t),
  delete: (t: unknown) => chain("delete", t),
} as never;

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const IMG = "33333333-3333-4333-8333-333333333333";
const VAR = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  queue = [];
  writes = [];
});

describe("ensureProductImage", () => {
  it("URL já na galeria: devolve a imagem existente, sem inserir", async () => {
    queue = [[{ id: IMG }]];
    expect(await ensureProductImage(db, P1, "https://cdn.example.com/a.jpg")).toBe(IMG);
    expect(writes).toEqual([]);
  });

  it("1ª imagem de produto sem principal: entra na posição 0 e vira a principal", async () => {
    queue = [[], [{ id: P1, imageUrl: null }], [{ n: 0, maxPos: -1 }], [{ id: IMG }]];
    expect(await ensureProductImage(db, P1, "https://cdn.example.com/a.jpg")).toBe(IMG);
    const ins = writes.find((x) => x.op === "insert");
    expect(ins?.table).toBe(productImages);
    expect(ins?.values).toMatchObject({ productId: P1, url: "https://cdn.example.com/a.jpg", position: 0 });
    const upd = writes.find((x) => x.op === "update");
    expect(upd?.table).toBe(products);
    expect(upd?.values).toEqual({ imageUrl: "https://cdn.example.com/a.jpg" });
  });

  it("produto com principal: entra no fim e não troca a principal", async () => {
    queue = [[], [{ id: P1, imageUrl: "https://cdn.example.com/capa.jpg" }], [{ n: 2, maxPos: 1 }], [{ id: IMG }]];
    await ensureProductImage(db, P1, "https://cdn.example.com/b.jpg");
    expect(writes.find((x) => x.op === "insert")?.values).toMatchObject({ position: 2 });
    expect(writes.some((x) => x.op === "update")).toBe(false);
  });

  it("galeria cheia ou produto inexistente: não insere", async () => {
    queue = [[], [{ id: P1, imageUrl: null }], [{ n: MAX_IMAGES_PER_PRODUCT, maxPos: 29 }]];
    expect(await ensureProductImage(db, P1, "https://cdn.example.com/c.jpg")).toBeNull();
    queue = [[], []];
    expect(await ensureProductImage(db, P2, "https://cdn.example.com/c.jpg")).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe("linkVariantImage", () => {
  it("imagem de OUTRO produto é recusada sem gravar nada", async () => {
    queue = [[{ id: VAR, productId: P1, color: "Branca" }], [{ id: IMG, productId: P2, url: "x" }]];
    const r = await linkVariantImage(db, VAR, IMG, false);
    expect(r).toEqual({ ok: false, error: "Essa imagem não é deste produto." });
    expect(writes).toEqual([]);
  });

  it("variante inexistente → erro", async () => {
    queue = [[]];
    expect(await linkVariantImage(db, VAR, IMG, false)).toMatchObject({ ok: false });
    expect(writes).toEqual([]);
  });

  it("vincula só a variante e limpa a URL antiga", async () => {
    queue = [[{ id: VAR, productId: P1, color: "Branca" }], [{ id: IMG, productId: P1, url: "x" }], [{ id: VAR }]];
    const r = await linkVariantImage(db, VAR, IMG, false);
    expect(r).toEqual({ ok: true, productId: P1, updated: 1 });
    const upd = writes[0];
    expect(upd.table).toBe(productVariants);
    expect(upd.values).toEqual({ imageId: IMG, colorImageUrl: null });
    expect(upd.params).toEqual([VAR]);
  });

  it("mesma cor: aplica a todas as variantes da cor, só deste produto", async () => {
    queue = [[{ id: VAR, productId: P1, color: "Preta" }], [{ id: IMG, productId: P1, url: "x" }], [{ id: "a" }, { id: "b" }]];
    const r = await linkVariantImage(db, VAR, IMG, true);
    expect(r).toMatchObject({ ok: true, updated: 2 });
    expect(writes[0].params).toEqual([P1, "Preta"]);
  });

  it("desvincular (null) não consulta imagem e limpa os dois campos", async () => {
    queue = [[{ id: VAR, productId: P1, color: null }], [{ id: VAR }]];
    const r = await linkVariantImage(db, VAR, null, true);
    expect(r).toMatchObject({ ok: true, updated: 1 });
    expect(writes[0].values).toEqual({ imageId: null, colorImageUrl: null });
    // Sem cor, "mesma cor" vira só a própria variante.
    expect(writes[0].params).toEqual([VAR]);
  });
});

describe("deleteProductImage", () => {
  it("desvincula as variantes, exclui e passa a principal para a próxima", async () => {
    queue = [
      [{ id: IMG, productId: P1, url: "https://cdn.example.com/capa.jpg" }], // getProductImage
      [{ id: "v1" }, { id: "v2" }], // desvincula
      [], // delete
      [{ imageUrl: "https://cdn.example.com/capa.jpg" }], // principal atual
      [{ id: "next", url: "https://cdn.example.com/b.jpg", position: 1 }], // próxima
      [],
    ];
    const r = await deleteProductImage(db, IMG);
    expect(r).toEqual({ productId: P1, unlinked: 2 });
    expect(writes[0]).toMatchObject({ op: "update", table: productVariants, values: { imageId: null, colorImageUrl: null } });
    expect(writes[1]).toMatchObject({ op: "delete", table: productImages });
    expect(writes[2]).toMatchObject({ op: "update", table: products, values: { imageUrl: "https://cdn.example.com/b.jpg" } });
  });

  it("última imagem e era a principal: produto fica sem imagem", async () => {
    queue = [[{ id: IMG, productId: P1, url: "u" }], [], [], [{ imageUrl: "u" }], [], []];
    await deleteProductImage(db, IMG);
    expect(writes.at(-1)).toMatchObject({ table: products, values: { imageUrl: null } });
  });

  it("não era a principal: a principal não muda", async () => {
    queue = [[{ id: IMG, productId: P1, url: "u" }], [], [], [{ imageUrl: "outra" }]];
    await deleteProductImage(db, IMG);
    expect(writes.some((x) => x.table === products)).toBe(false);
  });

  it("imagem inexistente → null, nada gravado", async () => {
    queue = [[]];
    expect(await deleteProductImage(db, IMG)).toBeNull();
    expect(writes).toEqual([]);
  });
});

describe("principal e ordem", () => {
  it("tornar principal grava a URL no produto e leva a imagem para o início", async () => {
    queue = [
      [{ id: IMG, productId: P1, url: "u3" }],
      [],
      [
        { id: "i1", url: "u1", position: 0 },
        { id: IMG, url: "u3", position: 1 },
      ],
    ];
    await setPrincipalImage(db, IMG);
    expect(writes[0]).toMatchObject({ table: products, values: { imageUrl: "u3" } });
    const renum = writes.filter((x) => x.table === productImages).map((x) => [x.params?.[0], x.values?.position]);
    expect(renum).toEqual([
      [IMG, 0],
      ["i1", 1],
    ]);
  });

  it("mover para a direita troca com a vizinha; na ponta não faz nada", async () => {
    const list = [
      { id: IMG, url: "a", position: 0 },
      { id: "i2", url: "b", position: 1 },
    ];
    queue = [[{ id: IMG, productId: P1, url: "a" }], list];
    await moveImage(db, IMG, "right");
    expect(writes.map((x) => [x.params?.[0], x.values?.position])).toEqual([
      ["i2", 0],
      [IMG, 1],
    ]);
    writes = [];
    queue = [[{ id: IMG, productId: P1, url: "a" }], list];
    await moveImage(db, IMG, "left");
    expect(writes).toEqual([]);
  });
});
