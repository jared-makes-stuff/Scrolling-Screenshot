
import { cropBitmapToCanvas, computeSourceRect, insetRect } from './image-ops.js';

export async function detectPages(slices, options) {
    const candidates = [];
    const maxPages = options?.maxPages || 200;

    for (let index = 0; index < slices.length; index += 1) {
        const slice = slices[index];
        const dpr = slice.meta.dpr || 1;
        const cropTopPx = Math.round((slice.meta.cropTop || 0) * dpr);
        const cropRect = slice.meta?.cropRect;
        let detectTarget = slice.bitmap;
        let offsetX = 0;
        let offsetY = 0;
        if (cropRect) {
            const rectPx = {
                x: Math.max(0, Math.round(cropRect.x * dpr)),
                y: Math.max(0, Math.round(cropRect.y * dpr)),
                width: Math.max(1, Math.round(cropRect.width * dpr)),
                height: Math.max(1, Math.round(cropRect.height * dpr))
            };
            const hasOffset = rectPx.x > 0 || rectPx.y > 0;
            const hasSize =
                rectPx.width < slice.bitmap.width || rectPx.height < slice.bitmap.height;
            if (hasOffset || hasSize) {
                detectTarget = cropBitmapToCanvas(slice.bitmap, rectPx, 0);
                offsetX = rectPx.x;
                offsetY = rectPx.y;
            }
        }
        const rects = detectPageRects(detectTarget, options?.profile || 'default');
        for (const rect of rects) {
            const localRect = {
                x: rect.x + offsetX,
                y: rect.y + offsetY,
                width: rect.width,
                height: rect.height
            };
            const globalRect = {
                x: rect.x,
                y: Math.max(
                    0,
                    rect.y + Math.round((slice.meta.scrollY || 0) * dpr) - cropTopPx
                ),
                width: rect.width,
                height: rect.height
            };
            candidates.push({
                sliceIndex: index,
                localRect,
                globalRect,
                score: rect.width * rect.height
            });
        }
    }

    const merged = options?.dedupePages ? mergePageCandidates(candidates) : candidates;
    const limited = merged.slice(0, maxPages);
    const ordered = limited.sort(
        (a, b) => a.globalRect.y - b.globalRect.y || a.globalRect.x - b.globalRect.x
    );

    return {
        ordered,
        candidates,
        pageCount: ordered.length,
        candidateCount: candidates.length
    };
}

function detectPageRects(bitmap, profile) {
    const sampleWidth = Math.min(320, bitmap.width);
    const scale = sampleWidth / bitmap.width;
    const sampleHeight = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = sampleWidth;
    canvas.height = sampleHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, sampleWidth, sampleHeight);
    const imageData = ctx.getImageData(0, 0, sampleWidth, sampleHeight);
    const lum = new Float32Array(sampleWidth * sampleHeight);

    for (let i = 0; i < lum.length; i += 1) {
        const idx = i * 4;
        const r = imageData.data[idx];
        const g = imageData.data[idx + 1];
        const b = imageData.data[idx + 2];
        lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    if (profile === 'borderless') {
        return detectBorderlessRects(lum, sampleWidth, sampleHeight, scale);
    }

    const centerLum = averageCenter(lum, sampleWidth, sampleHeight);
    const borderLum = averageBorder(lum, sampleWidth, sampleHeight, 0.12);
    const histogram = buildHistogram(lum);
    const lowQ = histogramQuantile(histogram, 0.12);
    const highQ = histogramQuantile(histogram, 0.88);
    let pageIsLight = profile !== 'dark';
    const delta = centerLum - borderLum;
    if (profile === 'dark') {
        pageIsLight = false;
    } else if (delta > 12) {
        pageIsLight = true;
    } else if (delta < -12) {
        pageIsLight = false;
    } else {
        pageIsLight = centerLum >= (lowQ + highQ) / 2;
    }

    const pageLum = pageIsLight ? highQ : lowQ;
    const threshold = clampValue((pageLum + borderLum) / 2, 20, 235);
    const isPage = (value) => (pageIsLight ? value >= threshold : value <= threshold);

    const rowScores = new Float32Array(sampleHeight);
    for (let y = 0; y < sampleHeight; y += 1) {
        let count = 0;
        const rowStart = y * sampleWidth;
        for (let x = 0; x < sampleWidth; x += 1) {
            if (isPage(lum[rowStart + x])) {
                count += 1;
            }
        }
        rowScores[y] = count / sampleWidth;
    }

    const smoothed = smoothScores(rowScores, 2);
    const minLength = Math.max(8, Math.round(sampleHeight * 0.06));

    const buildRects = (rowThreshold, gapTolerance) => {
        const segments = findSegments(smoothed, rowThreshold, minLength, gapTolerance);
        const rects = [];
        for (const seg of segments) {
            const columnScores = new Float32Array(sampleWidth);
            for (let x = 0; x < sampleWidth; x += 1) {
                let count = 0;
                for (let y = seg.start; y < seg.end; y += 1) {
                    if (isPage(lum[y * sampleWidth + x])) {
                        count += 1;
                    }
                }
                columnScores[x] = count / Math.max(1, seg.end - seg.start);
            }
            const columnThreshold = clampValue(arrayQuantile(columnScores, 0.8) * 0.75, 0.35, 0.9);
            let bounds = findColumnBounds(lum, sampleWidth, seg.start, seg.end, isPage, columnThreshold);
            if (bounds) {
                const widthRatio = (bounds.right - bounds.left) / sampleWidth;
                if (widthRatio < 0.55) {
                    const relaxedThreshold = clampValue(
                        arrayQuantile(columnScores, 0.55) * 0.6,
                        0.15,
                        0.7
                    );
                    const relaxedBounds = findColumnBounds(
                        lum,
                        sampleWidth,
                        seg.start,
                        seg.end,
                        isPage,
                        relaxedThreshold
                    );
                    if (relaxedBounds) {
                        const relaxedRatio = (relaxedBounds.right - relaxedBounds.left) / sampleWidth;
                        if (relaxedRatio > widthRatio) {
                            bounds = relaxedBounds;
                        }
                    }
                }
            }
            if (!bounds) {
                continue;
            }
            const pad = 2;
            const left = Math.max(0, bounds.left - pad);
            const right = Math.min(sampleWidth, bounds.right + pad);
            const top = Math.max(0, seg.start - pad);
            const bottom = Math.min(sampleHeight, seg.end + pad);
            const rect = {
                x: Math.round(left / scale),
                y: Math.round(top / scale),
                width: Math.round((right - left) / scale),
                height: Math.round((bottom - top) / scale)
            };
            if (rect.width > 50 && rect.height > 80) {
                rects.push(...splitSpreadIfNeeded(rect));
            }
        }
        return rects;
    };

    const rowThreshold = clampValue(arrayQuantile(smoothed, 0.75) * 0.7, 0.3, 0.9);
    let rects = buildRects(rowThreshold, 2);
    if (!rects.length) {
        return detectBorderlessRects(lum, sampleWidth, sampleHeight, scale);
    }

    const targetArea = bitmap.width * bitmap.height;
    const largestArea = rects.reduce((max, rect) => Math.max(max, rect.width * rect.height), 0);
    if (largestArea < targetArea * 0.35) {
        const relaxedThreshold = clampValue(arrayQuantile(smoothed, 0.6) * 0.6, 0.2, 0.85);
        const relaxedRects = buildRects(relaxedThreshold, 6);
        const relaxedLargest = relaxedRects.reduce(
            (max, rect) => Math.max(max, rect.width * rect.height),
            0
        );
        if (relaxedLargest > largestArea) {
            rects = relaxedRects;
        }
    }

    const updatedLargest = rects.reduce(
        (max, rect) => Math.max(max, rect.width * rect.height),
        0
    );
    if (updatedLargest < targetArea * 0.35) {
        const borderlessRects = detectBorderlessRects(lum, sampleWidth, sampleHeight, scale);
        const borderlessLargest = borderlessRects.reduce(
            (max, rect) => Math.max(max, rect.width * rect.height),
            0
        );
        if (borderlessLargest > updatedLargest) {
            rects = borderlessRects;
        }
    }

    return rects.length ? rects : detectBorderlessRects(lum, sampleWidth, sampleHeight, scale);
}

function mergePageCandidates(candidates) {
    if (!candidates.length) {
        return [];
    }
    const ordered = [...candidates].sort(
        (a, b) => a.globalRect.y - b.globalRect.y || a.globalRect.x - b.globalRect.x
    );
    const merged = [];

    for (const candidate of ordered) {
        let mergedInto = null;
        for (const page of merged) {
            const allowGap =
                candidate.sliceIndex !== undefined &&
                !(page.sliceIndices && page.sliceIndices.has(candidate.sliceIndex));
            if (shouldMergePageRects(page.globalRect, candidate.globalRect, allowGap)) {
                page.globalRect = unionRect(page.globalRect, candidate.globalRect);
                page.score = Math.max(page.score || 0, candidate.score || 0);
                if (candidate.sliceIndex !== undefined) {
                    page.sliceIndices = page.sliceIndices || new Set();
                    page.sliceIndices.add(candidate.sliceIndex);
                }
                mergedInto = page;
                break;
            }
        }
        if (!mergedInto) {
            merged.push({
                globalRect: { ...candidate.globalRect },
                score: candidate.score || 0,
                sliceIndices:
                    candidate.sliceIndex !== undefined ? new Set([candidate.sliceIndex]) : null
            });
        }
    }

    return merged;
}

function shouldMergePageRects(a, b, allowGap) {
    const overlapX = rectOverlapX(a, b);
    if (overlapX <= 0) {
        return false;
    }
    const overlapXRatio = overlapX / Math.min(a.width, b.width);
    if (overlapXRatio < 0.7) {
        return false;
    }
    const centerDiff = Math.abs(rectCenterX(a) - rectCenterX(b));
    const maxCenterDiff = Math.min(a.width, b.width) * 0.15;
    if (centerDiff > maxCenterDiff) {
        return false;
    }
    const overlapY = rectOverlapY(a, b);
    if (overlapY > 0) {
        return true;
    }
    if (!allowGap) {
        return false;
    }
    const gap = Math.max(a.y, b.y) - Math.min(a.y + a.height, b.y + b.height);
    const gapThreshold = Math.max(4, Math.round(Math.min(a.height, b.height) * 0.006));
    return gap >= 0 && gap <= gapThreshold;
}

function rectCenterX(rect) {
    return rect.x + rect.width / 2;
}

function rectOverlapX(a, b) {
    return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
}

function rectOverlapY(a, b) {
    return Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
}

function unionRect(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const right = Math.max(a.x + a.width, b.x + b.width);
    const bottom = Math.max(a.y + a.height, b.y + b.height);
    return {
        x,
        y,
        width: Math.max(1, right - x),
        height: Math.max(1, bottom - y)
    };
}

function detectBorderlessRects(lum, width, height, scale) {
    const edges = new Float32Array(width * height);
    for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
            const idx = y * width + x;
            const gx = lum[idx + 1] - lum[idx - 1];
            const gy = lum[idx + width] - lum[idx - width];
            edges[idx] = Math.sqrt(gx * gx + gy * gy);
        }
    }

    const threshold = 20;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const idx = y * width + x;
            if (edges[idx] > threshold) {
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
            }
        }
    }

    if (minX >= maxX || minY >= maxY) {
        return [];
    }

    const rect = {
        x: Math.round(minX / scale),
        y: Math.round(minY / scale),
        width: Math.round((maxX - minX) / scale),
        height: Math.round((maxY - minY) / scale)
    };
    return splitSpreadIfNeeded(rect);
}

function splitSpreadIfNeeded(rect) {
    if (rect.width > rect.height * 1.35) {
        const half = Math.floor(rect.width / 2);
        return [
            { x: rect.x, y: rect.y, width: half, height: rect.height },
            { x: rect.x + half, y: rect.y, width: rect.width - half, height: rect.height }
        ];
    }
    return [rect];
}

function averageCenter(lum, width, height) {
    const startX = Math.floor(width * 0.25);
    const endX = Math.floor(width * 0.75);
    const startY = Math.floor(height * 0.25);
    const endY = Math.floor(height * 0.75);
    let sum = 0;
    let count = 0;
    for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
            sum += lum[y * width + x];
            count += 1;
        }
    }
    return count ? sum / count : 128;
}

function averageBorder(lum, width, height, ratio) {
    const borderX = Math.max(1, Math.round(width * ratio));
    const borderY = Math.max(1, Math.round(height * ratio));
    let sum = 0;
    let count = 0;
    for (let y = 0; y < borderY; y += 1) {
        for (let x = 0; x < width; x += 1) {
            sum += lum[y * width + x];
            count += 1;
        }
    }
    for (let y = height - borderY; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            sum += lum[y * width + x];
            count += 1;
        }
    }
    for (let y = borderY; y < height - borderY; y += 1) {
        for (let x = 0; x < borderX; x += 1) {
            sum += lum[y * width + x];
            count += 1;
        }
        for (let x = width - borderX; x < width; x += 1) {
            sum += lum[y * width + x];
            count += 1;
        }
    }
    return count ? sum / count : 128;
}

function buildHistogram(lum) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < lum.length; i += 1) {
        const value = Math.max(0, Math.min(255, Math.round(lum[i])));
        hist[value] += 1;
    }
    return hist;
}

function histogramQuantile(hist, q) {
    let total = 0;
    for (let i = 0; i < hist.length; i += 1) {
        total += hist[i];
    }
    if (!total) {
        return 0;
    }
    const target = total * q;
    let running = 0;
    for (let i = 0; i < hist.length; i += 1) {
        running += hist[i];
        if (running >= target) {
            return i;
        }
    }
    return hist.length - 1;
}

function arrayQuantile(values, q) {
    const list = Array.from(values);
    if (!list.length) {
        return 0;
    }
    list.sort((a, b) => a - b);
    const index = Math.min(list.length - 1, Math.floor(list.length * q));
    return list[index];
}

function smoothScores(values, radius) {
    if (radius <= 0) {
        return values;
    }
    const output = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += 1) {
        let sum = 0;
        let count = 0;
        const start = Math.max(0, i - radius);
        const end = Math.min(values.length - 1, i + radius);
        for (let j = start; j <= end; j += 1) {
            sum += values[j];
            count += 1;
        }
        output[i] = count ? sum / count : values[i];
    }
    return output;
}

function findSegments(rowScores, threshold, minLength, gapTolerance = 0) {
    const segments = [];
    let start = null;
    let lastAbove = null;
    for (let y = 0; y < rowScores.length; y += 1) {
        if (rowScores[y] >= threshold) {
            if (start === null) {
                start = y;
            }
            lastAbove = y;
            continue;
        }
        if (start === null || lastAbove === null) {
            continue;
        }
        if (y - lastAbove <= gapTolerance) {
            continue;
        }
        const end = lastAbove + 1;
        if (end - start >= minLength) {
            segments.push({ start, end });
        }
        start = null;
        lastAbove = null;
    }
    if (start !== null && lastAbove !== null) {
        const end = lastAbove + 1;
        if (end - start >= minLength) {
            segments.push({ start, end });
        }
    }
    return segments;
}

function findColumnBounds(lum, width, startY, endY, isPage, threshold = 0.6) {
    const columnScores = new Float32Array(width);
    for (let x = 0; x < width; x += 1) {
        let count = 0;
        for (let y = startY; y < endY; y += 1) {
            if (isPage(lum[y * width + x])) {
                count += 1;
            }
        }
        columnScores[x] = count / (endY - startY);
    }
    let left = null;
    let right = null;
    for (let x = 0; x < width; x += 1) {
        if (columnScores[x] >= threshold) {
            if (left === null) {
                left = x;
            }
            right = x;
        }
    }
    if (left === null || right === null) {
        return null;
    }
    return { left, right: right + 1 };
}

function clampValue(value, min, max) {
    if (!Number.isFinite(value)) {
        return min;
    }
    return Math.min(max, Math.max(min, value));
}
