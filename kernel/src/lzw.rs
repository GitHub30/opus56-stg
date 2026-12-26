//! GIF's variable-width LZW, exact or lossy. Twin of src/engine/reference/lzw.ts, where the method is explained.

const TABLE_BITS: u32 = 14;
const TABLE_SIZE: usize = 1 << TABLE_BITS;
const MAX_CODES: usize = 4096;

pub struct Lossy<'a> {
    /// Largest accepted difference, as a uniform RGB distance.
    pub tolerance: f64,
    /// The wanted colour of every pixel.
    pub wanted: &'a [u32],
    pub palette: &'a [[u8; 3]],
    /// Entry that lets the previous frame show through, or one that does not occur.
    pub transparent: usize,
}

struct Child {
    first: u16,
    next: u16,
    pixel: u8,
}

/// Packs codes into bytes, lowest bit first.
struct Codes<'a> {
    out: &'a mut Vec<u8>,
    pending: u64,
    bits: u32,
    size: u32,
}

impl Codes<'_> {
    #[inline(always)]
    fn emit(&mut self, code: usize) {
        self.pending |= (code as u64) << self.bits;
        self.bits += self.size;
        if self.bits >= 32 {
            self.out.extend_from_slice(&(self.pending as u32).to_le_bytes());
            self.pending >>= 32;
            self.bits -= 32;
        }
    }

    fn finish(self) {
        let bytes = self.pending.to_le_bytes();
        self.out.extend_from_slice(&bytes[..self.bits.div_ceil(8) as usize]);
    }
}

/// Appends the minimum code size, the data in blocks and the terminator to `sink`.
pub fn encode(sink: &mut Vec<u8>, pixels: &[u8], min_code_size: u32, lossy: Option<Lossy>) {
    let clear = 1usize << min_code_size;
    let limit = lossy.as_ref().map_or(0.0, |l| 9.0 * l.tolerance * l.tolerance);
    let mut stream = Vec::with_capacity(pixels.len() / 4 + 1024);
    let mut codes = Codes { out: &mut stream, pending: 0, bits: 0, size: min_code_size + 1 };
    let mut next = clear + 2;
    // Prefix and pixel in the upper 20 bits (never 0 together with the code), code in the lower 12.
    let mut table = vec![0u32; TABLE_SIZE];
    let mut children: Vec<Child> = Vec::new();
    if limit > 0.0 {
        children.resize_with(MAX_CODES, || Child { first: 0, next: 0, pixel: 0 });
    }

    codes.emit(clear);
    let (mut window_pixels, mut window_codes, mut best_rate) = (0usize, 0, 0f64);
    let mut error = [0f64; 3];
    let mut prefix = pixels[0] as usize;
    let mut run_start = 0;

    for i in 1..pixels.len() {
        let pixel = pixels[i] as usize;
        let key = prefix << 8 | pixel;
        let mut slot = (((key + 1) as u32).wrapping_mul(0x9e37_79b1) >> (32 - TABLE_BITS)) as usize;
        let found = loop {
            let entry = table[slot & (TABLE_SIZE - 1)];
            if entry == 0 {
                break 0;
            }
            if (entry >> 12) as usize == key {
                break (entry & 4095) as usize;
            }
            slot = (slot + 1) & (TABLE_SIZE - 1);
        };
        if found != 0 {
            prefix = found;
            continue;
        }

        if let Some(lossy) = lossy.as_ref().filter(|_| limit > 0.0) {
            let mut child = children[prefix].first as usize;
            if child != 0 {
                let [r, g, b, _] = lossy.wanted[i].to_le_bytes();
                let want = [r as f64 + error[0], g as f64 + error[1], b as f64 + error[2]];
                let mut best = limit + 1.0;
                let mut choice = 0;
                while child != 0 {
                    let entry = &children[child];
                    if entry.pixel as usize != lossy.transparent {
                        let to = lossy.palette[entry.pixel as usize];
                        let (dr, dg, db) = (want[0] - to[0] as f64, want[1] - to[1] as f64, want[2] - to[2] as f64);
                        let cost = 2.0 * dr * dr + 4.0 * dg * dg + 3.0 * db * db;
                        if cost < best {
                            best = cost;
                            choice = child;
                        }
                    }
                    child = entry.next as usize;
                }
                if choice != 0 {
                    let to = lossy.palette[children[choice].pixel as usize];
                    for c in 0..3 {
                        error[c] = (want[c] - to[c] as f64) * 0.6;
                    }
                    prefix = choice;
                    continue;
                }
            }
            error = [0.0; 3];
        }

        codes.emit(prefix);
        if next < MAX_CODES {
            table[slot & (TABLE_SIZE - 1)] = (key << 12 | next) as u32;
            if limit > 0.0 {
                children[next] = Child { first: 0, next: children[prefix].first, pixel: pixel as u8 };
                children[prefix].first = next as u16;
            }
            if next == 1 << codes.size {
                codes.size += 1;
            }
            next += 1;
            if next == MAX_CODES {
                (window_pixels, window_codes, best_rate) = (0, 0, 0.0);
            }
        } else {
            window_pixels += i - run_start;
            window_codes += 1;
            if window_codes == 256 {
                let rate = window_pixels as f64 / 256.0;
                best_rate = best_rate.max(rate);
                if rate < best_rate * 0.8 || rate < 3.0 {
                    codes.emit(clear);
                    table.fill(0);
                    for child in &mut children {
                        child.first = 0;
                    }
                    codes.size = min_code_size + 1;
                    next = clear + 2;
                }
                window_pixels = 0;
                window_codes = 0;
            }
        }
        prefix = pixel;
        run_start = i;
    }

    codes.emit(prefix);
    // The decoder has just added the entry for this code, which can widen the next one.
    if next < MAX_CODES && next == 1 << codes.size {
        codes.size += 1;
    }
    codes.emit(clear + 1);
    codes.finish();

    sink.reserve(stream.len() + stream.len() / 255 + 3);
    sink.push(min_code_size as u8);
    for block in stream.chunks(255) {
        sink.push(block.len() as u8);
        sink.extend_from_slice(block);
    }
    sink.push(0);
}
