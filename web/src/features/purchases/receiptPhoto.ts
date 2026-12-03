import { MAX_RECEIPT_PHOTO_LENGTH } from '@shared/lib/purchases';

const COMPRESSION_PASSES = [
  { maxDim: 1280, quality: 0.75 },
  { maxDim: 1024, quality: 0.65 },
  { maxDim: 800, quality: 0.55 },
] as const;

export async function prepareReceiptPhoto(file: File): Promise<string> {
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Elegí una imagen válida (JPG, PNG o WebP).');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('La imagen debe pesar menos de 15 MB.');
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('No se pudo leer la imagen del comprobante.'));
      img.src = url;
    });

    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 80_000_000) {
      throw new Error('La imagen tiene dimensiones demasiado grandes. Elegí una foto más pequeña.');
    }

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('No se pudo procesar la foto del ticket.');
    }

    for (const pass of COMPRESSION_PASSES) {
      const scale = Math.min(1, pass.maxDim / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', pass.quality);
      if (/^data:image\/jpeg;base64,\/9j\//.test(dataUrl) && dataUrl.length <= MAX_RECEIPT_PHOTO_LENGTH) {
        return dataUrl;
      }
    }

    throw new Error('La foto del ticket es demasiado grande incluso comprimida. Probá con otra imagen.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
