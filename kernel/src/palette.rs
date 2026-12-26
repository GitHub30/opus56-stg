//! Colour reduction. Twin of src/engine/reference/palette.ts, where the method is explained.

use crate::{Global, cost};
use core::arch::wasm32::*;

const BINS: usize = 1 << 21;
const LEVEL: i32 = 8;
const WEIGHT_POWER: f64 = 0.65;
const PASSES: usize = 5;
/// Cost of 2.5 levels in every channel.
const CLOSE: i32 = 9 * 20 * 20;
const PATTERN: f32 = 0.12;
const PATTERN_FLOOR: f64 = 0.0035;
/// With fewer colours than this per entry, comparing with every entry is quicker than sorting them first.
const SORT_ABOVE: usize = 6;

#[rustfmt::skip]
const BAYER: [u8; 64] = {
    let mut m = [0u8; 64];
    let mut i = 0;
    while i < 64 {
        let (x, y) = (i & 7, i >> 3);
        let mut bit = 0;
        while bit < 3 {
            let (xb, yb) = ((x >> bit) & 1, (y >> bit) & 1);
            m[i] |= (((xb ^ yb) << (2 * (2 - bit) + 1)) | (yb << (2 * (2 - bit)))) as u8;
            bit += 1;
        }
        i += 1;
    }
    m
};

#[inline(always)]
const fn bin_of(color: u32) -> usize {
    (((color & 0xfe) << 13) | ((color >> 2) & 0x3f80) | (color >> 17)) as usize
}

/// Red and green, and blue on its own, as pairs of 16-bit numbers. That is what the SIMD multiply-add takes.
#[inline(always)]
const fn pairs(r: i32, g: i32, b: i32) -> (i32, i32) {
    ((r & 0xffff) | (g << 16), b & 0xffff)
}

/// Four entries with their distances from the one whose list this is.
#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Block {
    /// A quarter of the squared distance in the upper 24 bits, the entry's number in the lower 8.
    words: [u32; 4],
    rg: [i32; 4],
    b: [i32; 4],
}

/// Colours to choose from. Each knows the others from near to far.
struct Choices {
    at: Vec<[i32; 3]>,
    blocks: Vec<Block>,
    /// Which lists have been sorted.
    ready: [bool; 256],
}

/// Lanes that hold the smallest of four values, and that value.
#[inline(always)]
fn least_lane(costs: v128) -> (i32, u32) {
    let pairwise = i32x4_min(costs, i32x4_shuffle::<2, 3, 0, 1>(costs, costs));
    let least = i32x4_min(pairwise, i32x4_shuffle::<1, 0, 3, 2>(pairwise, pairwise));
    (i32x4_extract_lane::<0>(least), i32x4_bitmask(i32x4_eq(costs, least)) as u32)
}

#[inline(always)]
fn lowest_id(words: &[u32; 4], mut lanes: u32) -> (u32, usize) {
    let mut best = (256, 0);
    while lanes != 0 {
        let lane = lanes.trailing_zeros() as usize;
        lanes &= lanes - 1;
        let id = words[lane] & 255;
        if id < best.0 {
            best = (id, lane);
        }
    }
    best
}

impl Choices {
    const fn new() -> Self {
        Self { at: Vec::new(), blocks: Vec::new(), ready: [false; 256] }
    }

    fn set(&mut self, at: impl Iterator<Item = [i32; 3]>) {
        self.at.clear();
        self.at.extend(at);
        self.ready = [false; 256];
        let stride = self.at.len().div_ceil(4);
        self.blocks.clear();
        self.blocks.resize(self.at.len() * stride, Block { words: [0; 4], rg: [0; 4], b: [0; 4] });
    }

    fn stride(&self) -> usize {
        self.at.len().div_ceil(4)
    }

    #[inline(always)]
    fn around(&mut self, index: usize) -> &[Block] {
        if !self.ready[index] {
            self.sort(index);
        }
        let stride = self.stride();
        &self.blocks[index * stride..][..stride]
    }

    #[cold]
    fn sort(&mut self, index: usize) {
        self.ready[index] = true;
        let [r, g, b] = self.at[index];
        let mut words = [0u32; 256];
        let words = &mut words[..self.at.len()];
        for (i, (word, to)) in words.iter_mut().zip(&self.at).enumerate() {
            *word = ((cost(to[0] - r, to[1] - g, to[2] - b) as u32 >> 2) << 8) | i as u32;
        }
        words.sort_unstable();
        let stride = self.stride();
        for (block, group) in self.blocks[index * stride..][..stride].iter_mut().zip(words.chunks(4)) {
            for lane in 0..4 {
                // The last block is filled up with its first entry, which changes nothing.
                let word = *group.get(lane).unwrap_or(&group[0]);
                let [r, g, b] = self.at[(word & 255) as usize];
                block.words[lane] = word;
                (block.rg[lane], block.b[lane]) = pairs(r, g, b);
            }
        }
    }

    /// The first of the nearest entries, and its distance.
    #[inline(always)]
    fn nearest(&mut self, color: [i32; 3], guess: usize) -> (usize, i32) {
        let to = self.at[guess];
        let from = cost(color[0] - to[0], color[1] - to[1], color[2] - to[2]);
        let mut least = from;
        let mut index = guess as u32;
        if from == 0 && guess == 0 {
            return (0, 0);
        }
        let (rg, b) = pairs(color[0], color[1], color[2]);
        let (rg, b) = (i32x4_splat(rg), i32x4_splat(b));
        let (wrg, wb) = (i16x8(2, 4, 2, 4, 2, 4, 2, 4), i16x8(3, 0, 3, 0, 3, 0, 3, 0));
        for block in self.around(guess) {
            if (block.words[0] >> 8) * 2 > (from + least) as u32 {
                break;
            }
            let costs = unsafe {
                let drg = i16x8_sub(rg, v128_load(block.rg.as_ptr().cast()));
                let db = i16x8_sub(b, v128_load(block.b.as_ptr().cast()));
                i32x4_add(i32x4_dot_i16x8(drg, i16x8_mul(drg, wrg)), i32x4_dot_i16x8(db, i16x8_mul(db, wb)))
            };
            let (smallest, lanes) = least_lane(costs);
            if smallest <= least {
                let (id, _) = lowest_id(&block.words, lanes);
                if smallest < least || id < index {
                    index = id;
                }
                least = smallest;
            }
        }
        (index as usize, least)
    }

    /// The same without sorting anything.
    #[inline(always)]
    fn nearest_of_all(&self, color: [i32; 3], all: &[Block]) -> (usize, i32) {
        let (rg, b) = pairs(color[0], color[1], color[2]);
        let (rg, b) = (i32x4_splat(rg), i32x4_splat(b));
        let (wrg, wb) = (i16x8(2, 4, 2, 4, 2, 4, 2, 4), i16x8(3, 0, 3, 0, 3, 0, 3, 0));
        let mut least = i32x4_splat(i32::MAX);
        let mut ids = u32x4_splat(0);
        for block in all {
            unsafe {
                let drg = i16x8_sub(rg, v128_load(block.rg.as_ptr().cast()));
                let db = i16x8_sub(b, v128_load(block.b.as_ptr().cast()));
                let costs = i32x4_add(i32x4_dot_i16x8(drg, i16x8_mul(drg, wrg)), i32x4_dot_i16x8(db, i16x8_mul(db, wb)));
                // Numbers only grow within a lane, so the first of equals stays.
                let better = i32x4_lt(costs, least);
                least = v128_bitselect(costs, least, better);
                ids = v128_bitselect(v128_load(block.words.as_ptr().cast()), ids, better);
            }
        }
        let (smallest, lanes) = least_lane(least);
        let mut numbers = [0u32; 4];
        unsafe { v128_store(numbers.as_mut_ptr().cast(), ids) };
        (lowest_id(&numbers, lanes).0 as usize, smallest)
    }

    /// Every entry in order.
    fn all(&self) -> Vec<Block> {
        let block = |start: usize| {
            let mut block = Block { words: [0; 4], rg: [0; 4], b: [0; 4] };
            for lane in 0..4 {
                let i = if start + lane < self.at.len() { start + lane } else { start };
                let [r, g, b] = self.at[i];
                block.words[lane] = i as u32;
                (block.rg[lane], block.b[lane]) = pairs(r, g, b);
            }
            block
        };
        (0..self.at.len()).step_by(4).map(block).collect()
    }

    /// Works out how to show the colour in the middle of a bin: entry, partner to mix in (<< 8), and its share (<< 16).
    #[inline(always)]
    fn solve(&mut self, bin: usize, guess: usize) -> u32 {
        let middle = |level: usize| level as i32 * 2 * LEVEL + LEVEL / 2;
        let color = [middle(bin >> 14), middle(bin >> 7 & 127), middle(bin & 127)];
        let (index, distance) = self.nearest(color, guess);
        if distance <= CLOSE { index as u32 } else { self.mix(color, index, distance) }
    }

    fn mix(&mut self, color: [i32; 3], index: usize, distance: i32) -> u32 {
        let from = self.at[index];
        let (rg0, b0) = pairs(from[0], from[1], from[2]);
        let (rg0, b0) = (i32x4_splat(rg0), i32x4_splat(b0));
        let (erg, eb) = pairs(color[0] - from[0], color[1] - from[1], color[2] - from[2]);
        let (erg, eb) = (i32x4_splat(erg), i32x4_splat(eb));
        let (wrg, wb) = (i16x8(2, 4, 2, 4, 2, 4, 2, 4), i16x8(3, 0, 3, 0, 3, 0, 3, 0));
        let whole = distance as f32;
        let mut least = whole;
        let mut partner = 0;
        let mut mix = 0f32;
        for block in self.around(index) {
            if (block.words[0] >> 8) as f64 * 4.0 * distance as f64 * PATTERN_FLOOR > least as f64 * least as f64 {
                break;
            }
            let (totals, shares) = unsafe {
                let drg = i16x8_sub(v128_load(block.rg.as_ptr().cast()), rg0);
                let db = i16x8_sub(v128_load(block.b.as_ptr().cast()), b0);
                let (weighted_rg, weighted_b) = (i16x8_mul(drg, wrg), i16x8_mul(db, wb));
                let dot = i32x4_add(i32x4_dot_i16x8(erg, weighted_rg), i32x4_dot_i16x8(eb, weighted_b));
                let span = f32x4_convert_i32x4(i32x4_add(i32x4_dot_i16x8(drg, weighted_rg), i32x4_dot_i16x8(db, weighted_b)));
                let along = f32x4_convert_i32x4(dot);
                let t = f32x4_pmin(f32x4_splat(0.5), f32x4_div(along, span));
                let reach = f32x4_mul(t, span);
                let gain = f32x4_mul(t, f32x4_sub(f32x4_add(along, along), reach));
                let pattern = f32x4_mul(f32x4_mul(reach, f32x4_sub(f32x4_splat(1.0), t)), f32x4_splat(PATTERN));
                let total = f32x4_add(f32x4_sub(f32x4_splat(whole), gain), pattern);
                (v128_bitselect(total, f32x4_splat(f32::INFINITY), i32x4_gt(dot, i32x4_splat(0))), t)
            };
            let pairwise = f32x4_pmin(totals, i32x4_shuffle::<2, 3, 0, 1>(totals, totals));
            let smallest = f32x4_pmin(pairwise, i32x4_shuffle::<1, 0, 3, 2>(pairwise, pairwise));
            let lanes = i32x4_bitmask(f32x4_eq(totals, smallest)) as u32;
            let smallest = f32x4_extract_lane::<0>(smallest);
            if smallest < least || (smallest == least && mix > 0.0) {
                let (id, lane) = lowest_id(&block.words, lanes);
                if smallest < least || id < partner {
                    let mut t = [0f32; 4];
                    unsafe { v128_store(t.as_mut_ptr().cast(), shares) };
                    partner = id;
                    mix = t[lane];
                }
                least = smallest;
            }
        }
        index as u32 | partner << 8 | ((mix * 64.0 + 0.5) as u32) << 16
    }
}

/// Colours that have an entry of their own.
struct Exact {
    /// Colour and entry, or a colour that cannot occur.
    slots: [(u32, u8); 1024],
}
const NOBODY: u32 = u32::MAX;

impl Exact {
    const EMPTY: Self = Self { slots: [(NOBODY, 0); 1024] };

    #[inline(always)]
    fn find(&self, color: u32) -> (usize, bool) {
        let mut slot = (color.wrapping_mul(0x9e37_79b1) >> 22) as usize;
        loop {
            let (known, _) = self.slots[slot];
            if known == color {
                return (slot, true);
            }
            if known == NOBODY {
                return (slot, false);
            }
            slot = (slot + 1) & 1023;
        }
    }
}

/// How to show one colour. A share above 0 puts the partner where the dither pattern is below it.
#[derive(Clone, Copy)]
struct Shown {
    index: u8,
    partner: u8,
    share: u8,
}

pub struct Palette {
    pub rgb: Vec<[u8; 3]>,
    choices: Choices,
    exact: Option<Exact>,
}

impl Palette {
    const fn new() -> Self {
        Self { rgb: Vec::new(), choices: Choices::new(), exact: None }
    }

    fn set(&mut self, rgb: Vec<[u8; 3]>, exact: bool) {
        self.choices.set(rgb.iter().map(|c| c.map(|v| v as i32 * LEVEL)));
        self.exact = exact.then(|| {
            let mut table = Exact::EMPTY;
            for (i, &[r, g, b]) in rgb.iter().enumerate() {
                let color = u32::from_le_bytes([r, g, b, 0]);
                let (slot, _) = table.find(color);
                table.slots[slot] = (color, i as u8);
            }
            table
        });
        self.rgb = rgb;
    }

    fn cost_of(&self, color: u32, index: usize) -> i32 {
        let [r, g, b, _] = color.to_le_bytes();
        let to = self.rgb[index];
        cost(r as i32 - to[0] as i32, g as i32 - to[1] as i32, b as i32 - to[2] as i32)
    }
}

/// An entry per bin in use, in order of appearance.
#[derive(Clone, Copy)]
struct Bin {
    bin: u32,
    count: u32,
    /// How many of the colours have the lowest bit set, per channel. The upper bits are the same for the whole bin.
    odd: [u32; 3],
    /// The most common exact colour, if there is one that common.
    vote: u32,
    votes: u32,
}

/// What is needed to sort colours into groups, sixteen bytes that move together.
#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct Point {
    /// Means in eighths of a level.
    at: [i16; 4],
    weight: u32,
    /// Which bin.
    id: u32,
}

struct Cluster {
    from: usize,
    to: usize,
    score: f64,
    axis: usize,
    pivot: f64,
    mean: [f64; 3],
}

fn measure(points: &[Point], from: usize, to: usize) -> Cluster {
    let mut weight = 0u64;
    let mut sums = [u64x2_splat(0); 2];
    let mut squares = [u64x2_splat(0); 2];
    for point in &points[from..to] {
        weight += point.weight as u64;
        unsafe {
            let at = u32x4_load_extend_u16x4(point.at.as_ptr().cast());
            let weighted = i32x4_mul(at, u32x4_splat(point.weight));
            sums[0] = i64x2_add(sums[0], u64x2_extend_low_u32x4(weighted));
            sums[1] = i64x2_add(sums[1], u64x2_extend_high_u32x4(weighted));
            squares[0] = i64x2_add(squares[0], u64x2_extmul_low_u32x4(at, weighted));
            squares[1] = i64x2_add(squares[1], u64x2_extmul_high_u32x4(at, weighted));
        }
    }
    let three = |v: [v128; 2]| {
        [u64x2_extract_lane::<0>(v[0]), u64x2_extract_lane::<1>(v[0]), u64x2_extract_lane::<0>(v[1])].map(|v| v as f64)
    };
    let (sums, squares) = (three(sums), three(squares));
    let weight = weight as f64;
    let mut mean = [0.0; 3];
    let (mut axis, mut widest, mut total) = (0, -1.0, 0.0);
    for c in 0..3 {
        mean[c] = sums[c] / weight;
        let spread = squares[c] / weight - mean[c] * mean[c];
        let variance = (if spread > 0.0 { spread } else { 0.0 }) * [2.0, 4.0, 3.0][c];
        total += variance;
        if variance > widest {
            widest = variance;
            axis = c;
        }
    }
    Cluster { from, to, score: if to - from > 1 { total * weight } else { 0.0 }, axis, pivot: mean[axis], mean }
}

/// The shared palette with its answers, and what is needed to make a palette for a single frame. The two tables have an
/// entry for each of the two million bins.
struct State {
    shared: Palette,
    /// Known answers for the shared palette, with the topmost bit set.
    shared_answers: Vec<u32>,
    local: Palette,
    /// While pooling: position of each bin's entry, plus one. Then the answers. All zero in between.
    slots: Vec<u32>,
    bins: Vec<Bin>,
    points: Vec<Point>,
    owner: Vec<u8>,
}

static STATE: Global<State> = Global::new(State {
    shared: Palette::new(),
    shared_answers: Vec::new(),
    local: Palette::new(),
    slots: Vec::new(),
    bins: Vec::new(),
    points: Vec::new(),
    owner: Vec::new(),
});
const KNOWN: u32 = 1 << 31;

/// The visible pixels of a rectangle.
#[derive(Clone, Copy)]
pub struct Pixels<'a> {
    pub colors: &'a [u32],
    pub mask: Option<&'a [u8]>,
    pub width: usize,
}

impl Pixels<'_> {
    /// Calls `visit` with each colour, where it starts and how often it repeats. Runs end where a mask has a hole.
    #[inline(always)]
    fn runs(&self, mut visit: impl FnMut(u32, usize, usize) -> bool) -> bool {
        let count = self.colors.len();
        let mut i = 0;
        while i < count {
            if let Some(mask) = self.mask
                && mask[i] == 0
            {
                i += 1;
                while i + 16 <= count && !v128_any_true(unsafe { v128_load(mask.as_ptr().add(i).cast()) }) {
                    i += 16;
                }
                continue;
            }
            let color = self.colors[i];
            let start = i;
            i += 1;
            match self.mask {
                None => {
                    let same = u32x4_splat(color);
                    while i + 4 <= count
                        && i32x4_all_true(i32x4_eq(unsafe { v128_load(self.colors.as_ptr().add(i).cast()) }, same))
                    {
                        i += 4;
                    }
                    while i < count && self.colors[i] == color {
                        i += 1;
                    }
                }
                Some(mask) => {
                    while i < count && mask[i] != 0 && self.colors[i] == color {
                        i += 1;
                    }
                }
            }
            if !visit(color & 0xff_ffff, start, i - start) {
                return false;
            }
        }
        true
    }
}

impl State {
    /// Up to `max` distinct colours in order of appearance, or nothing when there are more.
    fn distinct(pixels: Pixels, max: usize) -> Option<Vec<[u8; 3]>> {
        let mut seen = Exact::EMPTY;
        let mut rgb = Vec::with_capacity(256);
        let few = pixels.runs(|color, _, _| {
            let (slot, known) = seen.find(color);
            if !known {
                if rgb.len() == max {
                    return false;
                }
                seen.slots[slot].0 = color;
                let [r, g, b, _] = color.to_le_bytes();
                rgb.push([r, g, b]);
            }
            true
        });
        if rgb.is_empty() {
            rgb.push([0; 3]);
        }
        few.then_some(rgb)
    }

    fn pool(&mut self, pixels: Pixels) {
        self.slots.resize(BINS, 0);
        self.bins.clear();
        let (slots, bins) = (&mut self.slots, &mut self.bins);
        pixels.runs(|color, _, length| {
            let length = length as u32;
            let bin = bin_of(color);
            let slot = &mut slots[bin];
            if *slot == 0 {
                bins.push(Bin { bin: bin as u32, count: 0, odd: [0; 3], vote: 0, votes: 0 });
                *slot = bins.len() as u32;
            }
            let entry = &mut bins[*slot as usize - 1];
            entry.count += length;
            entry.odd[0] += (color & 1) * length;
            entry.odd[1] += (color >> 8 & 1) * length;
            entry.odd[2] += (color >> 16 & 1) * length;
            // Majority vote: a different colour takes a vote away, and takes over once there is none left.
            if entry.vote == color && entry.votes > 0 {
                entry.votes += length;
            } else if length <= entry.votes {
                entry.votes -= length;
            } else {
                entry.vote = color;
                entry.votes = length - entry.votes;
            }
            true
        });
        self.points.clear();
        self.points.extend(self.bins.iter().enumerate().map(|(id, bin)| {
            let n = bin.count as u64;
            let mean = |level: u32, odd: u32| {
                let sum = level as u64 * 2 * n + odd as u64;
                ((2 * LEVEL as u64 * sum + n) / (2 * n)) as i16
            };
            Point {
                at: [mean(bin.bin >> 14, bin.odd[0]), mean(bin.bin >> 7 & 127, bin.odd[1]), mean(bin.bin & 127, bin.odd[2]), 0],
                weight: (16.0 * (n as f64).powf(WEIGHT_POWER) + 0.5) as u32,
                id: id as u32,
            }
        }));
    }

    /// Cuts the colours into at most `max` groups, always the one that varies most, and returns their centres.
    fn split(&mut self, max: usize) -> Vec<[i32; 3]> {
        let points = &mut self.points[..];
        let mut clusters = Vec::with_capacity(max);
        clusters.push(measure(points, 0, points.len()));
        while clusters.len() < max {
            let mut pick = 0;
            for i in 1..clusters.len() {
                if clusters[i].score > clusters[pick].score {
                    pick = i;
                }
            }
            let Cluster { from, to, axis, pivot, score, .. } = clusters[pick];
            if score <= 0.0 {
                break;
            }
            let pivot = pivot as i16;
            let (mut lo, mut hi) = (from, to);
            while lo < hi {
                if points[lo].at[axis] <= pivot {
                    lo += 1;
                } else {
                    hi -= 1;
                    points.swap(lo, hi);
                }
            }
            if lo == from || lo == to {
                clusters[pick].score = 0.0;
                continue;
            }
            clusters[pick] = measure(points, from, lo);
            clusters.push(measure(points, lo, to));
        }
        self.owner.clear();
        self.owner.resize(points.len(), 0);
        for (c, cluster) in clusters.iter().enumerate() {
            self.owner[cluster.from..cluster.to].fill(c as u8);
        }
        clusters.iter().map(|c| c.mean.map(|v| (v + 0.5) as i32)).collect()
    }

    fn build(&mut self, pixels: Pixels, max: usize) -> (Vec<[u8; 3]>, bool) {
        if let Some(few) = Self::distinct(pixels, max) {
            return (few, true);
        }
        self.pool(pixels);
        let mut centers = self.split(max);
        let k = centers.len();
        let choices = &mut self.local.choices;
        let sorting = self.points.len() > k * SORT_ABOVE;
        let mut total = vec![[0u64; 4]; k];
        for pass in 0.. {
            choices.set(centers.iter().copied());
            let all = if sorting { Vec::new() } else { choices.all() };
            total.fill([0; 4]);
            let mut moved = false;
            for (point, owner) in self.points.iter().zip(&mut self.owner) {
                let at = [point.at[0] as i32, point.at[1] as i32, point.at[2] as i32];
                let (c, _) = if sorting { choices.nearest(at, *owner as usize) } else { choices.nearest_of_all(at, &all) };
                moved |= *owner != c as u8;
                *owner = c as u8;
                let weight = point.weight as u64;
                let sums = &mut total[c];
                sums[0] += at[0] as u64 * weight;
                sums[1] += at[1] as u64 * weight;
                sums[2] += at[2] as u64 * weight;
                sums[3] += weight;
            }
            if pass == PASSES || (pass > 0 && !moved) {
                break;
            }
            for (center, sums) in centers.iter_mut().zip(&total) {
                if sums[3] > 0 {
                    for j in 0..3 {
                        center[j] = (sums[j] as f64 / sums[3] as f64 + 0.5) as i32;
                    }
                }
            }
        }

        // A colour that dominates its group is worth showing exactly.
        let mut heaviest: Vec<Option<&Point>> = vec![None; k];
        for (point, &c) in self.points.iter().zip(&self.owner) {
            let bin = &self.bins[point.id as usize];
            if bin.votes as u64 * 10 <= bin.count as u64 * 3 {
                continue;
            }
            let top = &mut heaviest[c as usize];
            if top.is_none_or(|t| point.weight > t.weight || (point.weight == t.weight && point.id < t.id)) {
                *top = Some(point);
            }
        }
        let rgb = (0..k).map(|c| match heaviest[c] {
            Some(top) if top.weight as u64 * 20 > total[c][3] * 7 => {
                let [r, g, b, _] = self.bins[top.id as usize].vote.to_le_bytes();
                [r, g, b]
            }
            _ => centers[c].map(|v| ((v + LEVEL / 2) >> 3).min(255) as u8),
        });
        (rgb.collect(), false)
    }

    /// The answer for a colour under the shared palette.
    #[inline(always)]
    fn shared_answer(&mut self, color: u32, guess: &mut usize) -> u32 {
        let bin = bin_of(color);
        let known = self.shared_answers[bin];
        if known != 0 {
            return known & !KNOWN;
        }
        let solved = self.shared.choices.solve(bin, *guess);
        *guess = (solved & 255) as usize;
        self.shared_answers[bin] = solved | KNOWN;
        solved
    }

    /// Whether the shared palette can show a sample of the pixels within a mean and a largest error, in levels.
    fn fits(&mut self, pixels: Pixels, step: usize, mean: f64, worst: f64) -> bool {
        let most = 9.0 * worst * worst;
        let (mut sum, mut n, mut guess) = (0u64, 0u64, 0);
        let (mut last_color, mut last) = (NOBODY, 0);
        for i in (0..pixels.colors.len()).step_by(step) {
            if pixels.mask.is_some_and(|mask| mask[i] == 0) {
                continue;
            }
            let color = pixels.colors[i] & 0xff_ffff;
            if color != last_color {
                last_color = color;
                let index = self.shared_answer(color, &mut guess) & 255;
                last = self.shared.cost_of(color, index as usize);
                if last as f64 > most {
                    return false;
                }
            }
            sum += last as u64;
            n += 1;
        }
        sum as f64 <= 9.0 * mean * mean * n as f64
    }

    /// Maps colours to entries, with the dither pattern fixed to the screen.
    #[allow(clippy::too_many_arguments)]
    fn map(&mut self, pixels: Pixels, x0: usize, y0: usize, dither: f64, local: bool, transparent: u8, out: &mut Vec<u8>) {
        out.clear();
        out.resize(pixels.colors.len() + 8, transparent);
        let width = pixels.width;
        let mut guess = 0;
        let (mut last_color, mut last) = (NOBODY, Shown { index: 0, partner: 0, share: 0 });
        pixels.runs(|color, start, length| {
            if color != last_color {
                last_color = color;
                let palette = if local { &self.local } else { &self.shared };
                let known = palette.exact.as_ref().map_or((0, false), |exact| exact.find(color));
                last = if known.1 {
                    Shown { index: palette.exact.as_ref().unwrap().slots[known.0].1, partner: 0, share: 0 }
                } else {
                    let answer = if local { self.slots[bin_of(color)] } else { self.shared_answer(color, &mut guess) };
                    // The pattern holds whole numbers, so rounding the share up compares the same.
                    let share = (answer >> 16 & 63) as f64 * dither;
                    let whole = share as u8;
                    Shown { index: answer as u8, partner: (answer >> 8) as u8, share: whole + (share > whole as f64) as u8 }
                };
            }
            if last.share == 0 {
                out[start..start + length].fill(last.index);
                return true;
            }
            let (mut x, mut y) = (start % width, start / width);
            for entry in &mut out[start..start + length] {
                let pattern = BAYER[((y + y0) & 7) << 3 | ((x + x0) & 7)];
                *entry = if pattern < last.share { last.partner } else { last.index };
                x += 1;
                if x == width {
                    x = 0;
                    y += 1;
                }
            }
            true
        });
        out.truncate(pixels.colors.len());
    }

    /// Answers every bin in use for the local palette. `slots` then holds answers instead of positions.
    fn answer_bins(&mut self) {
        for (point, &owner) in self.points.iter().zip(&self.owner) {
            let bin = self.bins[point.id as usize].bin as usize;
            self.slots[bin] = self.local.choices.solve(bin, owner as usize);
        }
    }

    fn clear_slots(&mut self) {
        for bin in self.bins.drain(..) {
            self.slots[bin.bin as usize] = 0;
        }
    }
}

/// Makes a palette without using it. Also tells whether every colour has its own entry.
pub fn reduce(pixels: Pixels, max: usize) -> (Vec<[u8; 3]>, bool) {
    let state = unsafe { STATE.get() };
    let result = state.build(pixels, max);
    state.clear_slots();
    result
}

pub fn share(rgb: Vec<[u8; 3]>, exact: bool) {
    let state = unsafe { STATE.get() };
    state.shared_answers.clear();
    state.shared_answers.resize(BINS, 0);
    state.shared.set(rgb, exact);
}

pub fn shared_fits(pixels: Pixels, step: usize, mean: f64, worst: f64) -> bool {
    let state = unsafe { STATE.get() };
    !state.shared.rgb.is_empty() && state.fits(pixels, step, mean, worst)
}

pub fn map_shared(pixels: Pixels, x0: usize, y0: usize, dither: f64, transparent: u8, out: &mut Vec<u8>) {
    unsafe { STATE.get() }.map(pixels, x0, y0, dither, false, transparent, out);
}

pub fn shared_colors() -> &'static [[u8; 3]] {
    &unsafe { STATE.get() }.shared.rgb
}

/// Makes a palette for these pixels alone and maps them to it. The entry after the last one stands for a hole.
pub fn map_local(pixels: Pixels, max: usize, x0: usize, y0: usize, dither: f64, out: &mut Vec<u8>) -> &'static [[u8; 3]] {
    let state = unsafe { STATE.get() };
    let (rgb, exact) = state.build(pixels, max);
    let transparent = rgb.len() as u8;
    state.local.set(rgb, exact);
    if !exact {
        state.answer_bins();
    }
    state.map(pixels, x0, y0, dither, true, transparent, out);
    state.clear_slots();
    &state.local.rgb
}
