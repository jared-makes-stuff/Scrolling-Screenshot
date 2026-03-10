
/**
 * Manages the capture session state.
 */
export class SessionManager {
    constructor() {
        this.reset();
    }

    reset(mode = null) {
        if (this.session && this.session.slices) {
            for (const slice of this.session.slices) {
                if (slice.bitmap && slice.bitmap.close) {
                    slice.bitmap.close();
                }
            }
        }
        this.session = {
            mode: mode,
            slices: [],
            detectedCandidates: [],
            detectedPages: [],
            manualRect: null,
            cropRect: null
        };
    }

    get mode() {
        return this.session.mode;
    }

    get slices() {
        return this.session.slices;
    }

    get detectedPages() {
        return this.session.detectedPages;
    }

    get manualRect() {
        return this.session.manualRect;
    }

    get cropRect() {
        return this.session.cropRect;
    }

    set manualRect(value) {
        this.session.manualRect = value;
    }

    set cropRect(value) {
        this.session.cropRect = value;
    }

    set detectedCandidates(value) {
        this.session.detectedCandidates = value;
    }

    set detectedPages(value) {
        this.session.detectedPages = value;
    }

    addSlice(slice) {
        this.session.slices.push(slice);
    }

    getMetrics() {
        if (!this.session.slices.length) {
            return { sliceCount: 0 };
        }
        // We assume getSessionDpr() or similar logic will be used by consumers
        // but for basic metrics we can compute here if we import helpers,
        // or just return raw data.
        // For simplicity, let's replicate logic or move computeSourceRect to helpers.
        // Let's assume consumer handles complex measurement or we move this logic.
        // Ideally this class is simple state holder.
        return {
            sliceCount: this.session.slices.length
        };
    }
}
