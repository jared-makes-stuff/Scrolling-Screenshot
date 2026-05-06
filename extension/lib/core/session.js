
import { computeSourceRect } from './image-ops.js';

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
        const rects = this.session.slices.map((slice) => computeSourceRect(slice.meta));
        const baseWidth = rects[0]?.sw || 0;
        const baseHeight = rects.reduce((sum, rect) => sum + rect.sh, 0);
        return {
            sliceCount: this.session.slices.length,
            mode: this.session.mode,
            baseWidth,
            baseHeight,
            dpr: rects[0]?.dpr || 1
        };
    }
}
