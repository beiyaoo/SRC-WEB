const svgNS = 'http://www.w3.org/2000/svg';

export function skinFacePixels(image) {
  if (image.naturalWidth !== 64 || ![32, 64].includes(image.naturalHeight)) throw Error('Invalid skin size');
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 8, 8);
  ctx.drawImage(image, 8, 8, 8, 8, 0, 0, 8, 8);
  ctx.drawImage(image, 40, 8, 8, 8, 0, 0, 8, 8);
  return ctx.getImageData(0, 0, 8, 8).data;
}

export function paintPixelAvatar(svg, pixels) {
  if (pixels.length !== 8 * 8 * 4) throw Error('Invalid face pixels');
  const colors = new Map();
  const colorAt = (x, y) => {
    const offset = (y * 8 + x) * 4;
    return '#' + [pixels[offset], pixels[offset + 1], pixels[offset + 2]].map(value => value.toString(16).padStart(2, '0')).join('');
  };
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8;) {
    const start = x, color = colorAt(x, y);
    while (++x < 8 && colorAt(x, y) === color) {}
    const width = x - start;
    colors.set(color, (colors.get(color) || '') + `M${start} ${y}h${width}v1h-${width}Z`);
  }
  svg.replaceChildren(...[...colors].map(([color, data]) => {
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', data); path.setAttribute('fill', color); path.setAttribute('stroke', 'none'); return path;
  }));
  svg.dataset.pixelFace = 'ready';
}

export function createPixelAvatar(label, className = 'avatar') {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 8 8'); svg.setAttribute('width', '8'); svg.setAttribute('height', '8');
  svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', className);
  const black = document.createElementNS(svgNS, 'path'); black.setAttribute('d', 'M0 0h8v8H0Z'); black.setAttribute('fill', '#000'); black.setAttribute('stroke', 'none');
  svg.append(black); svg.dataset.pixelFace = 'black'; return svg;
}
