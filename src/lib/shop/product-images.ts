/**
 * Imagens do produto na LISTAGEM (vitrine da loja e lista do painel). Puro: sem banco.
 *
 * A imagem principal do produto é a capa: vem sempre primeiro. Depois entram as outras
 * imagens (galeria do produto e, por compatibilidade, as de cor das variações), sem repetir URL.
 */
export function productListImages(
  imageUrl: string | null | undefined,
  others: readonly (string | null | undefined)[]
): string[] {
  const out: string[] = [];
  for (const url of [imageUrl, ...others]) {
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

/** Imagem de uma variante: a vinculada da galeria, senão a URL antiga da cor (legado). */
export function variantImageUrl(v: { imageUrl?: string | null; colorImageUrl?: string | null }): string | null {
  return v.imageUrl || v.colorImageUrl || null;
}
