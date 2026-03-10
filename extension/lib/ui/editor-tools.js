const HANDLE_SIZE = 8;
const MIN_TEXT_BOX_WIDTH = 100;
const MIN_TEXT_BOX_HEIGHT = 20;

export class EditorToolLogic {
  constructor(getScaleFn) {
    this.getScale = getScaleFn || (() => 1);
  }

  get scale() {
    const scale = Number(this.getScale());
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  getCanvasPoint(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return null;
    }

    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;

    if (x < 0 || y < 0 || x > canvas.width || y > canvas.height) {
      return null;
    }

    return { x, y };
  }

  hitTestAnnotation(point, annotation) {
    const scale = this.scale;
    const px = point.x;
    const py = point.y;
    const padding = 6;
    const strokeThreshold = Math.max(((annotation.strokeWidth || 2) * scale) / 2, padding);

    if (annotation.type === 'path') {
      const points = annotation.points || [];
      if (!points.length) {
        return false;
      }

      let prevX = points[0].x * scale;
      let prevY = points[0].y * scale;
      if (points.length === 1) {
        return Math.hypot(px - prevX, py - prevY) <= strokeThreshold;
      }

      for (let i = 1; i < points.length; i += 1) {
        const nextX = points[i].x * scale;
        const nextY = points[i].y * scale;
        if (distanceToSegment(px, py, prevX, prevY, nextX, nextY) <= strokeThreshold) {
          return true;
        }
        prevX = nextX;
        prevY = nextY;
      }
      return false;
    }

    if (annotation.type === 'text') {
      const rect = getTextBounds(annotation, scale);
      return hitTestRect(px, py, rect, padding);
    }

    const rect = {
      x: annotation.x * scale,
      y: annotation.y * scale,
      width: annotation.width * scale,
      height: annotation.height * scale
    };

    if (annotation.type === 'rect' || annotation.type === 'arrow') {
      return hitTestRect(px, py, rect, padding);
    }
    if (annotation.type === 'ellipse') {
      return hitTestEllipse(px, py, rect);
    }
    if (annotation.type === 'triangle') {
      return hitTestTriangle(px, py, rect);
    }

    return false;
  }

  findAnnotationIndex(point, annotations) {
    for (let i = annotations.length - 1; i >= 0; i -= 1) {
      if (this.hitTestAnnotation(point, annotations[i])) {
        return i;
      }
    }
    return null;
  }

  getSelectionHandle(point, annotation) {
    const rect = this.getAnnotationRect(annotation);
    if (!rect) {
      return null;
    }

    const corners = [
      { id: 'nw', x: rect.x, y: rect.y },
      { id: 'ne', x: rect.x + rect.width, y: rect.y },
      { id: 'sw', x: rect.x, y: rect.y + rect.height },
      { id: 'se', x: rect.x + rect.width, y: rect.y + rect.height }
    ];

    return (
      corners.find(
        (corner) =>
          Math.abs(point.x - corner.x) <= HANDLE_SIZE &&
          Math.abs(point.y - corner.y) <= HANDLE_SIZE
      )?.id || null
    );
  }

  getAnnotationRect(annotation) {
    const scale = this.scale;
    if (annotation.type === 'path') {
      return getPathBounds(annotation, scale);
    }

    if (annotation.type === 'text') {
      return getTextBounds(annotation, scale);
    }

    return {
      x: annotation.x * scale,
      y: annotation.y * scale,
      width: annotation.width * scale,
      height: annotation.height * scale
    };
  }
}

function getPathBounds(annotation, scale) {
  if (!annotation.points || !annotation.points.length) {
    return null;
  }

  let minX = annotation.points[0].x;
  let maxX = minX;
  let minY = annotation.points[0].y;
  let maxY = minY;

  annotation.points.forEach((point) => {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  });

  const padding = Math.max(2, annotation.strokeWidth || 2) * scale;
  return {
    x: minX * scale - padding,
    y: minY * scale - padding,
    width: (maxX - minX) * scale + padding * 2,
    height: (maxY - minY) * scale + padding * 2
  };
}

function getTextBounds(annotation, scale) {
  const fontSize = Math.max(10, annotation.fontSize || 16);
  const lineCount = Math.max(1, String(annotation.text || '').split('\n').length);
  const fallbackWidth = estimateTextWidth(annotation.text || '', fontSize);
  const fallbackHeight = fontSize * 1.2 * lineCount;

  const baseWidth =
    Number.isFinite(annotation.boxWidth) && annotation.boxWidth > 0
      ? annotation.boxWidth
      : fallbackWidth;
  const baseHeight =
    Number.isFinite(annotation.boxHeight) && annotation.boxHeight > 0
      ? annotation.boxHeight
      : fallbackHeight;

  return {
    x: annotation.x * scale,
    y: annotation.y * scale,
    width: Math.max(MIN_TEXT_BOX_WIDTH, baseWidth) * scale,
    height: Math.max(MIN_TEXT_BOX_HEIGHT, baseHeight) * scale
  };
}

function estimateTextWidth(text, fontSize) {
  const lines = String(text || '').split('\n');
  const maxChars = lines.reduce((max, line) => Math.max(max, line.length), 0);
  return Math.max(MIN_TEXT_BOX_WIDTH, maxChars * fontSize * 0.62);
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  if (dx === 0 && dy === 0) {
    return Math.hypot(px - ax, py - ay);
  }

  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function hitTestRect(px, py, rect, padding) {
  return (
    px >= rect.x - padding &&
    px <= rect.x + rect.width + padding &&
    py >= rect.y - padding &&
    py <= rect.y + rect.height + padding
  );
}

function hitTestEllipse(px, py, rect) {
  const rx = rect.width / 2;
  const ry = rect.height / 2;
  if (rx <= 0 || ry <= 0) {
    return false;
  }

  const cx = rect.x + rx;
  const cy = rect.y + ry;
  return Math.pow((px - cx) / rx, 2) + Math.pow((py - cy) / ry, 2) <= 1;
}

function hitTestTriangle(px, py, rect) {
  const ax = rect.x + rect.width / 2;
  const ay = rect.y;
  const bx = rect.x + rect.width;
  const by = rect.y + rect.height;
  const cx = rect.x;
  const cy = rect.y + rect.height;

  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (denom === 0) {
    return false;
  }

  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && u + v <= 1;
}

export function rectFromPoints(start, end, maxX, maxY) {
  const x1 = Math.max(0, Math.min(start.x, end.x));
  const y1 = Math.max(0, Math.min(start.y, end.y));
  const x2 = Math.min(maxX, Math.max(start.x, end.x));
  const y2 = Math.min(maxY, Math.max(start.y, end.y));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
