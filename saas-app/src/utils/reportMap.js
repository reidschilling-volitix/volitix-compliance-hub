import { parseKmlPolygons } from './geometry';

// Esri imagery sends CORS headers, so the canvas stays exportable for PDF (Google tiles would taint it).
const TILE_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const TILE = 256;

// As-applied photos attached directly to a flight record share the report_images collection under this scope.
export const FLIGHT_LOG_PHOTO_SCOPE = 'flight-log';
// A sub log can have several as-applied screenshots (e.g. one per controller screen); they are merged into one image for the slide.
export const PHOTO_KINDS = ['photo', 'photo-2', 'photo-3', 'photo-4'];
export const flightLogPhotoId = (logId, kind = 'photo') => `flightlog__${String(logId).replace(/[/\s]/g, '_')}__${kind}`;

const loadImage = (src) => new Promise((resolve) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});

// Tiles the photos into one image shaped like the slide panel, choosing the grid that lets each photo show largest (no cropping).
export const composeCollage = async (urls, { aspect = 0.85, gap = 8 } = {}) => {
  if (urls.length <= 1) return urls[0] || null;
  const imgs = (await Promise.all(urls.map(loadImage))).filter(Boolean);
  if (imgs.length <= 1) return urls[0] || null;
  const W = 1400;
  const H = Math.round(W / aspect);
  let best = null;
  for (let cols = 1; cols <= imgs.length; cols += 1) {
    const rows = Math.ceil(imgs.length / cols);
    const cellW = (W - gap * (cols + 1)) / cols;
    const cellH = (H - gap * (rows + 1)) / rows;
    const area = imgs.reduce((sum, im) => { const sc = Math.min(cellW / im.width, cellH / im.height); return sum + im.width * sc * im.height * sc; }, 0);
    if (!best || area > best.area) best = { cols, rows, cellW, cellH, area };
  }
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  imgs.forEach((img, i) => {
    const row = Math.floor(i / best.cols);
    const inRow = row === best.rows - 1 ? imgs.length - row * best.cols : best.cols;
    const rowW = inRow * best.cellW + gap * (inRow - 1);
    const x0 = (W - rowW) / 2 + (i % best.cols) * (best.cellW + gap);
    const y0 = gap + row * (best.cellH + gap);
    const scale = Math.min(best.cellW / img.width, best.cellH / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    ctx.drawImage(img, x0 + (best.cellW - w) / 2, y0 + (best.cellH - h) / 2, w, h);
  });
  return canvas.toDataURL('image/jpeg', 0.9);
};

const describeImage = async (url) => {
  const image = await loadImage(url);
  if (!image) throw new Error('One of the selected screenshots could not be loaded.');
  const scale = Math.min(1, 320 / image.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Float32Array(canvas.width * canvas.height);
  for (let i = 0; i < gray.length; i += 1) {
    const p = i * 4;
    gray[i] = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
  }

  const candidates = [];
  const at = (x, y) => gray[y * canvas.width + x];
  for (let y = 4; y < canvas.height - 4; y += 2) {
    for (let x = 4; x < canvas.width - 4; x += 2) {
      let xx = 0; let yy = 0; let xy = 0;
      for (let py = -1; py <= 1; py += 1) {
        for (let px = -1; px <= 1; px += 1) {
          const gx = at(x + px + 1, y + py) - at(x + px - 1, y + py);
          const gy = at(x + px, y + py + 1) - at(x + px, y + py - 1);
          xx += gx * gx; yy += gy * gy; xy += gx * gy;
        }
      }
      const score = xx * yy - xy * xy - 0.04 * (xx + yy) ** 2;
      if (score > 500000) candidates.push({ x, y, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  const occupied = new Set();
  for (const point of candidates) {
    const cell = `${Math.floor(point.x / 9)}:${Math.floor(point.y / 9)}`;
    if (occupied.has(cell)) continue;
    occupied.add(cell);
    let mean = 0;
    const descriptor = [];
    for (let py = -3; py <= 3; py += 1) {
      for (let px = -3; px <= 3; px += 1) {
        const value = at(point.x + px, point.y + py);
        descriptor.push(value);
        mean += value;
      }
    }
    mean /= descriptor.length;
    let norm = 0;
    for (let i = 0; i < descriptor.length; i += 1) {
      descriptor[i] -= mean;
      norm += descriptor[i] * descriptor[i];
    }
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < descriptor.length; i += 1) descriptor[i] /= norm;
    selected.push({ x: point.x, y: point.y, descriptor });
    if (selected.length >= 320) break;
  }
  return { image, width: canvas.width, height: canvas.height, scaleX: image.width / canvas.width, scaleY: image.height / canvas.height, gray, rgba, features: selected };
};

const featureMatches = (a, b) => {
  const nearest = (from, to) => from.map((feature) => {
    let best = Infinity; let second = Infinity; let bestIndex = -1;
    to.forEach((candidate, index) => {
      let distance = 0;
      for (let i = 0; i < feature.descriptor.length; i += 1) {
        const delta = feature.descriptor[i] - candidate.descriptor[i];
        distance += delta * delta;
      }
      if (distance < best) { second = best; best = distance; bestIndex = index; }
      else if (distance < second) second = distance;
    });
    return bestIndex >= 0 && best < second * 0.78 ? bestIndex : -1;
  });
  const ab = nearest(a.features, b.features);
  const ba = nearest(b.features, a.features);
  const matches = [];
  ab.forEach((target, index) => {
    if (target < 0 || ba[target] !== index) return;
    const first = a.features[index];
    const second = b.features[target];
    matches.push({
      dx: first.x * a.scaleX - second.x * b.scaleX,
      dy: first.y * a.scaleY - second.y * b.scaleY,
    });
  });
  if (matches.length < 5) return null;
  let best = [];
  matches.forEach((candidate) => {
    const inliers = matches.filter((match) => Math.abs(match.dx - candidate.dx) < 14 && Math.abs(match.dy - candidate.dy) < 14);
    if (inliers.length > best.length) best = inliers;
  });
  if (best.length < 5) return null;
  const median = (values) => values.sort((x, y) => x - y)[Math.floor(values.length / 2)];
  return {
    dx: median(best.map((point) => point.dx)),
    dy: median(best.map((point) => point.dy)),
    confidence: best.length,
  };
};

const correlationMatch = (a, b) => {
  const makeTexture = (image) => {
    const texture = new Float32Array(image.width * image.height);
    const covered = new Uint8Array(texture.length);
    for (let y = 1; y < image.height - 1; y += 1) {
      for (let x = 1; x < image.width - 1; x += 1) {
        const index = y * image.width + x;
        const pixel = index * 4;
        const red = image.rgba[pixel];
        const green = image.rgba[pixel + 1];
        const blue = image.rgba[pixel + 2];
        covered[index] = red > 145 && green > 135 && blue < 115 && red >= green * 0.82 && green > blue * 1.3 ? 1 : 0;
        const gx = image.gray[index + 1] - image.gray[index - 1];
        const gy = image.gray[index + image.width] - image.gray[index - image.width];
        texture[index] = Math.hypot(gx, gy);
      }
    }
    return { texture, covered };
  };
  const firstTexture = makeTexture(a);
  const secondTexture = makeTexture(b);
  const minOverlapX = Math.floor(Math.min(a.width, b.width) * 0.06);
  const minOverlapY = Math.floor(Math.min(a.height, b.height) * 0.06);
  const scoreShift = (dx, dy, stride) => {
    const startX = Math.max(2, dx + 2);
    const endX = Math.min(a.width - 2, dx + b.width - 2);
    const startY = Math.max(2, dy + 2);
    const endY = Math.min(a.height - 2, dy + b.height - 2);
    let count = 0;
    let sumA = 0;
    let sumB = 0;
    let sumAA = 0;
    let sumBB = 0;
    let sumAB = 0;
    for (let y = startY; y < endY; y += stride) {
      for (let x = startX; x < endX; x += stride) {
        const indexA = y * a.width + x;
        const indexB = (y - dy) * b.width + (x - dx);
        if (firstTexture.covered[indexA] || secondTexture.covered[indexB]) continue;
        const valueA = firstTexture.texture[indexA];
        const valueB = secondTexture.texture[indexB];
        if (valueA < 3 && valueB < 3) continue;
        count += 1;
        sumA += valueA;
        sumB += valueB;
        sumAA += valueA * valueA;
        sumBB += valueB * valueB;
        sumAB += valueA * valueB;
      }
    }
    if (count < 40) return { score: -1, count };
    const covariance = sumAB - (sumA * sumB) / count;
    const varianceA = sumAA - (sumA * sumA) / count;
    const varianceB = sumBB - (sumB * sumB) / count;
    const score = covariance / Math.sqrt(Math.max(1, varianceA * varianceB));
    return { score, count };
  };

  const rangeX = Math.max(0, Math.min(a.width, b.width) - minOverlapX);
  const rangeY = Math.max(0, Math.min(a.height, b.height) - minOverlapY);
  let best = { score: -1, dx: 0, dy: 0, count: 0 };
  const coarseCandidates = [];
  for (let dy = -rangeY; dy <= rangeY; dy += 8) {
    for (let dx = -rangeX; dx <= rangeX; dx += 8) {
      const current = scoreShift(dx, dy, 8);
      const candidate = { ...current, dx, dy };
      coarseCandidates.push(candidate);
      if (current.score > best.score) best = candidate;
    }
  }
  if (best.score < 0.18) return null;

  for (const step of [2, 1]) {
    const center = { dx: best.dx, dy: best.dy };
    for (let dy = center.dy - 8; dy <= center.dy + 8; dy += step) {
      for (let dx = center.dx - 8; dx <= center.dx + 8; dx += step) {
        const current = scoreShift(dx, dy, step === 2 ? 4 : 2);
        if (current.score > best.score) best = { ...current, dx, dy };
      }
    }
  }
  const secondBest = coarseCandidates
    .filter((candidate) => Math.abs(candidate.dx - best.dx) > 16 || Math.abs(candidate.dy - best.dy) > 16)
    .reduce((highest, candidate) => candidate.score > highest.score ? candidate : highest, { score: -1 });
  if (best.score < 0.24 || best.count < 45 || (secondBest.score > 0 && best.score - secondBest.score < 0.008)) return null;
  return {
    dx: best.dx * a.scaleX,
    dy: best.dy * a.scaleY,
    confidence: Math.round(best.score * 1000),
  };
};

let openCvPromise;
const getOpenCv = () => {
  if (!openCvPromise) {
    openCvPromise = import('@techstark/opencv-js').then(async (module) => {
      const cvModule = module.default;
      if (cvModule instanceof Promise) return cvModule;
      if (cvModule.Mat) return cvModule;
      await new Promise((resolve) => { cvModule.onRuntimeInitialized = resolve; });
      return cvModule;
    });
  }
  return openCvPromise;
};

const multiply3 = (a, b) => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
];

const inverse3 = (m) => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) throw new Error('The map transform was unstable.');
  return [
    (e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
};

const projectPoint = (matrix, x, y) => {
  const divisor = matrix[6] * x + matrix[7] * y + matrix[8];
  if (!Number.isFinite(divisor) || Math.abs(divisor) < 1e-8) return null;
  return { x: (matrix[0] * x + matrix[1] * y + matrix[2]) / divisor, y: (matrix[3] * x + matrix[4] * y + matrix[5]) / divisor };
};

const estimateHomography = (cv, first, second) => {
  const makeGray = (item) => {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 900 / item.image.width);
    canvas.width = Math.round(item.image.width * scale);
    canvas.height = Math.round(item.image.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(item.image, 0, 0, canvas.width, canvas.height);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const source = cv.matFromImageData(rgba);
    const gray = new cv.Mat();
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    return { canvas, source, gray, scaleX: item.image.width / canvas.width, scaleY: item.image.height / canvas.height };
  };
  const a = makeGray(first);
  const b = makeGray(second);
  const orb = new cv.ORB(1800);
  const keypointsA = new cv.KeyPointVector();
  const keypointsB = new cv.KeyPointVector();
  const descriptorsA = new cv.Mat();
  const descriptorsB = new cv.Mat();
  const maskA = new cv.Mat();
  const maskB = new cv.Mat();
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, true);
  const matches = new cv.DMatchVector();
  let homography = null;
  let source = null;
  let target = null;
  let inlierCount = 0;
  try {
    orb.detectAndCompute(a.gray, maskA, keypointsA, descriptorsA);
    orb.detectAndCompute(b.gray, maskB, keypointsB, descriptorsB);
    if (descriptorsA.empty() || descriptorsB.empty()) return null;
    matcher.match(descriptorsB, descriptorsA, matches);
    const candidates = [];
    for (let i = 0; i < matches.size(); i += 1) candidates.push(matches.get(i));
    candidates.sort((left, right) => left.distance - right.distance);
    const good = candidates.slice(0, Math.min(600, candidates.length)).filter((match) => match.distance < 72);
    if (good.length < 8) return null;
    const sourcePoints = [];
    const targetPoints = [];
    good.forEach((match) => {
      const pointB = keypointsB.get(match.queryIdx).pt;
      const pointA = keypointsA.get(match.trainIdx).pt;
      sourcePoints.push(pointB.x, pointB.y);
      targetPoints.push(pointA.x, pointA.y);
    });
    source = cv.matFromArray(good.length, 1, cv.CV_32FC2, sourcePoints);
    target = cv.matFromArray(good.length, 1, cv.CV_32FC2, targetPoints);
    homography = cv.findHomography(source, target, cv.RANSAC, 4);
    if (homography.empty()) return null;
    const hData = homography.data64F || homography.data32F;
    if (!hData) return null;
    const h = Array.from(hData);
    if (h.length !== 9 || h.some((value) => !Number.isFinite(value))) return null;
    for (let i = 0; i < sourcePoints.length; i += 2) {
      const x = sourcePoints[i];
      const y = sourcePoints[i + 1];
      const denominator = h[6] * x + h[7] * y + h[8];
      if (Math.abs(denominator) < 1e-8) continue;
      const projectedX = (h[0] * x + h[1] * y + h[2]) / denominator;
      const projectedY = (h[3] * x + h[4] * y + h[5]) / denominator;
      if (Math.hypot(projectedX - targetPoints[i], projectedY - targetPoints[i + 1]) < 5) inlierCount += 1;
    }
    if (inlierCount < 8 || inlierCount / good.length < 0.2) return null;
    const toFullA = [a.scaleX, 0, 0, 0, a.scaleY, 0, 0, 0, 1];
    const fromFullB = [1 / b.scaleX, 0, 0, 0, 1 / b.scaleY, 0, 0, 0, 1];
    return {
      matrix: multiply3(multiply3(toFullA, h), fromFullB),
      confidence: inlierCount,
    };
  } finally {
    a.source.delete(); a.gray.delete(); b.source.delete(); b.gray.delete();
    orb.delete(); keypointsA.delete(); keypointsB.delete(); descriptorsA.delete(); descriptorsB.delete();
    maskA.delete(); maskB.delete(); matcher.delete(); matches.delete();
    if (source) source.delete();
    if (target) target.delete();
    if (homography) homography.delete();
  }
};

// Registers views with RANSAC perspective transforms, then composites the original pixels.
export const stitchMapScreenshots = async (urls, referenceUrl = null) => {
  if (urls.length < 2 && !referenceUrl) return urls[0] || null;
  if (urls.length > 4) throw new Error('Select no more than four screenshots for a map merge.');
  const cv = await getOpenCv();
  const screenshots = await Promise.all(urls.map(async (url) => {
    const image = await loadImage(url);
    if (!image) throw new Error('One of the selected screenshots could not be loaded.');
    return { image };
  }));
  const referenceImage = referenceUrl ? await loadImage(referenceUrl) : null;
  const images = referenceImage ? [{ image: referenceImage }, ...screenshots] : screenshots;
  const edges = [];
  if (referenceImage) {
    for (let second = 1; second < images.length; second += 1) {
      const match = estimateHomography(cv, images[0], images[second]);
      if (match) edges.push({ first: 0, second, ...match });
    }
  } else {
    for (let first = 0; first < images.length; first += 1) {
      for (let second = first + 1; second < images.length; second += 1) {
      const match = estimateHomography(cv, images[first], images[second]);
      if (match) edges.push({ first, second, ...match });
      }
    }
  }
  edges.sort((a, b) => b.confidence - a.confidence);
  const transforms = Array(images.length).fill(null);
  transforms[0] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (referenceImage) {
    edges.forEach((edge) => { transforms[edge.second] = edge.matrix; });
  }
  while (transforms.some((transform) => !transform)) {
    let advanced = false;
    for (const edge of edges) {
      if (transforms[edge.first] && !transforms[edge.second]) {
        transforms[edge.second] = multiply3(transforms[edge.first], edge.matrix);
        advanced = true;
      } else if (!transforms[edge.first] && transforms[edge.second]) {
        transforms[edge.first] = multiply3(transforms[edge.second], inverse3(edge.matrix));
        advanced = true;
      }
    }
    if (!advanced) throw new Error(referenceImage
      ? 'Could not match this screenshot to the work-order map. Check that the selected boundary is correct and visible in the screenshot.'
      : 'Could not find enough shared map features. Include some of the same roads, field edges, or landmarks in each screenshot.');
  }

  const corners = referenceImage ? [
    { x: 0, y: 0 }, { x: referenceImage.width, y: 0 },
    { x: 0, y: referenceImage.height }, { x: referenceImage.width, y: referenceImage.height },
  ] : images.flatMap((item, index) => [
    projectPoint(transforms[index], 0, 0),
    projectPoint(transforms[index], item.image.width, 0),
    projectPoint(transforms[index], 0, item.image.height),
    projectPoint(transforms[index], item.image.width, item.image.height),
  ]);
  if (corners.some((point) => !point)) throw new Error('The matched map view produced an unstable perspective transform.');
  const minX = Math.floor(Math.min(...corners.map((point) => point.x)));
  const minY = Math.floor(Math.min(...corners.map((point) => point.y)));
  const maxX = Math.ceil(Math.max(...corners.map((point) => point.x)));
  const maxY = Math.ceil(Math.max(...corners.map((point) => point.y)));
  const width = maxX - minX;
  const height = maxY - minY;
  if (width < 1 || height < 1 || width > 5000 || height > 5000 || width * height > 18000000) {
    throw new Error('The merged map would be too large. Use fewer screenshots or images with a closer zoom.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const occupiedCanvas = document.createElement('canvas');
  occupiedCanvas.width = width;
  occupiedCanvas.height = height;
  const occupiedCtx = occupiedCanvas.getContext('2d');
  if (referenceImage) ctx.drawImage(referenceImage, -minX, -minY);
  else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  const drawWarpedLayer = (sourceMat, matrix, { coverageOnly = false } = {}) => {
    const warped = new cv.Mat();
    const matrixMat = cv.matFromArray(3, 3, cv.CV_64F, matrix);
    try {
      cv.warpPerspective(sourceMat, warped, matrixMat, new cv.Size(width, height), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
      const layer = document.createElement('canvas');
      layer.width = width;
      layer.height = height;
      cv.imshow(layer, warped);
      ctx.drawImage(layer, 0, 0);
      if (!coverageOnly) occupiedCtx.drawImage(layer, 0, 0);
    } finally {
      warped.delete(); matrixMat.delete();
    }
  };
  for (let index = referenceImage ? 1 : 0; index < images.length; index += 1) {
    const imageData = (() => {
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = images[index].image.width;
      sourceCanvas.height = images[index].image.height;
      const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
      sourceCtx.drawImage(images[index].image, 0, 0);
      return sourceCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    })();
    const source = cv.matFromImageData(imageData);
    const shift = [1, 0, -minX, 0, 1, -minY, 0, 0, 1];
    const matrix = multiply3(shift, transforms[index]);
    try {
      drawWarpedLayer(source, matrix);
    } finally {
      source.delete();
    }
  }
  for (let index = referenceImage ? 1 : 0; index < images.length; index += 1) {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = images[index].image.width;
    sourceCanvas.height = images[index].image.height;
    const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    sourceCtx.drawImage(images[index].image, 0, 0);
    const pixels = sourceCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const red = pixels.data[i];
      const green = pixels.data[i + 1];
      const blue = pixels.data[i + 2];
      if (!(red > 145 && green > 135 && blue < 115 && red >= green * 0.82 && green > blue * 1.3)) pixels.data[i + 3] = 0;
    }
    const coverageSource = cv.matFromImageData(pixels);
    const shift = [1, 0, -minX, 0, 1, -minY, 0, 0, 1];
    try {
      drawWarpedLayer(coverageSource, multiply3(shift, transforms[index]), { coverageOnly: true });
    } finally {
      coverageSource.delete();
    }
  }
  const image = canvasToLimitedJpeg(renderEditedImage(await loadImage(canvas.toDataURL('image/png')), { maxWidth: 2000 }));
  const maskPixels = occupiedCtx.getImageData(0, 0, width, height);
  for (let i = 0; i < maskPixels.data.length; i += 4) {
    const occupied = maskPixels.data[i + 3] > 16;
    const value = occupied ? 255 : 0;
    maskPixels.data[i] = value;
    maskPixels.data[i + 1] = value;
    maskPixels.data[i + 2] = value;
    maskPixels.data[i + 3] = 255;
  }
  occupiedCtx.putImageData(maskPixels, 0, 0);
  return { image, occupiedMask: occupiedCanvas.toDataURL('image/png') };
};

// Uses AI-generated pixels only in unoccupied canvas areas; registered screenshot pixels remain authoritative.
export const compositeGeneratedMapGaps = async (originalUrl, generatedUrl, maskUrl) => {
  const [original, generated, mask] = await Promise.all([originalUrl, generatedUrl, maskUrl].map(loadImage));
  if (!original || !generated || !mask) throw new Error('Could not composite the generated map background.');
  const canvas = document.createElement('canvas');
  canvas.width = original.width;
  canvas.height = original.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(generated, 0, 0, canvas.width, canvas.height);
  const originalCanvas = document.createElement('canvas');
  originalCanvas.width = canvas.width;
  originalCanvas.height = canvas.height;
  const originalCtx = originalCanvas.getContext('2d', { willReadFrequently: true });
  originalCtx.drawImage(original, 0, 0, canvas.width, canvas.height);
  const source = originalCtx.getImageData(0, 0, canvas.width, canvas.height);
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = canvas.width;
  maskCanvas.height = canvas.height;
  const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
  maskCtx.drawImage(mask, 0, 0, canvas.width, canvas.height);
  const preserve = maskCtx.getImageData(0, 0, canvas.width, canvas.height).data;
  const generatedPixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < preserve.length; i += 4) {
    if (preserve[i] > 127) {
      generatedPixels.data[i] = source.data[i];
      generatedPixels.data[i + 1] = source.data[i + 1];
      generatedPixels.data[i + 2] = source.data[i + 2];
      generatedPixels.data[i + 3] = 255;
    }
  }
  ctx.putImageData(generatedPixels, 0, 0);
  return canvasToLimitedJpeg(ctx.canvas);
};

const project = (lat, lon, z) => {
  const scale = TILE * 2 ** z;
  const sin = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * scale, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale];
};

const loadTile = (z, x, y) => new Promise((resolve) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = TILE_URL(z, x, y);
});

// Renders field boundaries over satellite imagery into a JPEG data URL.
export const renderBoundaryMap = async (kmlData, { width = 800, height = 1000, color = '#9cd33b', manualKml = null, manualColor = '#f59e0b', excludeKml = null, excludeColor = '#ef4444', drawOverlays = true, padding = 0.12 } = {}) => {
  const polygons = parseKmlPolygons(kmlData);
  const manualPolygons = parseKmlPolygons(manualKml);
  const excludePolygons = parseKmlPolygons(excludeKml);
  if (!polygons.length && !manualPolygons.length && !excludePolygons.length) return null;
  const pts = [...polygons, ...manualPolygons, ...excludePolygons].flat();
  const lats = pts.map((p) => p[0]);
  const lons = pts.map((p) => p[1]);
  const pad = Math.max(0.05, Math.min(0.4, padding));

  let z = 19;
  for (; z > 3; z -= 1) {
    const [x1, y1] = project(Math.max(...lats), Math.min(...lons), z);
    const [x2, y2] = project(Math.min(...lats), Math.max(...lons), z);
    if ((x2 - x1) <= width * (1 - pad * 2) && (y2 - y1) <= height * (1 - pad * 2)) break;
  }

  const [cx, cy] = project((Math.max(...lats) + Math.min(...lats)) / 2, (Math.max(...lons) + Math.min(...lons)) / 2, z);
  const originX = cx - width / 2;
  const originY = cy - height / 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);

  const tiles = [];
  for (let tx = Math.floor(originX / TILE); tx <= Math.floor((originX + width) / TILE); tx += 1) {
    for (let ty = Math.floor(originY / TILE); ty <= Math.floor((originY + height) / TILE); ty += 1) {
      if (ty >= 0 && ty < 2 ** z) tiles.push({ tx, ty });
    }
  }
  const wrap = (n) => ((n % 2 ** z) + 2 ** z) % 2 ** z;
  const loaded = await Promise.all(tiles.map(async (t) => ({ ...t, img: await loadTile(z, wrap(t.tx), t.ty) })));
  loaded.forEach(({ tx, ty, img }) => { if (img) ctx.drawImage(img, tx * TILE - originX, ty * TILE - originY); });

  const drawRings = (rings, stroke, dash = []) => rings.forEach((ring) => {
    ctx.beginPath();
    ring.forEach(([lat, lon], i) => {
      const [px, py] = project(lat, lon, z);
      if (i === 0) ctx.moveTo(px - originX, py - originY);
      else ctx.lineTo(px - originX, py - originY);
    });
    ctx.closePath();
    ctx.fillStyle = `${stroke}40`;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.setLineDash(dash);
    ctx.strokeStyle = stroke;
    ctx.stroke();
  });
  if (drawOverlays) {
    drawRings(polygons, color);
    drawRings(manualPolygons, manualColor, [14, 8]);
    drawRings(excludePolygons, excludeColor, [6, 6]);
  }

  try {
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch (_) {
    return null;
  }
};

// Downscales a user-selected photo to fit a Firestore document, trading JPEG quality down only as far as needed.
const MAX_DATA_URL = 880000;
const encodeWithinLimit = (canvas, qualities) => {
  let out = '';
  for (const q of qualities) {
    out = canvas.toDataURL('image/jpeg', q);
    if (out.length <= MAX_DATA_URL) break;
  }
  return out;
};
export const canvasToLimitedJpeg = (canvas) => encodeWithinLimit(canvas, [0.9, 0.82, 0.74, 0.64, 0.52]);

export const compressImageFile = (file, maxWidth = 1800) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const ratio = Math.min(1, maxWidth / img.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * ratio);
    canvas.height = Math.round(img.height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    resolve(encodeWithinLimit(canvas, [0.85, 0.78, 0.7, 0.6, 0.5]));
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read image')); };
  img.src = url;
});

export const loadImageElement = loadImage;

// Applies orientation, crop, scale and tone/sharpen edits; `crop` is normalized to the oriented image.
export const renderEditedImage = (img, { rotation = 0, flipH = false, flipV = false, crop = null, brightness = 0, contrast = 0, saturation = 0, sharpen = 0, upscale = 1, maxWidth = 2400 } = {}) => {
  const swap = rotation % 180 !== 0;
  const ow = swap ? img.height : img.width;
  const oh = swap ? img.width : img.height;
  const oriented = document.createElement('canvas');
  oriented.width = ow;
  oriented.height = oh;
  const octx = oriented.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.translate(ow / 2, oh / 2);
  octx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  octx.rotate((rotation * Math.PI) / 180);
  octx.drawImage(img, -img.width / 2, -img.height / 2);

  const sx = crop ? Math.round(crop.x * ow) : 0;
  const sy = crop ? Math.round(crop.y * oh) : 0;
  const sw = Math.max(1, crop ? Math.round(crop.w * ow) : ow);
  const sh = Math.max(1, crop ? Math.round(crop.h * oh) : oh);
  const scale = Math.min(upscale, maxWidth / sw);
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(oriented, sx, sy, sw, sh, 0, 0, w, h);

  if (!brightness && !contrast && !saturation && !sharpen) return canvas;
  const src = ctx.getImageData(0, 0, w, h);
  const out = ctx.createImageData(w, h);
  const s = src.data;
  const d = out.data;
  const center = 1 + 4 * sharpen;
  const C = contrast * 2.55;
  const cf = (259 * (C + 255)) / (255 * (259 - C));
  const b = brightness * 2.55;
  const sat = 1 + saturation / 100;
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      const px = [0, 0, 0];
      for (let c = 0; c < 3; c += 1) {
        let v = s[i + c];
        if (sharpen && !edge) v = center * v - sharpen * (s[i - 4 + c] + s[i + 4 + c] + s[i - w * 4 + c] + s[i + w * 4 + c]);
        px[c] = clamp(cf * (v - 128) + 128 + b);
      }
      const l = 0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2];
      d[i] = clamp(l + (px[0] - l) * sat);
      d[i + 1] = clamp(l + (px[1] - l) * sat);
      d[i + 2] = clamp(l + (px[2] - l) * sat);
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
};

// Renders a DOM node with the browser's own text engine (SVG foreignObject) so spacing matches the on-screen slide; rejects if the canvas gets tainted.
export const renderNodeToCanvas = (node, width, height, scale = 2) => new Promise((resolve, reject) => {
  const xml = new XMLSerializer().serializeToString(node);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${xml}</foreignObject></svg>`;
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    try {
      canvas.toDataURL('image/jpeg', 0.5);
      resolve(canvas);
    } catch (err) {
      reject(err);
    }
  };
  img.onerror = () => reject(new Error('SVG render failed'));
  img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
});
