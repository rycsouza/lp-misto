import { describe, it, expect } from "vitest";
import { safeProductImageUrl } from "./image-url";

describe("safeProductImageUrl", () => {
  it("aceita https (upload do Cloudinary ou colada)", () => {
    const u = "https://res.cloudinary.com/demo/image/upload/v1/misto/loja/abc.png";
    expect(safeProductImageUrl(u)).toBe(u);
    expect(safeProductImageUrl(`  ${u}  `)).toBe(u);
    expect(safeProductImageUrl("https://cdn.example.com/camisa.jpg?w=800")).toBe("https://cdn.example.com/camisa.jpg?w=800");
  });

  it("recusa esquemas perigosos e http", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "http://cdn.example.com/a.jpg",
      "//cdn.example.com/a.jpg",
      "/loja/a.jpg",
      "ftp://x/a.jpg",
    ]) {
      expect(safeProductImageUrl(bad), bad).toBeNull();
    }
  });

  it("recusa credenciais, caracteres que quebram o atributo e tamanho exagerado", () => {
    expect(safeProductImageUrl("https://user:pass@cdn.example.com/a.jpg")).toBeNull();
    expect(safeProductImageUrl('https://cdn.example.com/a.jpg" onerror="x')).toBeNull();
    expect(safeProductImageUrl("https://cdn.example.com/<a>.jpg")).toBeNull();
    expect(safeProductImageUrl("https://cdn.example.com/" + "a".repeat(1100))).toBeNull();
  });

  it("entrada que não é texto ou vazia → null", () => {
    expect(safeProductImageUrl(null)).toBeNull();
    expect(safeProductImageUrl(123)).toBeNull();
    expect(safeProductImageUrl("   ")).toBeNull();
  });
});
