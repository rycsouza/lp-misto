"use client";

import { useState, useRef, type ChangeEvent } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Star, Trash2, Upload, Loader2 } from "lucide-react";
import {
  addProductImages,
  moveProductImage,
  removeProductImage,
  setProductPrincipalImage,
} from "@/app/actions/admin-shop";
import { getImageDimensions } from "./ImageUpload";

interface GalleryImage {
  id: string;
  url: string;
}

interface Props {
  productId: string;
  images: GalleryImage[];
  principalUrl: string | null;
  /** Para mostrar quantas variantes usam cada imagem. */
  variants: { imageId: string | null }[];
}

const MAX_FILES_PER_UPLOAD = 10;

/**
 * Galeria única do produto: todas as imagens são do produto. Uma é a principal (capa da loja,
 * carrinho e pedidos); as variantes apontam para uma delas no seletor da tabela de variantes.
 */
export function ProductGallery({ productId, images, principalUrl, variants }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasteUrl, setPasteUrl] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const linkedCount = (imageId: string) => variants.filter((v) => v.imageId === imageId).length;

  async function run(fn: () => Promise<{ success: boolean; error?: string }>) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (!r.success) setError(r.error ?? "Não foi possível concluir.");
      else router.refresh();
      return r.success;
    } catch {
      setError("Falha na conexão.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []).slice(0, MAX_FILES_PER_UPLOAD);
    if (fileRef.current) fileRef.current.value = "";
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    const urls: string[] = [];
    const problems: string[] = [];
    for (const file of files) {
      try {
        const { width, height } = await getImageDimensions(file);
        if (Math.abs(width / height - 1) > 0.05) {
          problems.push(`${file.name}: precisa ser quadrada (é ${width}×${height}px)`);
          continue;
        }
        const fd = new FormData();
        fd.append("file", file);
        fd.append("folder", "misto/loja");
        const res = await fetch("/api/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok || typeof data.url !== "string") problems.push(`${file.name}: ${data.error ?? "erro no envio"}`);
        else urls.push(data.url);
      } catch {
        problems.push(`${file.name}: não foi possível ler a imagem`);
      }
    }
    setBusy(false);
    if (urls.length > 0) await run(() => addProductImages(productId, urls));
    if (problems.length > 0) setError(problems.join(" · "));
  }

  async function handlePaste() {
    const url = pasteUrl.trim();
    if (!url) return;
    if (await run(() => addProductImages(productId, [url]))) setPasteUrl("");
  }

  async function handleDelete(img: GalleryImage) {
    const linked = linkedCount(img.id);
    const parts = ["Excluir esta imagem do produto?"];
    if (linked > 0) parts.push(`${linked} variante(s) vinculada(s) passam a usar a imagem principal.`);
    if (img.url === principalUrl) parts.push("Ela é a principal: a próxima imagem da galeria assume.");
    if (!window.confirm(parts.join("\n"))) return;
    await run(() => removeProductImage(img.id));
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground uppercase tracking-wider">Imagens do produto</h3>
        <p className="text-xs text-muted-foreground mt-1">
          Todas as imagens ficam aqui. A <strong>principal</strong> aparece na loja, no carrinho e nos pedidos. Para
          mostrar uma imagem específica numa variante, vincule na tabela de variantes abaixo.
        </p>
      </div>

      {images.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          {images.map((img, i) => {
            const isPrincipal = img.url === principalUrl;
            const linked = linkedCount(img.id);
            return (
              <div
                key={img.id}
                className={`flex flex-col rounded-lg border bg-card overflow-hidden ${
                  isPrincipal ? "border-primary ring-1 ring-primary/40" : "border-border"
                }`}
              >
                <div className="relative aspect-square bg-secondary/30">
                  <Image src={img.url} alt={`Imagem ${i + 1}`} fill className="object-contain p-1" unoptimized />
                  {isPrincipal && (
                    <span className="absolute top-1 left-1 inline-flex items-center gap-1 bg-primary text-primary-foreground text-[10px] font-semibold px-1.5 py-0.5 rounded">
                      <Star size={10} /> Principal
                    </span>
                  )}
                </div>
                <div className="p-2 flex flex-col gap-1.5">
                  <p className="text-[11px] text-muted-foreground">
                    {linked > 0 ? `${linked} variante${linked > 1 ? "s" : ""}` : "Sem variante"}
                  </p>
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        disabled={busy || i === 0}
                        onClick={() => run(() => moveProductImage(img.id, "left"))}
                        className="p-1 rounded border border-border hover:bg-secondary disabled:opacity-30"
                        aria-label="Mover para a esquerda"
                      >
                        <ChevronLeft size={12} />
                      </button>
                      <button
                        type="button"
                        disabled={busy || i === images.length - 1}
                        onClick={() => run(() => moveProductImage(img.id, "right"))}
                        className="p-1 rounded border border-border hover:bg-secondary disabled:opacity-30"
                        aria-label="Mover para a direita"
                      >
                        <ChevronRight size={12} />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDelete(img)}
                      className="p-1 rounded text-destructive hover:bg-destructive/10 disabled:opacity-30"
                      aria-label="Excluir imagem"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {!isPrincipal && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => setProductPrincipalImage(img.id))}
                      className="text-[11px] text-primary hover:underline text-left disabled:opacity-50"
                    >
                      Tornar principal
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Nenhuma imagem ainda. Envie a primeira: ela vira a principal.</p>
      )}

      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <label className="flex items-center gap-2 cursor-pointer w-fit">
          <span
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border text-sm transition-colors ${
              busy ? "bg-secondary/50 text-muted-foreground cursor-wait" : "bg-secondary text-foreground hover:bg-secondary/80"
            }`}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            {busy ? "Salvando..." : "Enviar imagens"}
          </span>
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" disabled={busy} onChange={handleFiles} />
        </label>
        <div className="flex gap-2 flex-1">
          <input
            type="text"
            value={pasteUrl}
            onChange={(e) => setPasteUrl(e.target.value)}
            placeholder="ou cole a URL de uma imagem (https)..."
            className="flex-1 bg-input border border-border rounded-md px-3 py-1.5 text-foreground text-xs outline-none focus:ring-2 focus:ring-ring"
          />
          <button
            type="button"
            disabled={busy || !pasteUrl.trim()}
            onClick={handlePaste}
            className="px-3 py-1.5 rounded-md border border-border text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
          >
            Adicionar
          </button>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Proporção obrigatória: <strong>1:1</strong> (ex.: 1000×1000 px). Até {MAX_FILES_PER_UPLOAD} imagens por envio.
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
