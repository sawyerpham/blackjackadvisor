const W = 16, H = 22;

function components({ data, width, height }, light, numeric = false) {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    const j = i * 4;
    const brightness = (data[j] * 3 + data[j + 1] * 6 + data[j + 2]) / 10;
    ink[i] = light ? brightness > 168 : brightness < 163;
  }

  const queue = new Int32Array(ink.length);
  const boxes = [];
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start]) continue;
    ink[start] = 0;
    queue[0] = start;
    let end = 1, x = width, y = height, right = 0, bottom = 0;
    for (let head = 0; head < end; head++) {
      const i = queue[head], col = i % width, row = Math.floor(i / width);
      x = Math.min(x, col);
      y = Math.min(y, row);
      right = Math.max(right, col);
      bottom = Math.max(bottom, row);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = i + dx + dy * width;
          if (col + dx < 0 || col + dx >= width || !ink[next]) continue;
          ink[next] = 0;
          queue[end++] = next;
        }
      }
    }
    const w = right - x + 1, h = bottom - y + 1;
    if (!numeric && (h < 8 || w < 2 || w / h < 0.12 || w / h > 1.85 || end > w * h * 0.93 ||
        h === height)) continue;
    boxes.push({ x, y, w, h, pixels: queue.slice(0, end) });
    if (boxes.length > 48) break;
  }
  return boxes.sort((a, b) => a.x - b.x);
}

/**
 * Convert a connected glyph and image stride into a normalized grid and aspect ratio for rank
 * matching.
 */
function signature({ x, y, w, h, pixels }, stride) {
  const grid = new Float32Array(W * H);
  for (const pixel of pixels) {
    const left = (pixel % stride - x) * W / w;
    const top = (Math.floor(pixel / stride) - y) * H / h;
    const right = Math.min(W, left + W / w), bottom = Math.min(H, top + H / h);
    for (let j = Math.floor(top); j < bottom; j++) {
      for (let i = Math.floor(left); i < right; i++) {
        grid[j * W + i] += (Math.min(right, i + 1) - Math.max(left, i)) *
                           (Math.min(bottom, j + 1) - Math.max(top, j));
      }
    }
  }
  return { grid, aspect: w / h };
}

function distance(a, b) {
  let error = 0;
  for (let i = 0; i < a.grid.length; i++) error += (a.grid[i] - b.grid[i]) ** 2;
  return error / a.grid.length + 0.06 * Math.log(a.aspect / b.aspect) ** 2;
}

let builtIn;
function references() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const samples = [];
  const fonts = ['Arial', 'Times New Roman', 'Verdana', 'Georgia', 'monospace', 'system-ui',
                 'Trebuchet MS', 'Courier New', 'Impact', 'Helvetica', 'Futura'];
  for (const family of fonts) {
    for (const style of ['normal', 'bold']) {
      for (const size of [14, 18, 24, 36]) {
        ctx.font = `${style} ${size}px ${family}`;
        for (const label of [...'A23456789TJQK10♠♥♦♣', '10']) {
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, 96, 96);
          ctx.fillStyle = 'black';
          ctx.fillText(label, 8, 60);
          const [box, extra] = components(ctx.getImageData(0, 0, 96, 96), false);
          if (!box || extra) continue;
          const rank = '♠♥♦♣'.includes(label) ? '-' : label === '10' ? 'T' : label;
          samples.push({ ...signature(box, 96), rank });
        }
      }
    }
  }
  return samples;
}

function classify(shape, samples) {
  const best = new Map();
  for (const sample of samples) {
    const score = distance(shape, sample);
    if (score < (best.get(sample.rank) ?? Infinity)) best.set(sample.rank, score);
  }
  const [[label, score], [, runnerUp]] = [...best].sort((a, b) => a[1] - b[1]);
  return score < 0.115 && (score < 0.025 || score < runnerUp * 0.92) ? label : '?';
}

/**
 * Build a reader with per-session corrections for recognizing card ranks and numeric table
 * displays.
 */
export function createReader() {
  const samples = builtIn ??= references();
  const taught = [];
  return {
    /** Store a labeled glyph in this reader so later frames can use the player's correction. */
    teach(shape, rank) {
      taught.unshift({ ...shape, rank });
      if (taught.length > 100) taught.pop();
    },
    /**
     * Read a numeric crop with the selected contrast and precision and return digits or null
     * for an uncertain display.
     */
    number(image, light = false, decimals = 0) {
      const boxes = components(image, light, true);
      if (!boxes.length || boxes.length > 15 || boxes[0].h < 8) return null;
      let digits = '';
      const { y, h } = boxes[0];
      for (const b of boxes) {
        if (!b.x || !b.y || b.x + b.w === image.width || b.y + b.h === image.height) return null;
        if (b.h < h * 0.52 && b.w < h * 0.4 && b.y > y + h * 0.55) {
          digits += '.';
          continue;
        }
        if (Math.abs(b.h - h) > h * 0.25 || Math.abs(b.y - y) > h * 0.25) return null;
        const digit = classify(signature(b, image.width), samples);
        if (!/^[0-9]$/.test(digit)) return null;
        digits += digit;
      }
      const valid = decimals === 2 ? /^(?:\d+|\d{1,3}(?:\.\d{3})+)\.\d{2}$/
        : /^(?:\d+|\d{1,3}(?:\.\d{3})+)$/;
      return valid.test(digits) ? digits.replaceAll('.', '') : null;
    },
    read(image, light = false) {
      const found = components(image, light).map(box => {
        const shape = signature(box, image.width);
        const match = taught.find(s => distance(shape, s) < 0.025);
        return { ...box, shape, rank: match?.rank ?? classify(shape, samples) };
      });
      const cards = [];
      for (let i = 0; i < found.length; i++) {
        const a = found[i], b = found[i + 1];
        if (a.rank === '-') continue;
        if (b && a.rank === '1' && b.rank === '0' &&
            b.x - a.x - a.w < a.h * 0.5 && Math.abs(b.y - a.y) < a.h * 0.25 &&
            Math.abs(b.h - a.h) < a.h * 0.25) {
          cards.push({ x: a.x, y: a.y, w: b.x + b.w - a.x, h: a.h, rank: 'T' });
          i++;
        } else {
          if (a.rank === '1' || a.rank === '0') a.rank = '?';
          cards.push(a);
        }
      }
      return cards;
    },
  };
}

/** Pack the current system font templates for the desktop rank reader. */
export function rankTemplates() {
  const samples = builtIn ??= references();
  const stride = W * H + 2;
  const result = new Float32Array(samples.length * stride);
  samples.forEach((sample, i) => {
    result[i * stride] = sample.rank.charCodeAt(0);
    result[i * stride + 1] = sample.aspect;
    result.set(sample.grid, i * stride + 2);
  });
  return new Uint8Array(result.buffer);
}
