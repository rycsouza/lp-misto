import { describe, it, expect } from "vitest";
import { productListImages, variantImageUrl } from "./product-images";

describe("productListImages", () => {
  it("a imagem principal é a capa, depois as outras da galeria", () => {
    expect(productListImages("nova.jpg", ["preta.jpg", "branca.jpg"])).toEqual(["nova.jpg", "preta.jpg", "branca.jpg"]);
  });

  it("sem imagem principal: só as outras; sem nada: vazio", () => {
    expect(productListImages(null, ["preta.jpg", null])).toEqual(["preta.jpg"]);
    expect(productListImages(undefined, [])).toEqual([]);
  });

  it("não repete a mesma URL (principal também está na galeria)", () => {
    expect(productListImages("preta.jpg", ["preta.jpg", "branca.jpg", "branca.jpg"])).toEqual(["preta.jpg", "branca.jpg"]);
  });
});

describe("variantImageUrl", () => {
  it("vinculada da galeria vence a URL antiga", () => {
    expect(variantImageUrl({ imageUrl: "galeria.jpg", colorImageUrl: "antiga.jpg" })).toBe("galeria.jpg");
  });
  it("sem vínculo: usa a antiga (legado); sem nada: null", () => {
    expect(variantImageUrl({ imageUrl: null, colorImageUrl: "antiga.jpg" })).toBe("antiga.jpg");
    expect(variantImageUrl({})).toBeNull();
  });
});
