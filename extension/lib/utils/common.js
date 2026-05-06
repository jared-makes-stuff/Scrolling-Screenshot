
export const DEFAULT_SETTINGS = {
    defaultsVersion: 6,
    mode: 'full',
    pdf: {
        pageSize: 'A4',
        orientation: 'portrait',
        margins: 'normal',
        scaleMode: 'fit',
        scale: 1,
        layout: 'paged',
        paginate: true,
        includeBackground: true,
        lossless: true
    },
    capture: {
        disableAnimations: true,
        hideSticky: false,
        redactSensitive: false,
        redactSelectors: '',
        overlap: 80,
        waitPreset: 'normal'
    },
    editor: {
        previewScale: 1
    },
    scrollBox: {
        selectionMode: 'auto',
        lockWindowScroll: true,
        waitPreset: 'normal'
    },
    document: {
        detectionProfile: 'default',
        paddingInset: 8,
        dedupePages: true,
        maxPages: 200,
        fallback: 'continuous',
        waitPreset: 'normal'
    },
    safety: {
        maxSlices: 400,
        maxHeight: 300000,
        maxExportPixels: 120000000
    },
    export: {
        format: 'pdf',
        pngLossless: true,
        pngQuality: 0.92
    },
    filename: {
        pattern: '{title}-{date}'
    }
};

export const WAIT_PRESETS = {
    fast: 50,
    normal: 150,
    slow: 300
};

const ALLOWED = {
    mode: ['full', 'box', 'fullText'],
    pageSize: ['A3', 'A4', 'A5', 'Legal', 'Letter', 'Tabloid', 'Ledger'],
    orientation: ['portrait', 'landscape'],
    margins: ['none', 'small', 'normal'],
    scaleMode: ['fit', '100', 'custom'],
    pdfLayout: ['paged', 'continuous', 'detected'],
    waitPreset: Object.keys(WAIT_PRESETS),
    selectionMode: ['auto', 'rect', 'element'],
    detectionProfile: ['default', 'dark', 'borderless'],
    documentFallback: ['continuous', 'paged'],
    exportFormat: ['pdf', 'png']
};

export const PAGE_SIZES = {
    A3: 'a3',
    A4: 'a4',
    A5: 'a5',
    Legal: 'legal',
    Letter: 'letter',
    Tabloid: 'tabloid',
    Ledger: 'ledger'
};

export const MARGIN_PRESETS_PT = {
    none: 0,
    small: 18,
    normal: 36
};

export const PT_PER_PX = 72 / 96;
const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function mergeSettings(overrides) {
    const merged = deepClone(DEFAULT_SETTINGS);
    if (!overrides) {
        return normalizeSettings(merged);
    }
    return normalizeSettings(deepMerge(merged, overrides));
}

export function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

export function deepMerge(target, source) {
    if (!source || typeof source !== 'object') {
        return target;
    }
    Object.keys(source).forEach((key) => {
        if (UNSAFE_MERGE_KEYS.has(key)) {
            return;
        }
        const value = source[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
                target[key] = {};
            }
            deepMerge(target[key], value);
        } else {
            target[key] = value;
        }
    });
    return target;
}

export function formatDateStamp(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

export function sanitizeFilename(value) {
    if (!value) {
        return 'capture';
    }
    const sanitized = value
        .replace(/[<>:"/\\|?*]+/g, '')
        .replace(/[\u0000-\u001f\u007f]+/g, '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 180);
    return sanitized || 'capture';
}

export function normalizeSettings(settings) {
    const source = settings && typeof settings === 'object' ? settings : {};
    const pdf = source.pdf || {};
    const capture = source.capture || {};
    const editor = source.editor || {};
    const scrollBox = source.scrollBox || {};
    const documentOptions = source.document || {};
    const safety = source.safety || {};
    const exportOptions = source.export || {};
    const filename = source.filename || {};
    const rawLayout = oneOf(pdf.layout, ALLOWED.pdfLayout, DEFAULT_SETTINGS.pdf.layout);
    const layout = rawLayout === 'paged' && pdf.paginate === false ? 'continuous' : rawLayout;

    return {
        defaultsVersion: DEFAULT_SETTINGS.defaultsVersion,
        mode: oneOf(source.mode, ALLOWED.mode, DEFAULT_SETTINGS.mode),
        pdf: {
            pageSize: oneOf(pdf.pageSize, ALLOWED.pageSize, DEFAULT_SETTINGS.pdf.pageSize),
            orientation: oneOf(pdf.orientation, ALLOWED.orientation, DEFAULT_SETTINGS.pdf.orientation),
            margins: oneOf(pdf.margins, ALLOWED.margins, DEFAULT_SETTINGS.pdf.margins),
            scaleMode: oneOf(pdf.scaleMode, ALLOWED.scaleMode, DEFAULT_SETTINGS.pdf.scaleMode),
            scale: clampNumber(pdf.scale, 0.1, 3, DEFAULT_SETTINGS.pdf.scale),
            layout,
            paginate: layout === 'paged',
            includeBackground: toBoolean(pdf.includeBackground, DEFAULT_SETTINGS.pdf.includeBackground),
            lossless: toBoolean(pdf.lossless, DEFAULT_SETTINGS.pdf.lossless)
        },
        capture: {
            disableAnimations: toBoolean(capture.disableAnimations, DEFAULT_SETTINGS.capture.disableAnimations),
            hideSticky: toBoolean(capture.hideSticky, DEFAULT_SETTINGS.capture.hideSticky),
            redactSensitive: toBoolean(capture.redactSensitive, DEFAULT_SETTINGS.capture.redactSensitive),
            redactSelectors: normalizeString(capture.redactSelectors, DEFAULT_SETTINGS.capture.redactSelectors, 500),
            overlap: clampNumber(capture.overlap, 20, 200, DEFAULT_SETTINGS.capture.overlap),
            waitPreset: oneOf(capture.waitPreset, ALLOWED.waitPreset, DEFAULT_SETTINGS.capture.waitPreset)
        },
        editor: {
            previewScale: clampNumber(editor.previewScale, 0.25, 1, DEFAULT_SETTINGS.editor.previewScale)
        },
        scrollBox: {
            selectionMode: oneOf(scrollBox.selectionMode, ALLOWED.selectionMode, DEFAULT_SETTINGS.scrollBox.selectionMode),
            lockWindowScroll: toBoolean(scrollBox.lockWindowScroll, DEFAULT_SETTINGS.scrollBox.lockWindowScroll),
            waitPreset: oneOf(scrollBox.waitPreset, ALLOWED.waitPreset, DEFAULT_SETTINGS.scrollBox.waitPreset)
        },
        document: {
            detectionProfile: oneOf(
                documentOptions.detectionProfile,
                ALLOWED.detectionProfile,
                DEFAULT_SETTINGS.document.detectionProfile
            ),
            paddingInset: clampNumber(documentOptions.paddingInset, 0, 24, DEFAULT_SETTINGS.document.paddingInset),
            dedupePages: toBoolean(documentOptions.dedupePages, DEFAULT_SETTINGS.document.dedupePages),
            maxPages: clampNumber(documentOptions.maxPages, 1, 500, DEFAULT_SETTINGS.document.maxPages),
            fallback: oneOf(documentOptions.fallback, ALLOWED.documentFallback, DEFAULT_SETTINGS.document.fallback),
            waitPreset: oneOf(documentOptions.waitPreset, ALLOWED.waitPreset, DEFAULT_SETTINGS.document.waitPreset)
        },
        safety: {
            maxSlices: clampNumber(safety.maxSlices, 1, 1000, DEFAULT_SETTINGS.safety.maxSlices),
            maxHeight: clampNumber(safety.maxHeight, 1000, 500000, DEFAULT_SETTINGS.safety.maxHeight),
            maxExportPixels: clampNumber(
                safety.maxExportPixels,
                1000000,
                500000000,
                DEFAULT_SETTINGS.safety.maxExportPixels
            )
        },
        export: {
            format: oneOf(exportOptions.format, ALLOWED.exportFormat, DEFAULT_SETTINGS.export.format),
            pngLossless: toBoolean(exportOptions.pngLossless, DEFAULT_SETTINGS.export.pngLossless),
            pngQuality: clampNumber(exportOptions.pngQuality, 0.4, 1, DEFAULT_SETTINGS.export.pngQuality)
        },
        filename: {
            pattern: normalizeString(filename.pattern, DEFAULT_SETTINGS.filename.pattern, 180)
        }
    };
}

function oneOf(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
}

function toBoolean(value, fallback) {
    if (typeof value === 'boolean') {
        return value;
    }
    return fallback;
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, number));
}

function normalizeString(value, fallback, maxLength) {
    if (typeof value !== 'string') {
        return fallback;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return fallback;
    }
    return trimmed.slice(0, maxLength);
}

export function buildFilename(pattern, context) {
    const safePattern = pattern || '{title}-{date}';
    const raw = safePattern
        .replace('{title}', context.title || 'capture')
        .replace('{date}', context.date || formatDateStamp(new Date()));
    return sanitizeFilename(raw);
}
