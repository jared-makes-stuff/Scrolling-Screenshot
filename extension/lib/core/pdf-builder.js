
import {
    MAX_CANVAS_HEIGHT,
    renderRasterCanvas,
    renderRegionFromSlices,
    createCanvasContext,
    canvasToBlob,
    cropBitmapToCanvas,
    cropCanvasToRect,
    clampCropRect,
    computeSourceRect,
    insetRect
} from './image-ops.js';
import { detectPages } from './page-detect.js';
import {
    PAGE_SIZES,
    MARGIN_PRESETS_PT,
    PT_PER_PX
} from '../utils/common.js';

const MAX_PDF_IMAGE_PX_HEIGHT = 2048;
const MAX_PDF_IMAGE_PX_WIDTH = 3000;
const MAX_PDF_IMAGE_PIXELS = 6000000;
const MAX_PDF_DIMENSION_PT = 14400;
const DEFAULT_FONT_FAMILY = '"Poppins", "Segoe UI", Tahoma, sans-serif';
const DEFAULT_ANNOTATION_COLOR = '#000000';

export async function buildPdf(slices, payload, sessionGlobal) {
    const settings = payload?.settings || {};
    const pdfOptions = settings.pdf || {};
    const layout = resolvePdfLayout(pdfOptions);
    const edits = payload?.edits || {};
    const annotations = normalizeAnnotations(edits.annotations);
    let cropRect = normalizeRect(edits.cropRect);
    if (!cropRect && sessionGlobal.cropRect && sessionGlobal.cropRect.rect) {
        cropRect = normalizeRect(sessionGlobal.cropRect.rect);
    }

    let result;
    if (layout === 'detected') {
        const docOptions = settings.document || {};
        const detResult = await detectPages(slices, {
            profile: docOptions.detectionProfile,
            dedupePages: docOptions.dedupePages,
            maxPages: docOptions.maxPages
        });

        const pages = await extractDocumentPages(slices, detResult.ordered, sessionGlobal.manualRect, docOptions, cropRect, annotations);
        if (pages.length === 0) {
            throw new Error('No pages detected. Try continuous or paged export.');
        }
        result = await buildPdfFromDetectedPages(pages, pdfOptions);
    } else {
        const normalizedPdfOptions = {
            ...pdfOptions,
            layout,
            paginate: layout === 'paged'
        };
        let chunks = null;
        if (layout === 'continuous') {
            chunks = buildRasterChunks(slices, cropRect, annotations);
            if (!chunks) {
                chunks = stitchSlicesByRegion(slices, cropRect, annotations);
            }
        } else {
            chunks = stitchSlices(slices, cropRect, annotations);
        }
        result = await buildPdfFromChunks(chunks, normalizedPdfOptions);
    }

    return result;
}

export async function buildExportBlob(slices, payload, sessionGlobal) {
    const settings = payload?.settings || {};
    const modeOverride = payload?.modeOverride || sessionGlobal.mode || 'full';
    const exportOptions = settings.export || {};
    const pdfOptions = settings.pdf || {};
    const edits = payload?.edits || {};
    const cropRect = normalizeRect(edits.cropRect);
    const annotations = normalizeAnnotations(edits.annotations);

    if ((exportOptions.format || 'pdf') === 'png') {
        enforceExportPixelLimit(slices, cropRect, settings.safety);
        const canvas = renderRasterCanvas(slices, cropRect, annotations, drawAnnotations);
        if (!canvas) {
            throw new Error('No captured content.');
        }
        const lossless = exportOptions.pngLossless !== false;
        const quality = clampValue(exportOptions.pngQuality ?? 0.92, 0.4, 1);
        const mime = lossless ? 'image/png' : 'image/jpeg';
        const blob = await canvasToBlob(canvas, mime, lossless ? 1 : quality);
        return { blob, mime };
    }

    const pdfResult = await buildPdf(slices, {
        settings: { pdf: pdfOptions, mode: modeOverride, document: settings.document },
        modeOverride,
        edits: { cropRect, annotations }
    }, sessionGlobal);

    if (!pdfResult || !pdfResult.buffer) {
        throw new Error('Failed to build PDF.');
    }
    const pdfBlob = new Blob([pdfResult.buffer], { type: 'application/pdf' });
    return { blob: pdfBlob, mime: 'application/pdf' };
}

function enforceExportPixelLimit(slices, cropRect, safetyOptions = {}) {
    const dimensions = getRasterExportDimensions(slices, cropRect);
    if (!dimensions) {
        return;
    }
    const maxPixels = safetyOptions.maxExportPixels || 120000000;
    const pixels = dimensions.width * dimensions.height;
    if (pixels > maxPixels) {
        throw new Error(
            `Export is too large (${Math.round(pixels / 1000000)} MP). Crop the capture or increase Max export pixels.`
        );
    }
}

function getRasterExportDimensions(slices, cropRect) {
    if (!slices.length) {
        return null;
    }
    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const baseWidth = rects[0].sw;
    const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);
    return clampCropRect(cropRect, baseWidth, baseHeight);
}

function resolvePdfLayout(pdfOptions) {
    const layout = pdfOptions?.layout;
    const paginate = pdfOptions?.paginate;
    if (layout && !(layout === 'paged' && paginate === false)) {
        return layout;
    }
    if (paginate === false) {
        return 'continuous';
    }
    return 'paged';
}

function normalizeRect(rect) {
    if (!rect) {
        return null;
    }
    return {
        x: Math.max(0, Math.round(rect.x)),
        y: Math.max(0, Math.round(rect.y)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height))
    };
}

function normalizeAnnotations(list) {
    if (!Array.isArray(list)) {
        return [];
    }
    const normalized = [];
    for (const item of list) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        if (item.type === 'path') {
            const points = Array.isArray(item.points)
                ? item.points
                    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
                    .map((point) => ({
                        x: Math.round(point.x),
                        y: Math.round(point.y)
                    }))
                : [];
            if (points.length < 2) {
                continue;
            }
            normalized.push({
                type: 'path',
                points,
                color: item.color || DEFAULT_ANNOTATION_COLOR,
                strokeWidth: clampValue(item.strokeWidth ?? 2, 0.5, 200)
            });
            continue;
        }
        if (
            item.type === 'rect' ||
            item.type === 'ellipse' ||
            item.type === 'triangle' ||
            item.type === 'arrow'
        ) {
            const fillColor = item.fillColor ? String(item.fillColor) : null;
            normalized.push({
                type: item.type,
                x: Math.round(item.x || 0),
                y: Math.round(item.y || 0),
                width: Math.max(1, Math.round(item.width || 1)),
                height: Math.max(1, Math.round(item.height || 1)),
                color: item.color || DEFAULT_ANNOTATION_COLOR,
                strokeWidth: clampValue(item.strokeWidth ?? 2, 0.5, 200),
                fillColor
            });
            continue;
        }
        if (item.type === 'text') {
            const boxWidth = Number(item.boxWidth);
            const boxHeight = Number(item.boxHeight);
            normalized.push({
                type: 'text',
                x: Math.round(item.x || 0),
                y: Math.round(item.y || 0),
                text: String(item.text || ''),
                color: item.color || DEFAULT_ANNOTATION_COLOR,
                fontSize: clampValue(item.fontSize ?? 16, 6, 200),
                fontFamily: item.fontFamily ? String(item.fontFamily) : DEFAULT_FONT_FAMILY,
                bold: Boolean(item.bold),
                italic: Boolean(item.italic),
                underline: Boolean(item.underline),
                baseline:
                    item.baseline === 'superscript' || item.baseline === 'subscript'
                        ? item.baseline
                        : 'normal',
                boxWidth: Number.isFinite(boxWidth) && boxWidth > 0 ? Math.round(boxWidth) : null,
                boxHeight: Number.isFinite(boxHeight) && boxHeight > 0 ? Math.round(boxHeight) : null
            });
        }
    }
    return normalized;
}

function clampValue(value, min, max) {
    if (!Number.isFinite(value)) {
        return min;
    }
    return Math.min(max, Math.max(min, value));
}

function drawAnnotations(ctx, annotations) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.textBaseline = 'top';
    for (const annotation of annotations) {
        if (annotation.type === 'path') {
            const points = annotation.points || [];
            if (points.length < 2) {
                continue;
            }
            ctx.strokeStyle = annotation.color;
            ctx.lineWidth = annotation.strokeWidth || 2;
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            for (let i = 1; i < points.length; i += 1) {
                ctx.lineTo(points[i].x, points[i].y);
            }
            ctx.stroke();
            continue;
        }
        if (
            annotation.type === 'rect' ||
            annotation.type === 'ellipse' ||
            annotation.type === 'triangle' ||
            annotation.type === 'arrow'
        ) {
            drawShapeAnnotation(ctx, annotation);
            continue;
        }
        if (annotation.type === 'text') {
            drawTextAnnotation(ctx, annotation);
        }
    }
}

function drawShapeAnnotation(ctx, annotation) {
    const x = annotation.x;
    const y = annotation.y;
    const width = annotation.width;
    const height = annotation.height;
    const strokeWidth = annotation.strokeWidth || 2;
    const fillColor = annotation.fillColor;

    ctx.save();
    ctx.strokeStyle = annotation.color || DEFAULT_ANNOTATION_COLOR;
    ctx.lineWidth = strokeWidth;
    if (fillColor) {
        ctx.fillStyle = fillColor;
    }

    if (annotation.type === 'rect') {
        if (fillColor) {
            ctx.fillRect(x, y, width, height);
        }
        ctx.strokeRect(x, y, width, height);
    } else if (annotation.type === 'ellipse') {
        ctx.beginPath();
        ctx.ellipse(
            x + width / 2,
            y + height / 2,
            Math.max(1, width / 2),
            Math.max(1, height / 2),
            0,
            0,
            Math.PI * 2
        );
        if (fillColor) {
            ctx.fill();
        }
        ctx.stroke();
    } else if (annotation.type === 'triangle') {
        ctx.beginPath();
        ctx.moveTo(x + width / 2, y);
        ctx.lineTo(x + width, y + height);
        ctx.lineTo(x, y + height);
        ctx.closePath();
        if (fillColor) {
            ctx.fill();
        }
        ctx.stroke();
    } else if (annotation.type === 'arrow') {
        const midY = y + height / 2;
        const headLength = Math.max(8, Math.min(width, height) * 0.45);
        const headWidth = Math.max(6, Math.min(width, height) * 0.35);
        const endX = x + width;
        const shaftEnd = Math.max(x, endX - headLength);

        ctx.beginPath();
        ctx.moveTo(x, midY);
        ctx.lineTo(shaftEnd, midY);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(endX, midY);
        ctx.lineTo(shaftEnd, midY - headWidth / 2);
        ctx.lineTo(shaftEnd, midY + headWidth / 2);
        ctx.closePath();
        if (fillColor) {
            ctx.fill();
        }
        ctx.stroke();
    }
    ctx.restore();
}

function drawTextAnnotation(ctx, annotation) {
    const layout = getTextLayout(annotation, ctx);
    const x = annotation.x;
    const startY = annotation.y + layout.style.offsetY;
    ctx.save();
    ctx.fillStyle = annotation.color;
    ctx.font = layout.style.font;
    layout.lines.forEach((line, index) => {
        const y = startY + index * layout.lineHeight;
        ctx.fillText(line, x, y);
        if (layout.style.underline && line) {
            const width = ctx.measureText(line).width;
            const underlineY = y + layout.style.fontSize + Math.max(1, layout.style.fontSize * 0.08);
            ctx.strokeStyle = annotation.color;
            ctx.lineWidth = Math.max(1, layout.style.fontSize * 0.06);
            ctx.beginPath();
            ctx.moveTo(x, underlineY);
            ctx.lineTo(x + width, underlineY);
            ctx.stroke();
        }
    });
    ctx.restore();
}

function getTextLayout(annotation, context) {
    const style = getTextStyle(annotation);
    context.save();
    context.font = style.font;
    const maxWidth = annotation.boxWidth ? Math.max(1, annotation.boxWidth) : 0;
    const lines = wrapTextLines(String(annotation.text || ''), context, maxWidth);
    const lineHeight = style.fontSize * 1.2;
    const measuredWidth = lines.reduce((max, line) => {
        return Math.max(max, context.measureText(line).width);
    }, 0);
    const width = maxWidth || Math.max(1, measuredWidth);
    let height = Math.max(lineHeight, lines.length * lineHeight);
    if (annotation.boxHeight) {
        height = Math.max(height, annotation.boxHeight);
    }
    context.restore();
    return {
        lines,
        lineHeight,
        width,
        height,
        style
    };
}

function getTextStyle(annotation) {
    const fontFamily = annotation.fontFamily || DEFAULT_FONT_FAMILY;
    const baseFontSize = annotation.fontSize || 16;
    const baseline = annotation.baseline || 'normal';
    const baselineScale = baseline === 'normal' ? 1 : 0.7;
    const fontSize = Math.max(1, baseFontSize * baselineScale);
    const offsetY =
        baseline === 'superscript'
            ? -baseFontSize * 0.35
            : baseline === 'subscript'
                ? baseFontSize * 0.2
                : 0;
    const fontWeight = annotation.bold ? 'bold ' : '200 ';
    const font = `${annotation.italic ? 'italic ' : ''}${fontWeight}${fontSize}px ${fontFamily}`;
    return {
        font,
        fontSize,
        offsetY,
        underline: Boolean(annotation.underline)
    };
}

function wrapTextLines(text, context, maxWidth) {
    const output = [];
    const paragraphs = String(text || '').split('\n');
    const useWrap = maxWidth > 0;
    for (const paragraph of paragraphs) {
        if (!useWrap) {
            output.push(paragraph);
            continue;
        }
        const words = paragraph.split(/\s+/).filter((word) => word.length);
        if (!words.length) {
            output.push('');
            continue;
        }
        let line = words[0];
        for (let i = 1; i < words.length; i += 1) {
            const word = words[i];
            const testLine = `${line} ${word}`;
            if (context.measureText(testLine).width <= maxWidth) {
                line = testLine;
                continue;
            }
            output.push(line);
            line = word;
            if (context.measureText(line).width > maxWidth) {
                let fragment = '';
                for (const char of line) {
                    const test = fragment + char;
                    if (context.measureText(test).width <= maxWidth || !fragment) {
                        fragment = test;
                    } else {
                        output.push(fragment);
                        fragment = char;
                    }
                }
                line = fragment;
            }
        }
        output.push(line);
    }
    if (!output.length) {
        output.push('');
    }
    return output;
}

export async function extractDocumentPages(slices, detectedPages, manualRect, docOptions, cropRect, annotations) {
    if (manualRect) {
        return extractPagesFromManualRect(slices, manualRect, docOptions, cropRect, annotations);
    }

    if (!detectedPages || !detectedPages.length) {
        return [];
    }

    const pages = [];
    const maxPages = docOptions.maxPages || 200;
    const dpr = slices[0]?.meta?.dpr || 1;
    const paddingInset = Math.max(0, docOptions.paddingInset || 0) * dpr;

    for (const entry of detectedPages) {
        if (pages.length >= maxPages) {
            break;
        }
        const paddedRect = insetRect(entry.globalRect, paddingInset);
        let canvas = renderRegionFromSlices(slices, paddedRect);
        if (!canvas) {
            continue;
        }
        applyAnnotationsToCanvas(canvas, annotations);
        if (cropRect) {
            canvas = cropCanvasToRect(canvas, cropRect);
        }
        pages.push({ canvas, dpr });
    }

    return pages;
}

function extractPagesFromManualRect(slices, manualRect, docOptions, cropRect, annotations) {
    const pages = [];
    const rect = manualRect?.rect;
    const dpr = manualRect?.dpr || 1;
    const maxPages = docOptions.maxPages || 200;
    if (!rect) {
        return pages;
    }

    let lastScroll = -Infinity;
    for (const slice of slices) {
        if (pages.length >= maxPages) {
            break;
        }
        const scrollY = slice.meta.scrollY || 0;
        if (Math.abs(scrollY - lastScroll) < rect.height * 0.6) {
            continue;
        }
        lastScroll = scrollY;
        const localRect = {
            x: Math.round(rect.x * dpr),
            y: Math.round(rect.y * dpr),
            width: Math.round(rect.width * dpr),
            height: Math.round(rect.height * dpr)
        };
        const padding = (docOptions.paddingInset || 0) * dpr;
        let canvas = cropBitmapToCanvas(slice.bitmap, localRect, padding);
        applyAnnotationsToCanvas(canvas, annotations);
        if (cropRect) {
            canvas = cropCanvasToRect(canvas, cropRect);
        }
        pages.push({ canvas, dpr });
    }
    return pages;
}

function applyAnnotationsToCanvas(canvas, annotations) {
    if (!annotations || !annotations.length) {
        return;
    }
    const ctx = canvas.getContext('2d');
    ctx.save();
    drawAnnotations(ctx, annotations);
    ctx.restore();
}

async function buildPdfFromDetectedPages(pages, pdfOptions) {
    if (!pages.length) {
        throw new Error('No pages detected.');
    }
    const { jsPDF } = window.jspdf;

    let doc = null;
    for (const page of pages) {
        const normalized = normalizePdfCanvas(page.canvas, page.dpr || 1);
        const widthPt = Math.max(1, (normalized.canvas.width / normalized.dpr) * PT_PER_PX);
        const heightPt = Math.max(1, (normalized.canvas.height / normalized.dpr) * PT_PER_PX);
        if (!doc) {
            doc = new jsPDF({
                unit: 'pt',
                format: [widthPt, heightPt],
                orientation: widthPt > heightPt ? 'landscape' : 'portrait'
            });
        } else {
            doc.addPage([widthPt, heightPt]);
        }
        addCanvasImage(doc, normalized.canvas, 0, 0, 1, normalized.dpr, pdfOptions);
    }

    if (!doc) throw new Error('No pages.');
    return {
        buffer: doc.output('arraybuffer'),
        metrics: pdfOptions.debug ? buildPdfMetrics(doc, 1, 'detected') : null
    };
}

function buildRasterChunks(slices, cropRect, annotations) {
    try {
        const canvas = renderRasterCanvas(slices, cropRect, annotations, drawAnnotations);
        if (!canvas) {
            return null;
        }
        return [{ canvas, dpr: slices[0]?.meta?.dpr || 1 }];
    } catch (error) {
        return null;
    }
}

function stitchSlices(slices, cropRect, annotations) {
    if (!slices.length) {
        return [];
    }

    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const baseWidth = rects[0].sw;
    const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);
    const clip = clampCropRect(cropRect, baseWidth, baseHeight);
    if (!clip) {
        return [];
    }
    const chunkCount = Math.ceil(clip.height / MAX_CANVAS_HEIGHT);
    const chunks = [];

    let remaining = clip.height;
    for (let i = 0; i < chunkCount; i += 1) {
        const height = Math.min(MAX_CANVAS_HEIGHT, remaining);
        remaining -= height;
        const canvas = document.createElement('canvas');
        canvas.width = clip.width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        chunks.push({ canvas, ctx, dpr: rects[0].dpr });
    }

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
            drawToChunks(chunks, slice.bitmap, sourceX, sourceY, clip.width, sourceHeight, destY);
        }
        offsetY += rect.sh;
    }

    if (annotations && annotations.length) {
        chunks.forEach((chunk, index) => {
            const offsetX = clip.x;
            const offsetY = clip.y + index * MAX_CANVAS_HEIGHT;
            chunk.ctx.save();
            chunk.ctx.translate(-offsetX, -offsetY);
            drawAnnotations(chunk.ctx, annotations);
            chunk.ctx.restore();
        });
    }

    return chunks.map((chunk) => ({ canvas: chunk.canvas, dpr: chunk.dpr }));
}

function stitchSlicesByRegion(slices, cropRect, annotations) {
    if (!slices.length) {
        return [];
    }
    const rects = slices.map((slice) => computeSourceRect(slice.meta));
    const baseWidth = rects[0].sw;
    const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);
    const clip = clampCropRect(cropRect, baseWidth, baseHeight);
    if (!clip) {
        return [];
    }
    const chunkCount = Math.ceil(clip.height / MAX_CANVAS_HEIGHT);
    const chunks = [];
    const dpr = rects[0].dpr || 1;

    for (let i = 0; i < chunkCount; i += 1) {
        const offsetY = i * MAX_CANVAS_HEIGHT;
        const height = Math.min(MAX_CANVAS_HEIGHT, clip.height - offsetY);
        const region = {
            x: clip.x,
            y: clip.y + offsetY,
            width: clip.width,
            height
        };
        let canvas = renderRegionFromSlices(slices, region);
        if (!canvas) {
            continue;
        }
        if (annotations && annotations.length) {
            const ctx = canvas.getContext('2d');
            ctx.save();
            ctx.translate(-region.x, -region.y);
            drawAnnotations(ctx, annotations);
            ctx.restore();
        }
        chunks.push({ canvas, dpr });
    }

    return chunks;
}

function drawToChunks(chunks, bitmap, sx, sy, sw, sh, destY) {
    let remaining = sh;
    let sourceY = sy;
    let targetY = destY;
    while (remaining > 0) {
        const chunkIndex = Math.floor(targetY / MAX_CANVAS_HEIGHT);
        const chunk = chunks[chunkIndex];
        if (!chunk) {
            break;
        }
        const chunkY = targetY - chunkIndex * MAX_CANVAS_HEIGHT;
        const space = chunk.canvas.height - chunkY;
        const drawHeight = Math.min(space, remaining);
        chunk.ctx.drawImage(bitmap, sx, sourceY, sw, drawHeight, 0, chunkY, sw, drawHeight);
        remaining -= drawHeight;
        sourceY += drawHeight;
        targetY += drawHeight;
    }
}

async function buildPdfFromChunks(chunks, pdfOptions) {
    if (!chunks.length) {
        throw new Error('No captured content.');
    }
    const layout = resolvePdfLayout(pdfOptions);
    const paginate = layout === 'paged';
    let doc = createPdfDoc(pdfOptions);
    const pageSize = doc.internal.pageSize;
    let pageWidth = pageSize.getWidth();
    const margin = paginate ? (MARGIN_PRESETS_PT[pdfOptions.margins] ?? 36) : 0;
    const maxWidthPt = getMaxChunkWidthPt(chunks);
    let scale;
    if (!paginate) {
        scale = pdfOptions.scaleMode === 'custom' ? pdfOptions.scale || 1 : 1;
    } else {
        const fitScale = (pageWidth - margin * 2) / maxWidthPt;
        scale = resolveScaleFromWidthPt(pdfOptions, maxWidthPt, pageWidth, margin);
        if (scale > fitScale) {
            scale = fitScale;
        }
    }

    if (!paginate) {
        let totalHeightPt = 0;
        for (const chunk of chunks) {
            totalHeightPt += getChunkHeightPt(chunk);
        }

        const maxContentHeightPt = Math.max(1, MAX_PDF_DIMENSION_PT - margin * 2);
        if (totalHeightPt > maxContentHeightPt) {
            scale = Math.min(scale, maxContentHeightPt / totalHeightPt);
        }

        let scaledHeightPt = totalHeightPt * scale;
        pageWidth = maxWidthPt * scale + margin * 2;
        let clampedPageWidth = Math.min(pageWidth, MAX_PDF_DIMENSION_PT);
        let clampedPageHeight = Math.min(Math.max(1, scaledHeightPt + margin * 2), MAX_PDF_DIMENSION_PT);

        if (clampedPageWidth < pageWidth) {
            const widthScale = (clampedPageWidth - margin * 2) / maxWidthPt;
            scale = Math.min(scale, widthScale);
            scaledHeightPt = totalHeightPt * scale;
            pageWidth = maxWidthPt * scale + margin * 2;
            clampedPageWidth = Math.min(pageWidth, MAX_PDF_DIMENSION_PT);
            clampedPageHeight = Math.min(Math.max(1, scaledHeightPt + margin * 2), MAX_PDF_DIMENSION_PT);
        }

        doc = createPdfDoc(pdfOptions, clampedPageHeight, clampedPageWidth, clampedPageWidth > clampedPageHeight ? 'landscape' : 'portrait');

        let cursorPt = 0;
        for (const chunk of chunks) {
            const chunkDpr = getChunkDpr(chunk);
            let remainingPx = chunk.canvas.height;
            let sourceY = 0;
            while (remainingPx > 0) {
                const drawHeightPx = Math.min(MAX_PDF_IMAGE_PX_HEIGHT, remainingPx);
                const sliceCanvas = document.createElement('canvas');
                sliceCanvas.width = chunk.canvas.width;
                sliceCanvas.height = drawHeightPx;
                const sliceCtx = sliceCanvas.getContext('2d');
                sliceCtx.drawImage(chunk.canvas, 0, sourceY, chunk.canvas.width, drawHeightPx, 0, 0, chunk.canvas.width, drawHeightPx);
                const normalized = normalizePdfCanvas(sliceCanvas, chunkDpr);
                addCanvasImage(doc, normalized.canvas, margin, margin + cursorPt, scale, normalized.dpr, pdfOptions);
                const drawnPt = (normalized.canvas.height / normalized.dpr) * PT_PER_PX * scale;
                cursorPt += drawnPt;
                sourceY += drawHeightPx;
                remainingPx -= drawHeightPx;
            }
        }
    } else {
        // Paged
        let firstPage = true;
        for (const chunk of chunks) {
            const chunkDpr = getChunkDpr(chunk);
            const pages = sliceCanvasForPages(chunk.canvas, chunkDpr, scale, pageWidth, pageSize.getHeight(), margin);
            for (const page of pages) {
                if (!firstPage) {
                    doc.addPage();
                }
                firstPage = false;
                const normalized = normalizePdfCanvas(page.canvas, page.dpr || 1);
                addCanvasImage(doc, normalized.canvas, margin, margin, scale, normalized.dpr, pdfOptions);
            }
        }
    }

    return {
        buffer: doc.output('arraybuffer'),
        metrics: pdfOptions.debug ? buildPdfMetrics(doc, scale, layout) : null
    };
}

function buildPdfMetrics(doc, scale, layout) {
    const pageCount = getPdfPageCount(doc);
    const pageSizes = [];
    for (let page = 1; page <= pageCount; page += 1) {
        if (typeof doc.setPage === 'function') {
            doc.setPage(page);
        }
        const size = doc.internal.pageSize;
        pageSizes.push({
            width: size.getWidth(),
            height: size.getHeight()
        });
    }
    return {
        pageCount,
        pageSizes,
        scale,
        layout
    };
}

function getPdfPageCount(doc) {
    if (typeof doc.getNumberOfPages === 'function') {
        return doc.getNumberOfPages();
    }
    if (typeof doc.internal?.getNumberOfPages === 'function') {
        return doc.internal.getNumberOfPages();
    }
    return Math.max(1, (doc.internal?.pages?.length || 2) - 1);
}

function createPdfDoc(pdfOptions, customHeight, customWidth, orientationOverride) {
    const { jsPDF } = window.jspdf;
    const format = PAGE_SIZES[pdfOptions.pageSize] || 'a4';
    const orientation = orientationOverride || pdfOptions.orientation || 'portrait';
    if (customHeight || customWidth) {
        const temp = new jsPDF({ unit: 'pt', format, orientation });
        const width = customWidth || temp.internal.pageSize.getWidth();
        const height = customHeight || temp.internal.pageSize.getHeight();
        return new jsPDF({ unit: 'pt', format: [width, height], orientation });
    }
    return new jsPDF({ unit: 'pt', format, orientation });
}

function getMaxChunkWidthPt(chunks) {
    let max = 0;
    for (const chunk of chunks) {
        max = Math.max(max, getChunkWidthPt(chunk));
    }
    return max || 1;
}

function getChunkWidthPt(chunk) {
    return (chunk.canvas.width / getChunkDpr(chunk)) * PT_PER_PX;
}

function getChunkHeightPt(chunk) {
    return (chunk.canvas.height / getChunkDpr(chunk)) * PT_PER_PX;
}

function getChunkDpr(chunk) {
    return chunk?.dpr || 1;
}

function resolveScaleFromWidthPt(pdfOptions, widthPt, pageWidth, margin) {
    const available = pageWidth - margin * 2;
    if (pdfOptions.scaleMode === '100') {
        return 1;
    }
    if (pdfOptions.scaleMode === 'custom') {
        return pdfOptions.scale || 1;
    }
    return available / widthPt;
}

function normalizePdfCanvas(canvas, dpr) {
    const pixels = canvas.width * canvas.height;
    if (canvas.width <= MAX_PDF_IMAGE_PX_WIDTH && pixels <= MAX_PDF_IMAGE_PIXELS) {
        return { canvas, dpr };
    }
    const scale = Math.min(
        1,
        MAX_PDF_IMAGE_PX_WIDTH / canvas.width,
        Math.sqrt(MAX_PDF_IMAGE_PIXELS / pixels)
    );
    const targetWidth = Math.max(1, Math.floor(canvas.width * scale));
    const targetHeight = Math.max(1, Math.floor(canvas.height * scale));
    const { canvas: resized, ctx } = createCanvasContext(targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, targetWidth, targetHeight);
    const adjustedDpr = dpr * (targetWidth / canvas.width);
    return { canvas: resized, dpr: adjustedDpr };
}

function addCanvasImage(doc, canvas, x, y, scale, dpr, pdfOptions) {
    const useLossless = Boolean(pdfOptions?.lossless);
    const mime = useLossless ? 'image/png' : 'image/jpeg';
    const format = useLossless ? 'PNG' : 'JPEG';
    const quality = useLossless ? 1 : 0.92;
    const dataUrl = canvas.toDataURL(mime, quality);
    const widthPt = (canvas.width / dpr) * PT_PER_PX * scale;
    const heightPt = (canvas.height / dpr) * PT_PER_PX * scale;
    doc.addImage(dataUrl, format, x, y, widthPt, heightPt);
}

function sliceCanvasForPages(canvas, dpr, scale, pageWidth, pageHeight, margin) {
    const availableHeightPt = pageHeight - margin * 2;
    const sliceHeightPx = Math.max(
        1,
        Math.floor((availableHeightPt / scale / PT_PER_PX) * dpr)
    );
    const pages = [];
    let offsetY = 0;
    while (offsetY < canvas.height) {
        const height = Math.min(sliceHeightPx, canvas.height - offsetY);
        const sliceCanvas = document.createElement('canvas');
        sliceCanvas.width = canvas.width;
        sliceCanvas.height = height;
        const ctx = sliceCanvas.getContext('2d');
        ctx.drawImage(canvas, 0, offsetY, canvas.width, height, 0, 0, canvas.width, height);
        pages.push({ canvas: sliceCanvas, dpr });
        offsetY += height;
    }
    return pages;
}
