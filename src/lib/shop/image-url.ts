/**
 * URL de imagem de produto aceita no painel (upload do projeto ou colada à mão).
 * Puro: serve ao servidor (validação ao gravar) e à tela.
 *
 * Só https absoluta, sem credenciais, sem espaços/aspas/sinais de HTML e com tamanho
 * limitado. Bloqueia `javascript:`, `data:`, `http:` e URLs que quebrariam o atributo `src`.
 * Devolve a URL como veio (sem normalizar), para casar com a mesma string já gravada.
 */
const MAX_CHARS = 1024;
const UNSAFE_CHARS_RE = /[\s"'<>\\`]/;

export function safeProductImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > MAX_CHARS || UNSAFE_CHARS_RE.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !url.hostname) return null;
  if (url.username || url.password) return null;
  return raw;
}

export const INVALID_IMAGE_URL_ERROR = "URL da imagem inválida. Use um endereço https.";
