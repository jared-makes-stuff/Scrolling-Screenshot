
export const DEFAULT_SETTINGS = {
    defaultsVersion: 2,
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
        maxHeight: 300000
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

export function mergeSettings(overrides) {
    const merged = deepClone(DEFAULT_SETTINGS);
    if (!overrides) {
        return merged;
    }
    return deepMerge(merged, overrides);
}

export function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

export function deepMerge(target, source) {
    if (!source || typeof source !== 'object') {
        return target;
    }
    Object.keys(source).forEach((key) => {
        const value = source[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (!target[key]) {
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
    return value
        .replace(/[<>:"/\\|?*]+/g, '')
        .replace(/[\u0000-\u001f\u007f]+/g, '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 180);
}

export function buildFilename(pattern, context) {
    const safePattern = pattern || '{title}-{date}';
    const raw = safePattern
        .replace('{title}', context.title || 'capture')
        .replace('{date}', context.date || formatDateStamp(new Date()));
    return sanitizeFilename(raw);
}
