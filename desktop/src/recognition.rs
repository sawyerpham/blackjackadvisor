const W: usize = 16;
const H: usize = 22;
const AREA: usize = W * H;

struct Shape {
    aspect: f64,
    grid: [f32; AREA],
}

#[derive(Default)]
pub struct Reader {
    references: Vec<(u8, Shape)>,
}

struct Glyph {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    rank: u8,
    confidence: u8,
}

impl Reader {
    /// Load in-memory font samples generated in the local webview, without saving images.
    pub fn train(&mut self, data: &[u8]) -> Result<(), String> {
        let stride = (AREA + 2) * 4;
        if !data.len().is_multiple_of(stride) || data.len() > stride * 3000 || data.is_empty() {
            return Err("Invalid rank templates".into());
        }
        let mut samples = Vec::new();
        for row in data.chunks_exact(stride) {
            let number = |i: usize| f32::from_le_bytes(row[i * 4..i * 4 + 4].try_into().unwrap());
            let rank = number(0) as u8;
            let aspect = number(1) as f64;
            if !b"A1234567890TJQK-".contains(&rank) || !aspect.is_finite() || aspect <= 0. {
                return Err("Invalid template".into());
            }
            let grid = std::array::from_fn(|i| number(i + 2));
            samples.push((rank, Shape { aspect, grid }));
        }
        self.references = samples;
        Ok(())
    }

    fn classify(&self, shape: &Shape) -> (u8,u8) {
        let mut best = [f64::INFINITY; 128];
        for (rank, sample) in &self.references {
            let mut error = 0.;
            for i in 0..AREA {
                let diff = sample.grid[i] as f64 - shape.grid[i] as f64;
                error += diff * diff;
            }
            let score = error / AREA as f64 + 0.06 * (shape.aspect / sample.aspect).ln().powi(2);
            let choice = &mut best[*rank as usize];
            *choice = choice.min(score);
        }
        let mut first = f64::INFINITY;
        let mut second = f64::INFINITY;
        let mut rank = b'?';
        for (i, score) in best.into_iter().enumerate() {
            if score < first {
                second = first;
                first = score;
                rank = i as u8;
            } else if score < second {
                second = score;
            }
        }
        if first < 0.115 && (first < 0.025 || first < second * 0.92) {
            let separation = 1. - first / second.max(1e-10);
            let similarity = 1. - first/0.115;
            (rank,(100. * (0.65 * similarity + 0.35 * separation)).clamp(0.,100.).round() as u8)
        } else {
            (b'?',0)
        }
    }

    fn region(&self, mut ink: Vec<u8>, width: usize, height: usize) -> Vec<(String,u8)> {
        let mut found = Vec::new();
        let mut queue = Vec::new();
        for start in 0..ink.len() {
            if ink[start] == 0 {
                continue;
            }
            ink[start] = 0;
            queue.clear();
            queue.push(start);
            let (mut x, mut y, mut right, mut bottom) = (width, height, 0, 0);
            let mut head = 0;
            while head < queue.len() {
                let (col, row) = (queue[head] % width, queue[head] / width);
                x = x.min(col);
                y = y.min(row);
                right = right.max(col);
                bottom = bottom.max(row);
                for ny in row.saturating_sub(1)..=(row + 1).min(height - 1) {
                    for nx in col.saturating_sub(1)..=(col + 1).min(width - 1) {
                        let next = ny * width + nx;
                        if ink[next] != 0 {
                            ink[next] = 0;
                            queue.push(next);
                        }
                    }
                }
                head += 1;
            }
            let (w, h) = (right - x + 1, bottom - y + 1);
            let aspect = w as f64 / h as f64;
            if h < 8
                || w < 2
                || !(0.12..=1.85).contains(&aspect)
                || queue.len() as f64 > (w * h) as f64 * 0.93
                || h == height
            {
                continue;
            }
            let mut grid = [0f32; AREA];
            for &pixel in &queue {
                let a = ((pixel % width - x) * W) as f64 / w as f64;
                let b = ((pixel / width - y) * H) as f64 / h as f64;
                let r = (a + W as f64 / w as f64).min(W as f64);
                let d = (b + H as f64 / h as f64).min(H as f64);
                for j in b as usize..d.ceil() as usize {
                    for i in a as usize..r.ceil() as usize {
                        let value = (r.min((i + 1) as f64) - a.max(i as f64))
                            * (d.min((j + 1) as f64) - b.max(j as f64));
                        grid[j * W + i] = (grid[j * W + i] as f64 + value) as f32;
                    }
                }
            }
            let (rank,confidence) = self.classify(&Shape { aspect, grid });
            found.push(Glyph {
                x,
                y,
                width: w,
                height: h,
                rank, confidence,
            });
            if found.len() > 48 {
                return vec![("?".into(),0)];
            }
        }
        found.sort_by_key(|g| g.x);
        let mut cards = Vec::new();
        let mut iter = found.iter().peekable();
        while let Some(a) = iter.next() {
            if a.rank == b'-' {
                continue;
            }
            if let Some(b) = iter.peek() {
                if a.rank == b'1'
                    && b.rank == b'0'
                    && b.x * 2 < (a.x + a.width) * 2 + a.height
                    && b.y.abs_diff(a.y) * 4 < a.height
                    && b.height.abs_diff(a.height) * 4 < a.height
                {
                    cards.push(("T".into(),a.confidence.min(b.confidence)));
                    iter.next();
                    continue;
                }
            }
            cards.push(if matches!(a.rank, b'0' | b'1') {
                ("?".into(),0)
            } else {
                ((a.rank as char).to_string(),a.confidence)
            });
        }
        cards
    }

    /// Decode packed RGBA rank regions in order and return each seat's visible cards.
    pub fn read(&self, mut bytes: &[u8]) -> Result<Vec<Vec<(String,u8)>>, String> {
        if self.references.is_empty() {
            return Err("Missing rank templates".into());
        }
        let mut hands = Vec::new();
        while !bytes.is_empty() {
            if bytes.len() < 9 || hands.len() >= 9 {
                return Err("Invalid rank region".into());
            }
            let w = u32::from_le_bytes(bytes[0..4].try_into().unwrap()) as usize;
            let h = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
            let light = bytes[8] != 0;
            if w == 0
                || h == 0
                || w > 16384
                || h > 16384
                || w * h > 4000000
                || bytes.len() < 9 + w * h * 4
            {
                return Err("Invalid rank dimensions".into());
            }
            let ink = bytes[9..9 + w * h * 4]
                .as_chunks::<4>()
                .0
                .iter()
                .map(|p| {
                    let value = 3 * p[0] as u16 + 6 * p[1] as u16 + p[2] as u16;
                    u8::from(if light { value > 1680 } else { value < 1630 })
                })
                .collect();
            hands.push(self.region(ink, w, h));
            bytes = &bytes[9 + w * h * 4..];
        }
        Ok(hands)
    }
}
