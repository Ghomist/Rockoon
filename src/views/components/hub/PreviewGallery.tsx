import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/i18n";
import { hubImageUrl } from "@/services/hubApi";
import { cn } from "@/lib/utils";
import { HubCover } from "./shared";

/** 详情页的预览图：大图 + 缩略图条，点大图看原图（左右键切换） */
export default function PreviewGallery({
  images,
  category
}: {
  images: string[];
  category: string;
}) {
  const t = useT();
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const count = images.length;

  useEffect(() => {
    if (!open || count < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") setIndex(i => (i + count - 1) % count);
      if (e.key === "ArrowRight") setIndex(i => (i + 1) % count);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, count]);

  if (count === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-label={t("hub.viewImage")}
        className="cursor-zoom-in overflow-hidden rounded-lg border"
        onClick={() => setOpen(true)}
      >
        <HubCover
          path={images[index]}
          category={category}
          width={1280}
          className="aspect-video w-full"
        />
      </button>
      {count > 1 && (
        <div className="flex gap-2 overflow-x-auto p-0.5 [scrollbar-width:thin]">
          {images.map((path, i) => (
            <button
              key={path}
              type="button"
              aria-label={`${i + 1} / ${count}`}
              aria-current={i === index}
              className={cn(
                "shrink-0 cursor-pointer overflow-hidden rounded-md ring-primary transition",
                i === index ? "ring-2" : "opacity-70 hover:opacity-100"
              )}
              onClick={() => setIndex(i)}
            >
              <HubCover
                path={path}
                category={category}
                width={400}
                className="h-12 w-20"
              />
            </button>
          ))}
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="flex h-[88vh] max-w-[92vw] items-center justify-center p-3 sm:max-w-[92vw]"
        >
          <DialogTitle className="sr-only">{t("hub.viewImage")}</DialogTitle>
          <img
            src={hubImageUrl(images[index])}
            alt=""
            className="max-h-full max-w-full object-contain"
          />
          {count > 1 && (
            <>
              <Button
                variant="secondary"
                size="icon"
                aria-label={t("hub.prevImage")}
                className="absolute left-4"
                onClick={() => setIndex(i => (i + count - 1) % count)}
              >
                <ChevronLeft />
              </Button>
              <Button
                variant="secondary"
                size="icon"
                aria-label={t("hub.nextImage")}
                className="absolute right-4"
                onClick={() => setIndex(i => (i + 1) % count)}
              >
                <ChevronRight />
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
