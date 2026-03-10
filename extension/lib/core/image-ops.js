import { PT_PER_PX } from '../utils/common.js';

export const MAX_CANVAS_HEIGHT = 12000;
export const MAX_EXPORT_CANVAS_HEIGHT = 32767;

export async function dataUrlToBitmap(dataUrl) {
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    return createImageBitmap(blob);
}

export function cropBitmapToCanvas(bitmap, rect, padding) {
    const pad = Math.max(0, padding || 0);
    const sx = Math.max(0, rect.x + pad);
    const sy = Math.max(0, rect.y + pad);
    const sw = Math.max(1, Math.min(bitmap.width - sx, rect.width - pad * 2));
    const sh = Math.max(1, Math.min(bitmap.height - sy, rect.height - pad * 2));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas;
}

export function cropCanvasToRect(canvas, rect) {
    const x = Math.max(0, Math.min(canvas.width - 1, Math.round(rect.x)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.round(rect.y)));
    const width = Math.max(1, Math.min(canvas.width - x, Math.round(rect.width)));
    const height = Math.max(1, Math.min(canvas.height - y, Math.round(rect.height)));
    const output = document.createElement('canvas');
    output.width = width;
    output.height = height;
    const ctx = output.getContext('2d');
    ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height);
    return output;
}

export function renderRegionFromSlices(slices, rect) {
    if (!slices.length || !rect) {
        return null;
    }
    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const stitchedWidth = rects[0]?.sw || 0;
    const stitchedHeight = rects.reduce((sum, entry) => sum + entry.sh, 0);
    const region = clampRegionRect(rect, stitchedWidth, stitchedHeight);
    if (!region) {
        return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = region.width;
    canvas.height = region.height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    let offsetY = 0;
    for (let i = 0; i < slices.length; i += 1) {
        const slice = slices[i];
        const sourceRect = rects[i];
        const sliceTop = offsetY;
        const sliceBottom = offsetY + sourceRect.sh;
        const overlapTop = Math.max(sliceTop, region.y);
        const overlapBottom = Math.min(sliceBottom, region.y + region.height);
        if (overlapBottom > overlapTop) {
            const sourceY = sourceRect.sy + (overlapTop - sliceTop);
            const sourceX = sourceRect.sx + region.x;
            const sourceHeight = overlapBottom - overlapTop;
            const destY = overlapTop - region.y;
            ctx.drawImage(
                slice.bitmap,
                sourceX,
                sourceY,
                region.width,
                sourceHeight,
                0,
                destY,
                region.width,
                sourceHeight
            );
        }
        offsetY += sourceRect.sh;
    }

    return canvas;
}

export function clampRegionRect(rect, maxWidth, maxHeight) {
    if (!rect || maxWidth <= 0 || maxHeight <= 0) {
        return null;
    }
    const x = Math.max(0, Math.min(maxWidth - 1, Math.round(rect.x)));
    const y = Math.max(0, Math.min(maxHeight - 1, Math.round(rect.y)));
    const width = Math.max(1, Math.min(maxWidth - x, Math.round(rect.width)));
    const height = Math.max(1, Math.min(maxHeight - y, Math.round(rect.height)));
    return { x, y, width, height };
}

export function computeSourceRect(meta) {
    const dpr = meta.dpr || 1;
    const cropTopPx = Math.round((meta.cropTop || 0) * dpr);
    const cropBottomPx = Math.round((meta.cropBottom || 0) * dpr);
    const cropRectPx = {
        x: Math.round(meta.cropRect.x * dpr),
        y: Math.round(meta.cropRect.y * dpr),
        width: Math.round(meta.cropRect.width * dpr),
        height: Math.round(meta.cropRect.height * dpr)
    };

    const sx = cropRectPx.x;
    const sy = cropRectPx.y + cropTopPx;
    const sw = cropRectPx.width;
    const sh = Math.max(1, cropRectPx.height - cropTopPx - cropBottomPx);

    return { sx, sy, sw, sh, dpr };
}

export function createCanvasContext(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Image export exceeds the browser canvas limit. Use PDF or reduce capture size.');
    }
    return { canvas, ctx };
}

export function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => {
                if (!blob) {
                    reject(new Error('Unable to encode image.'));
                    return;
                }
                resolve(blob);
            },
            mime,
            quality
        );
    });
}

export function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Unable to read data.'));
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(blob);
    });
}

export function getSessionDpr() {
    return window.devicePixelRatio || 1;
}

export function renderRasterCanvas(slices, cropRect, annotations, drawAnnotationsFn) {
    if (!slices.length) {
        return null;
    }
    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const baseWidth = rects[0].sw;
    const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);
    const clip = clampCropRect(cropRect, baseWidth, baseHeight);
    if (!clip) {
        return null;
    }
    if (clip.width > MAX_EXPORT_CANVAS_HEIGHT || clip.height > MAX_EXPORT_CANVAS_HEIGHT) {
        throw new Error('Image export exceeds the browser canvas limit. Use PDF or reduce capture size.');
    }
    const { canvas, ctx } = createCanvasContext(clip.width, clip.height);
    ctx.imageSmoothingEnabled = false;

    let offsetY = 0;
    for (let i = 0; i < slices.length; i += 1) {
        const slice = slices[i];
        const rect = rects[i];
        const sliceTop = offsetY;
        const sliceBottom = offsetY + rect.sh;
        const overlapTop = Math.max(sliceTop, clip.y);
        const overlapBottom = Math.min(sliceBottom, clip.y + clip.height);
        if (overlapBottom > overlapTop) {
            const sourceY = rect.sy + (overlapTop - sliceTop);
            const sourceX = rect.sx + clip.x;
            const sourceHeight = overlapBottom - overlapTop;
            const destY = overlapTop - clip.y;
            ctx.drawImage(
                slice.bitmap,
                sourceX,
                sourceY,
                clip.width,
                sourceHeight,
                0,
                destY,
                clip.width,
                sourceHeight
            );
        }
        offsetY += rect.sh;
    }

    if (annotations && annotations.length && drawAnnotationsFn) {
        ctx.save();
        ctx.translate(-clip.x, -clip.y);
        drawAnnotationsFn(ctx, annotations);
        ctx.restore();
    }

    return canvas;
}

export function clampCropRect(rect, maxWidth, maxHeight) {
    if (!rect) {
        return {
            x: 0,
            y: 0,
            width: maxWidth,
            height: maxHeight
        };
    }
    const x = Math.max(0, Math.min(maxWidth - 1, Math.round(rect.x)));
    const y = Math.max(0, Math.min(maxHeight - 1, Math.round(rect.y)));
    const width = Math.max(1, Math.min(maxWidth - x, Math.round(rect.width)));
    const height = Math.max(1, Math.min(maxHeight - y, Math.round(rect.height)));
    return { x, y, width, height };
}

export function buildPreviewFromSlices(slices, mode) {
    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const baseWidth = rects[0].sw;
    const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);

    // Scale down if the image is too tall for canvas limits
    let scale = 1;
    if (baseHeight > MAX_CANVAS_HEIGHT) {
        scale = MAX_CANVAS_HEIGHT / baseHeight;
    }

    const previewWidth = Math.max(1, Math.round(baseWidth * scale));
    const previewHeight = Math.max(1, Math.round(baseHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = previewWidth;
    canvas.height = previewHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Failed to create canvas context for preview.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    let destY = 0;
    for (let i = 0; i < slices.length; i += 1) {
        const slice = slices[i];
        const rect = rects[i];
        const destHeight = Math.max(1, Math.round(rect.sh * scale));
        ctx.drawImage(
            slice.bitmap,
            rect.sx,
            rect.sy,
            rect.sw,
            rect.sh,
            0,
            destY,
            previewWidth,
            destHeight
        );
        destY += destHeight;
    }

    // Use JPEG for large images to reduce dataUrl size (faster transfer)
    const useJpeg = previewHeight > 4000 || slices.length > 50;
    const dataUrl = useJpeg
        ? canvas.toDataURL('image/jpeg', 0.85)
        : canvas.toDataURL('image/png');

    return {
        dataUrl,
        baseWidth,
        baseHeight,
        mode
    };
}

export function insetRect(rect, padding) {
    const pad = Math.max(0, Math.round(padding || 0));
    const width = Math.max(1, rect.width - pad * 2);
    const height = Math.max(1, rect.height - pad * 2);
    return {
        x: rect.x + pad,
        y: rect.y + pad,
        width,
        height
    };
}
