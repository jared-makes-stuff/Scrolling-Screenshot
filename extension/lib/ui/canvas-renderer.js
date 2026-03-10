export class CanvasRenderer {
  constructor(canvas, bgImage = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bgImage = bgImage;
    this.bgBitmap = null;
    this.previewScale = 1;
    this.annotations = [];
    this.activeAction = null;
    this.cropRect = null;
    this.selection = null;
  }

  setBgImage(image) {
    this.bgImage = image;
    this.bgBitmap = null;
    this.render();
  }

  setAnnotations(list) {
    this.annotations = list;
    this.render();
  }

  setSelection(index) {
    this.selection = index;
    this.render();
  }

  setCropRect(rect) {
    this.cropRect = rect;
    this.render();
  }

  setActiveAction(action) {
    this.activeAction = action;
    this.render();
  }

  updateZoom(zoom) {
    if (!this.canvas) {
      return;
    }
    this.canvas.style.width = `${this.canvas.width * zoom}px`;
    this.canvas.style.height = `${this.canvas.height * zoom}px`;
  }

  init(width, height) {
    this.canvas.width = width;
    this.canvas.height = height;
    this.previewScale = 1;
  }

  render() {
    if (!this.bgImage) {
      return;
    }

    const ctx = this.ctx;
    const width = this.canvas.width;
    const height = this.canvas.height;

    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.bgImage, 0, 0, width, height);

    drawAnnotations(ctx, this.annotations, this.previewScale);
    drawActiveAction(ctx, this.activeAction, this.previewScale);
    drawCropOverlay(ctx, this.cropRect, width, height);
    drawSelectionOverlay(ctx, this.annotations, this.selection, this.previewScale);
  }
}

function drawAnnotations(ctx, annotations, scale) {
  if (!annotations || !annotations.length) {
    return;
  }

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.textBaseline = 'top';

  annotations.forEach((annotation) => {
    if (annotation.type === 'path') {
      drawPath(ctx, annotation, scale);
      return;
    }

    if (annotation.type === 'text') {
      drawText(ctx, annotation, scale);
      return;
    }

    if (isShapeAnnotation(annotation.type)) {
      drawShape(ctx, annotation, scale);
    }
  });

  ctx.restore();
}

function drawPath(ctx, annotation, scale) {
  const points = annotation.points || [];
  if (!points.length) {
    return;
  }

  ctx.strokeStyle = annotation.color || '#48c0ff';
  ctx.lineWidth = (annotation.strokeWidth || 2) * scale;

  if (points.length === 1) {
    const px = points[0].x * scale;
    const py = points[0].y * scale;
    ctx.beginPath();
    ctx.arc(px, py, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = annotation.color || '#48c0ff';
    ctx.fill();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x * scale, points[0].y * scale);
  for (let i = 1; i < points.length; i += 1) {
    ctx.lineTo(points[i].x * scale, points[i].y * scale);
  }
  ctx.stroke();
}

function drawText(ctx, annotation, scale) {
  const layout = getTextLayout(ctx, annotation, scale);
  const x = annotation.x * scale;
  const startY = annotation.y * scale + layout.style.offsetY;

  ctx.save();
  ctx.fillStyle = annotation.color || '#48c0ff';
  ctx.font = layout.style.font;

  layout.lines.forEach((line, index) => {
    const y = startY + index * layout.lineHeight;
    ctx.fillText(line, x, y);

    if (layout.style.underline && line) {
      const width = ctx.measureText(line).width;
      const underlineY = y + layout.style.fontSize + Math.max(1, layout.style.fontSize * 0.08);
      ctx.strokeStyle = annotation.color || '#48c0ff';
      ctx.lineWidth = Math.max(1, layout.style.fontSize * 0.06);
      ctx.beginPath();
      ctx.moveTo(x, underlineY);
      ctx.lineTo(x + width, underlineY);
      ctx.stroke();
    }
  });

  ctx.restore();
}

function drawShape(ctx, annotation, scale) {
  const x = annotation.x * scale;
  const y = annotation.y * scale;
  const width = annotation.width * scale;
  const height = annotation.height * scale;
  const strokeWidth = (annotation.strokeWidth || 2) * scale;
  const fillColor = annotation.fillColor;

  ctx.save();
  ctx.strokeStyle = annotation.color || '#48c0ff';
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
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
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
    const headLength = Math.max(8 * scale, Math.min(width, height) * 0.45);
    const headWidth = Math.max(6 * scale, Math.min(width, height) * 0.35);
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

function drawActiveAction(ctx, activeAction, scale) {
  if (!activeAction) {
    return;
  }

  if (activeAction.type === 'draw') {
    const points = activeAction.points || [];
    if (points.length < 2) {
      return;
    }

    ctx.save();
    ctx.strokeStyle = activeAction.color || '#48c0ff';
    ctx.lineWidth = (activeAction.strokeWidth || 2) * scale;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (activeAction.type === 'shape') {
    const rect = rectFromPoints(
      activeAction.start,
      activeAction.current || activeAction.start,
      ctx.canvas.width,
      ctx.canvas.height
    );

    drawShape(
      ctx,
      {
        type: activeAction.shape,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        color: activeAction.color,
        strokeWidth: activeAction.strokeWidth,
        fillColor: activeAction.fillColor
      },
      1
    );
  }
}

function drawCropOverlay(ctx, cropRect, canvasWidth, canvasHeight) {
  if (!cropRect) {
    return;
  }

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.fillRect(0, 0, canvasWidth, cropRect.y);
  ctx.fillRect(0, cropRect.y, cropRect.x, cropRect.height);
  ctx.fillRect(
    cropRect.x + cropRect.width,
    cropRect.y,
    canvasWidth - (cropRect.x + cropRect.width),
    cropRect.height
  );
  ctx.fillRect(0, cropRect.y + cropRect.height, canvasWidth, canvasHeight - (cropRect.y + cropRect.height));

  ctx.strokeStyle = '#48c0ff';
  ctx.lineWidth = 2;
  ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height);

  const handleSize = 14;
  drawHandle(ctx, cropRect.x, cropRect.y, handleSize);
  drawHandle(ctx, cropRect.x + cropRect.width, cropRect.y, handleSize);
  drawHandle(ctx, cropRect.x, cropRect.y + cropRect.height, handleSize);
  drawHandle(ctx, cropRect.x + cropRect.width, cropRect.y + cropRect.height, handleSize);
  ctx.restore();
}

function drawSelectionOverlay(ctx, annotations, selectionIndex, scale) {
  if (selectionIndex === null || !annotations[selectionIndex]) {
    return;
  }

  const bounds = getAnnotationBounds(ctx, annotations[selectionIndex], scale);
  if (!bounds) {
    return;
  }

  ctx.save();
  ctx.strokeStyle = '#48c0ff';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.setLineDash([]);

  const handleSize = 8;
  drawHandle(ctx, bounds.x, bounds.y, handleSize);
  drawHandle(ctx, bounds.x + bounds.width, bounds.y, handleSize);
  drawHandle(ctx, bounds.x, bounds.y + bounds.height, handleSize);
  drawHandle(ctx, bounds.x + bounds.width, bounds.y + bounds.height, handleSize);
  ctx.restore();
}

function getAnnotationBounds(ctx, annotation, scale) {
  if (annotation.type === 'path') {
    const points = annotation.points || [];
    if (!points.length) {
      return null;
    }

    let minX = points[0].x;
    let maxX = minX;
    let minY = points[0].y;
    let maxY = minY;

    points.forEach((point) => {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    });

    const padding = Math.max(2, (annotation.strokeWidth || 2) / 2);
    return {
      x: (minX - padding) * scale,
      y: (minY - padding) * scale,
      width: (maxX - minX + padding * 2) * scale,
      height: (maxY - minY + padding * 2) * scale
    };
  }

  if (annotation.type === 'text') {
    const layout = getTextLayout(ctx, annotation, scale);
    return {
      x: annotation.x * scale,
      y: annotation.y * scale + layout.style.offsetY,
      width: Math.max(1, layout.width),
      height: Math.max(1, layout.height)
    };
  }

  if (isShapeAnnotation(annotation.type)) {
    return {
      x: annotation.x * scale,
      y: annotation.y * scale,
      width: annotation.width * scale,
      height: annotation.height * scale
    };
  }

  return null;
}

function drawHandle(ctx, x, y, size) {
  ctx.fillStyle = '#48c0ff';
  ctx.fillRect(x - size / 2, y - size / 2, size, size);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x - size / 2, y - size / 2, size, size);
}

function isShapeAnnotation(type) {
  return type === 'rect' || type === 'ellipse' || type === 'triangle' || type === 'arrow';
}

function rectFromPoints(start, end, maxX, maxY) {
  const x1 = Math.max(0, Math.min(start.x, end.x));
  const y1 = Math.max(0, Math.min(start.y, end.y));
  const x2 = Math.min(maxX, Math.max(start.x, end.x));
  const y2 = Math.min(maxY, Math.max(start.y, end.y));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function getTextLayout(ctx, annotation, scale) {
  const fontSize = Math.max(1, (annotation.fontSize || 16) * scale);
  const font = `${annotation.italic ? 'italic ' : ''}${annotation.bold ? 'bold ' : ''}${fontSize}px ${annotation.fontFamily || 'sans-serif'}`;
  const lineHeight = fontSize * 1.2;

  ctx.save();
  ctx.font = font;
  const lines = String(annotation.text || '').split('\n');
  const measuredWidth = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0);
  ctx.restore();

  const boxWidth = Number(annotation.boxWidth);
  const boxHeight = Number(annotation.boxHeight);

  return {
    style: {
      font,
      fontSize,
      offsetY: 0,
      underline: Boolean(annotation.underline)
    },
    lines,
    lineHeight,
    width: Number.isFinite(boxWidth) && boxWidth > 0 ? boxWidth * scale : Math.max(1, measuredWidth),
    height:
      Number.isFinite(boxHeight) && boxHeight > 0
        ? boxHeight * scale
        : Math.max(lineHeight, lines.length * lineHeight)
  };
}
