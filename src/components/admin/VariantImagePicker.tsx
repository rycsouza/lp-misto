"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ImageOff, Loader2 } from "lucide-react";
import { setVariantImage } from "@/app/actions/admin-shop";

interface Props {
  variantId: string;
  color: string | null;
  imageId: string | null;
  /** Imagem efetiva atual (galeria ou URL antiga). */
  imageUrl: string | null;
  images: { id: string; url: string }[];
}

/**
 * Vincula a variante a uma imagem da galeria do produto, ou desvincula (usa a principal).
 * Com cor, oferece aplicar a todas as variantes da mesma cor.
 */
export function VariantImagePicker({ variantId, color, imageId, imageUrl, images }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sameColor, setSameColor] = useState(!!color);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function choose(next: string | null) {
    setBusy(true);
    setError(null);
    try {
      const r = await setVariantImage(variantId, next, sameColor);
      if (!r.success) setError(r.error ?? "Não foi possível vincular.");
      else {
        setOpen(false);
        router.refresh();
      }
    } catch {
      setError("Falha na conexão.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="relative w-10 h-10 rounded-md overflow-hidden border border-border bg-secondary/30 hover:border-primary flex items-center justify-center"
        title={imageUrl ? (imageId ? "Imagem vinculada — trocar" : "Imagem antiga — vincular à galeria") : "Vincular imagem"}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {busy ? (
          <Loader2 size={14} className="animate-spin text-muted-foreground" />
        ) : imageUrl ? (
          <Image src={imageUrl} alt="" fill className="object-cover" unoptimized />
        ) : (
          <span className="text-[9px] leading-tight text-muted-foreground text-center px-0.5">sem imagem</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Imagem da variante"
          className="absolute z-30 mt-1 left-0 w-64 bg-card border border-border rounded-lg shadow-lg p-3 flex flex-col gap-2"
        >
          {images.length === 0 ? (
            <p className="text-xs text-muted-foreground">Envie imagens na galeria do produto, acima.</p>
          ) : (
            <div className="grid grid-cols-4 gap-1.5">
              {images.map((img, i) => (
                <button
                  key={img.id}
                  type="button"
                  disabled={busy}
                  onClick={() => choose(img.id)}
                  className={`relative aspect-square rounded overflow-hidden border-2 ${
                    img.id === imageId ? "border-primary" : "border-border hover:border-primary/60"
                  }`}
                  aria-label={`Usar a imagem ${i + 1}`}
                  aria-pressed={img.id === imageId}
                >
                  <Image src={img.url} alt="" fill className="object-cover" unoptimized />
                </button>
              ))}
            </div>
          )}

          {color && (
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={sameColor}
                onChange={(e) => setSameColor(e.target.checked)}
                className="w-3.5 h-3.5"
              />
              Aplicar a todas as variantes da cor {color}
            </label>
          )}

          {imageUrl && (
            <button
              type="button"
              disabled={busy}
              onClick={() => choose(null)}
              className="flex items-center gap-1.5 text-xs text-destructive hover:underline w-fit disabled:opacity-50"
            >
              <ImageOff size={12} /> Desvincular (usar a principal)
            </button>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}
