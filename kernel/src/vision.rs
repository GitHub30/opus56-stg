//! Follows a patch of the picture, and measures how much moves. Twin of src/engine/reference/vision.ts.

use crate::Global;
use core::arch::wasm32::*;

#[derive(Clone, Copy)]
struct Grey<'a> {
    width: i32,
    height: i32,
    /// Readable for 16 bytes past its end.
    data: &'a [u8],
}

#[derive(Clone, Copy)]
struct Match {
    x: i32,
    y: i32,
    error: f64,
}

/// Keeps the first bytes of sixteen, as many as are read before its middle.
const KEEP: [u8; 32] = {
    let mut keep = [0u8; 32];
    let mut i = 0;
    while i < 16 {
        keep[i] = 255;
        i += 1;
    }
    keep
};

/// How far a row is outside of the range between two others, added up. May read, but not use, up to 15 bytes past their
/// ends.
#[inline(always)]
unsafe fn row_difference(row: *const u8, low: *const u8, high: *const u8, length: usize) -> u32 {
    let mut sums = u16x8_splat(0);
    let mut x = 0;
    unsafe {
        let distance = |x: usize| {
            let (value, low, high) = (v128_load(row.add(x).cast()), v128_load(low.add(x).cast()), v128_load(high.add(x).cast()));
            v128_or(u8x16_sub_sat(low, value), u8x16_sub_sat(value, high))
        };
        let mut total = 0;
        while x + 16 <= length {
            sums = u16x8_add(sums, u16x8_extadd_pairwise_u8x16(distance(x)));
            x += 16;
            // Sixteen-bit sums hold 128 of these.
            if x & 1023 == 0 {
                total += add_up(sums);
                sums = u16x8_splat(0);
            }
        }
        if x < length {
            let keep = v128_load(KEEP.as_ptr().add(16 - (length - x)).cast());
            sums = u16x8_add(sums, u16x8_extadd_pairwise_u8x16(v128_and(distance(x), keep)));
        }
        total + add_up(sums)
    }
}

/// The same for a row that something may be in front of. The second sum leaves out where the picture has not changed.
/// `length` is at most 2048.
#[inline(always)]
unsafe fn row_differences(row: *const u8, low: *const u8, high: *const u8, changed: *const u8, length: usize) -> [u32; 2] {
    let mut sums = [u16x8_splat(0); 2];
    let mut total = [0; 2];
    let mut x = 0;
    unsafe {
        while x < length {
            let value = v128_load(row.add(x).cast());
            let mut distance =
                v128_or(u8x16_sub_sat(v128_load(low.add(x).cast()), value), u8x16_sub_sat(value, v128_load(high.add(x).cast())));
            if length - x < 16 {
                distance = v128_and(distance, v128_load(KEEP.as_ptr().add(16 - (length - x)).cast()));
            }
            sums[0] = u16x8_add(sums[0], u16x8_extadd_pairwise_u8x16(distance));
            sums[1] = u16x8_add(sums[1], u16x8_extadd_pairwise_u8x16(u8x16_min(distance, v128_load(changed.add(x).cast()))));
            x += 16;
            if x & 1023 == 0 {
                total = [total[0] + add_up(sums[0]), total[1] + add_up(sums[1])];
                sums = [u16x8_splat(0); 2];
            }
        }
        [total[0] + add_up(sums[0]), total[1] + add_up(sums[1])]
    }
}

/// How much each pixel has changed, where small differences count as none and larger ones as much.
fn changes(image: Grey, then: Grey, out: &mut Vec<u8>) {
    out.clear();
    out.extend(image.data.iter().zip(then.data).map(|(&a, &b)| a.abs_diff(b).saturating_sub(3).saturating_mul(8)));
    out.resize(image.data.len() + 16, 0);
}

#[inline(always)]
fn add_up(sums: v128) -> u32 {
    let sums = u32x4_extadd_pairwise_u16x8(sums);
    let sums = i32x4_add(sums, i32x4_shuffle::<2, 3, 0, 1>(sums, sums));
    u32x4_extract_lane::<0>(i32x4_add(sums, i32x4_shuffle::<1, 0, 3, 2>(sums, sums)))
}

/// What is looked for.
struct Patch {
    width: i32,
    height: i32,
    /// The darkest and the brightest that each pixel may get when the patch moves by up to half a pixel. Thin lines and
    /// small letters look quite different then, more so than one row of a table from the next. Readable for 16 bytes past
    /// their ends.
    low: Vec<u8>,
    high: Vec<u8>,
    /// How much there is to recognise in any part of it: the distance of all pixels above and to the left from the
    /// average, one row and one column more than the patch has.
    detail: Vec<u32>,
}

fn prepare(patch: Grey, out: &mut Patch) {
    let (width, height) = (patch.width as usize, patch.height as usize);
    let count = width * height;
    (out.width, out.height) = (patch.width, patch.height);
    for plane in [&mut out.low, &mut out.high] {
        plane.clear();
        plane.extend_from_slice(&patch.data[..count]);
        plane.resize(count + 16, 0);
    }
    // Half a pixel further, each is a mixture with the next one.
    let mut mix = |i: usize, next: usize| {
        let sum = patch.data[i] as u32 + patch.data[next] as u32;
        out.low[i] = out.low[i].min((sum >> 1) as u8);
        out.high[i] = out.high[i].max(((sum + 1) >> 1) as u8);
    };
    for y in 0..height {
        for i in y * width..(y + 1) * width {
            if i > y * width {
                mix(i, i - 1);
                mix(i - 1, i);
            }
            if y > 0 {
                mix(i, i - width);
                mix(i - width, i);
            }
        }
    }
    let detail = &mut out.detail;
    let sum: u32 = patch.data[..count].iter().map(|&value| value as u32).sum();
    let mean = (sum + (count as u32 >> 1)) / (count as u32).max(1);
    detail.clear();
    detail.resize((width + 1) * (height + 1), 0);
    for y in 0..height {
        let mut row = 0;
        for x in 0..width {
            row += (patch.data[y * width + x] as u32).abs_diff(mean);
            detail[(y + 1) * (width + 1) + x + 1] = detail[y * (width + 1) + x + 1] + row;
        }
    }
}

/// Mean difference from the patch at (x, y), not counting what half a pixel can make. At least half of it must be inside
/// the image. What is outside counts for half of what there is to recognise in it. Otherwise the blank margin of a patch
/// would fit any blank edge.
#[inline(always)]
fn difference(image: Grey, patch: &Patch, x: i32, y: i32, limit: f64) -> f64 {
    let (left, right) = (0.max(-x), patch.width.min(image.width - x));
    let (top, bottom) = (0.max(-y), patch.height.min(image.height - y));
    let full = patch.width * patch.height;
    if right <= left || bottom <= top || (right - left) * (bottom - top) * 2 < full {
        return f64::INFINITY;
    }
    let line = patch.width + 1;
    let at = |row: i32, column: i32| patch.detail[(row * line + column) as usize];
    let inside = at(bottom, right) + at(top, left) - at(top, right) - at(bottom, left);
    let outside = (at(patch.height, patch.width) - inside) as f64 / 2.0;
    let most = limit * full as f64 - outside;
    let mut sum = 0;
    for row in top..bottom {
        let a = ((y + row) * image.width + x + left) as usize;
        let b = (row * patch.width + left) as usize;
        sum += unsafe {
            row_difference(
                image.data.as_ptr().add(a),
                patch.low.as_ptr().add(b),
                patch.high.as_ptr().add(b),
                (right - left) as usize,
            )
        };
        if sum as f64 > most {
            return f64::INFINITY;
        }
    }
    (sum as f64 + outside) / full as f64
}

fn halve(image: Grey, out: &mut Vec<u8>) {
    let (w, h) = (image.width as usize >> 1, image.height as usize >> 1);
    out.clear();
    out.resize(w * h + 16, 0);
    for y in 0..h {
        let above = &image.data[y * 2 * image.width as usize..][..w * 2];
        let below = &image.data[(y * 2 + 1) * image.width as usize..][..w * 2];
        for ((to, a), b) in out[y * w..][..w].iter_mut().zip(above.as_chunks::<2>().0).zip(below.as_chunks::<2>().0) {
            *to = ((a[0] as u32 + a[1] as u32 + b[0] as u32 + b[1] as u32 + 2) >> 2) as u8;
        }
    }
}

const CANDIDATES: usize = 8;
const DISTANCE_COST: f64 = 5.0;

struct Work {
    image: Vec<u8>,
    then: Vec<u8>,
    piece: Vec<u8>,
    small_piece: Vec<u8>,
    changed: Vec<u8>,
    small_changed: Vec<u8>,
    /// Of what is looked for, of the same at half size, and of the whole picture at half size.
    patches: [Patch; 3],
    tiles: [Vec<Tile>; 3],
    found: [f64; 4],
}
impl Patch {
    const fn new() -> Self {
        Self { width: 0, height: 0, low: Vec::new(), high: Vec::new(), detail: Vec::new() }
    }
}
static WORK: Global<Work> = Global::new(Work {
    image: Vec::new(),
    then: Vec::new(),
    piece: Vec::new(),
    small_piece: Vec::new(),
    changed: Vec::new(),
    small_changed: Vec::new(),
    patches: [const { Patch::new() }; 3],
    tiles: [const { Vec::new() }; 3],
    found: [0.0; 4],
});

unsafe fn grey<'a>(data: *const u8, width: i32, height: i32) -> Grey<'a> {
    Grey { width, height, data: unsafe { core::slice::from_raw_parts(data, (width * height) as usize) } }
}

/// The best places, none of them next to another one.
struct Candidates(Vec<Match>, usize);
impl Candidates {
    fn new(most: usize) -> Self {
        Self(Vec::with_capacity(most + 1), most)
    }
    /// What a new one has to stay below.
    #[inline(always)]
    fn worst(&self) -> f64 {
        if self.0.len() == self.1 { self.0[self.1 - 1].error } else { f64::INFINITY }
    }
    fn add(&mut self, x: i32, y: i32, error: f64) {
        if error >= self.worst() {
            return;
        }
        let found = Match { x, y, error };
        match self.0.iter_mut().find(|c| (c.x - x).abs() <= 1 && (c.y - y).abs() <= 1) {
            Some(close) if error < close.error => *close = found,
            Some(_) => return,
            None => self.0.push(found),
        }
        self.0.sort_by(|a, b| a.error.total_cmp(&b.error));
        self.0.truncate(self.1);
    }
}

/// Finds `patch` in `image`. Returns a pointer to x, y and the mean difference per pixel.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vision_find(
    image: *const u8,
    width: i32,
    height: i32,
    patch: *const u8,
    patch_width: i32,
    patch_height: i32,
    near_x: i32,
    near_y: i32,
) -> *const f64 {
    let (image, patch) = unsafe { (grey(image, width, height), grey(patch, patch_width, patch_height)) };
    let Work { image: small_image, small_piece, patches: [whole, small_patch, _], found, .. } = unsafe { WORK.get() };
    prepare(patch, whole);
    let mut best = Match { x: near_x, y: near_y, error: difference(image, whole, near_x, near_y, f64::INFINITY) };
    if best.error > 0.0 {
        halve(image, small_image);
        halve(patch, small_piece);
        prepare(Grey { width: patch_width >> 1, height: patch_height >> 1, data: small_piece }, small_patch);
        best = search(image, Grey { width: width >> 1, height: height >> 1, data: small_image }, whole, small_patch, best);
    }
    *found = [best.x as f64, best.y as f64, best.error, 0.0];
    found.as_ptr()
}

/// Searches the whole picture, first at half size and then around the best candidates.
fn search(image: Grey, small: Grey, patch: &Patch, small_patch: &Patch, near: Match) -> Match {
    let mut best = near;
    let mut best_cost = near.error;
    let diagonal = ((image.width * image.width + image.height * image.height) as f64).sqrt();
    let travel = |x: i32, y: i32| {
        let (dx, dy) = ((x - near.x) as f64, (y - near.y) as f64);
        ((dx * dx + dy * dy).sqrt() / diagonal) * DISTANCE_COST
    };
    // Anything farther than this costs more than staying.
    let reach =
        if best_cost < DISTANCE_COST { ((best_cost / DISTANCE_COST) * diagonal) as i32 + 1 } else { image.width + image.height };
    let span = |near: i32, small: i32, patch: i32| {
        (((near - reach) >> 1).max(-(patch >> 1)), ((near + reach) >> 1).min(small - (patch >> 1)))
    };
    let (x0, x1) = span(near.x, small.width, small_patch.width);
    let (y0, y1) = span(near.y, small.height, small_patch.height);

    let mut candidates = Candidates::new(CANDIDATES);
    for y in y0..=y1 {
        for x in x0..=x1 {
            let cost = travel(x * 2, y * 2);
            let worst = candidates.worst();
            if cost < worst {
                candidates.add(x, y, difference(small, small_patch, x, y, worst - cost) + cost);
            }
        }
    }
    for candidate in &candidates.0 {
        for y in candidate.y * 2 - 2..=candidate.y * 2 + 2 {
            for x in candidate.x * 2 - 2..=candidate.x * 2 + 2 {
                let error = difference(image, patch, x, y, best_cost);
                let cost = error + travel(x, y);
                if cost < best_cost {
                    best_cost = cost;
                    best = Match { x, y, error };
                }
            }
        }
    }
    best
}

/// A part of the surroundings.
#[derive(Clone, Copy)]
struct Tile {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    /// Mean difference up to which it is the same, and from which on it is something else.
    same: f64,
    other: f64,
    /// Share of all weights. The second one counts little but what is right next to the middle.
    weight: f64,
    close: f64,
}

/// How far around something its surroundings reach, and about how large the parts are in which they are compared.
const AROUND: (i32, i32) = (240, 72);
const TILE: (i32, i32) = (56, 30);
/// Pixels along the edges of the picture that do not count. Many recordings have a dark line there, which stays when
/// everything else moves. Has to be even.
const EDGE: i32 = 2;
/// Distances at which a part weighs half as much, and a quarter as much where only what is close counts.
const FAR: f64 = 90.0;
const CLOSE: f64 = 10.0;
/// Share of the detail by which something differs from itself after a fraction of a pixel, and by which one row of a table
/// differs from another.
const SAME: f64 = 0.07;
const OTHER: f64 = 0.2;
/// Differences of this size are left by the compression of the video.
const NOISE: f64 = 0.5;
/// What something counts that cannot be seen.
const UNKNOWN: f64 = 0.3;
/// Cost of a movement, half of it for one of 15 pixels. Between rows that all look the same, the nearest is right.
const SHIFT_COST: f64 = 0.1;
/// Cost of a movement that nothing else in the picture makes.
const ALONE_COST: f64 = 0.2;
/// Share that does not fit up to which no other directions are looked at, and from which on every place is.
const GOOD: f64 = 0.15;
const POOR: f64 = 0.35;
/// Movements that are looked at more closely, unless one is better than another by this much in the small picture.
const FEW: usize = 6;
const DOUBT: f64 = 0.1;
/// Share of the surroundings that has to be seen to say anything.
const ENOUGH: f64 = 0.15;

/// Splits a picture without its edges into tiles of about `size`. What is close to `middle` weighs more, and something
/// dark no more than small print.
fn split(picture: Grey, edge: i32, middle: [i32; 4], size: (i32, i32), tiles: &mut Vec<Tile>) {
    let (width, height) = (picture.width - edge * 2, picture.height - edge * 2);
    let (columns, rows) = (((width + size.0 / 2) / size.0).max(1), ((height + size.1 / 2) / size.1).max(1));
    tiles.clear();
    let mut total = [0.0; 2];
    for row in 0..rows {
        for column in 0..columns {
            let (left, right) = (edge + width * column / columns, edge + width * (column + 1) / columns);
            let (top, bottom) = (edge + height * row / rows, edge + height * (row + 1) / rows);
            let line = |y: i32| &picture.data[(y * picture.width + left) as usize..(y * picture.width + right) as usize];
            let count = ((right - left) * (bottom - top)).max(1) as f64;
            let mean = (top..bottom).map(|y| line(y).iter().map(|&v| v as u32).sum::<u32>()).sum::<u32>() as f64 / count;
            let detail =
                (top..bottom).map(|y| line(y).iter().map(|&v| (v as f64 - mean).abs()).sum::<f64>()).sum::<f64>() / count;
            let [x0, y0, x1, y1] = middle;
            let distance = ((left - x1).max(x0 - right).max(0) + (top - y1).max(y0 - bottom).max(0)) as f64;
            let matters = detail.clamp(1.0, 20.0) * count;
            let weight = matters / (1.0 + distance / FAR);
            let close = matters / ((1.0 + distance / CLOSE) * (1.0 + distance / CLOSE));
            total = [total[0] + weight, total[1] + close];
            tiles.push(Tile {
                left,
                top,
                right,
                bottom,
                same: detail * SAME + NOISE,
                other: detail * OTHER + NOISE * 2.0,
                weight,
                close,
            });
        }
    }
    for tile in tiles.iter_mut() {
        tile.weight /= total[0];
        tile.close /= total[1];
    }
    // Those that matter most come first, so that a wrong place is noticed early.
    tiles.sort_by(|a, b| b.weight.total_cmp(&a.weight));
}

/// Something made of tiles that is looked for in a picture.
#[derive(Clone, Copy)]
struct Puzzle<'a> {
    image: Grey<'a>,
    /// What has changed in the picture.
    changed: &'a [u8],
    patch: &'a Patch,
    tiles: &'a [Tile],
    /// Pixels along the edges of the picture that do not count.
    edge: i32,
}
impl Puzzle<'_> {
    /// How much of a tile is not there when the whole is at (x, y), from 0 to 1. What cannot be seen counts for `covered`
    /// when something that has not moved is there instead, and for `beyond` when it is beyond the edge.
    #[inline(always)]
    fn unfit(&self, tile: &Tile, x: i32, y: i32, covered: f64, beyond: f64) -> f64 {
        let Self { image, changed, patch, edge, .. } = self;
        let (left, right) = (tile.left.max(edge - x), tile.right.min(image.width - edge - x));
        let (top, bottom) = (tile.top.max(edge - y), tile.bottom.min(image.height - edge - y));
        if right <= left || bottom <= top {
            return beyond;
        }
        let mut differences = [0; 2];
        for row in top..bottom {
            let a = ((y + row) * image.width + x + left) as usize;
            let b = (row * patch.width + left) as usize;
            let more = unsafe {
                let (low, high) = (patch.low.as_ptr().add(b), patch.high.as_ptr().add(b));
                row_differences(image.data.as_ptr().add(a), low, high, changed.as_ptr().add(a), (right - left) as usize)
            };
            differences = [differences[0] + more[0], differences[1] + more[1]];
        }
        let count = ((right - left) * (bottom - top)) as f64;
        let inside = count / ((tile.right - tile.left) * (tile.bottom - tile.top)) as f64;
        let [all, open] = differences.map(|d| ((d as f64 / count - tile.same) / (tile.other - tile.same)).clamp(0.0, 1.0));
        (open + (all - open) * covered) * inside + beyond * (1.0 - inside)
    }

    /// Share of all tiles that is not there. Infinite once it is above the limit.
    fn misfit(&self, x: i32, y: i32, limit: f64) -> f64 {
        let mut sum = 0.0;
        for tile in self.tiles {
            sum += self.unfit(tile, x, y, UNKNOWN, UNKNOWN) * tile.weight;
            if sum > limit {
                return f64::INFINITY;
            }
        }
        sum
    }
}

/// Where the surroundings of a rectangle in `then` went. Part of them may have stayed, such as the bar at the top of a
/// page, or be hidden, so what counts is how many small parts fit. Returns a pointer to x, y, how much of what can be seen
/// is there, or 0 when next to nothing can be seen, and what speaks for having gone along with something that moved. To
/// that, `tends` is added.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vision_shift(
    image: *const u8,
    then: *const u8,
    width: i32,
    height: i32,
    box_x: i32,
    box_y: i32,
    box_width: i32,
    box_height: i32,
    near_x: i32,
    near_y: i32,
    tends: f64,
) -> *const f64 {
    let (image, then) = unsafe { (grey(image, width, height), grey(then, width, height)) };
    let Work { image: small_image, then: small_then, piece, small_piece, changed, small_changed, patches, tiles, found } =
        unsafe { WORK.get() };
    let [patch, small_patch, all_patch] = patches;
    let [tiles, small_tiles, all_tiles] = tiles;
    let edge = if width.min(height) < EDGE * 8 { 0 } else { EDGE };
    // When these are even, halving it puts the same pixels together as halving the whole picture does.
    let (left, top) = ((box_x - AROUND.0).max(edge) & !1, (box_y - AROUND.1).max(edge) & !1);
    let (right, bottom) = ((box_x + box_width + AROUND.0).min(width - edge), (box_y + box_height + AROUND.1).min(height - edge));
    piece.clear();
    for y in top..bottom {
        piece.extend_from_slice(&then.data[(y * width + left) as usize..(y * width + right) as usize]);
    }
    let around = Grey { width: right - left, height: bottom - top, data: piece };
    prepare(around, patch);
    split(around, 0, [box_x - left, box_y - top, box_x + box_width - left, box_y + box_height - top], TILE, tiles);
    changes(image, then, changed);
    let whole = Puzzle { image, changed, patch, tiles, edge };
    let near = (left + near_x, top + near_y);
    let distance = |x: i32, y: i32| {
        let (dx, dy) = ((x - near.0) as f64, (y - near.1) as f64);
        let way = (dx * dx + dy * dy).sqrt();
        way / (way + 15.0) * SHIFT_COST
    };

    let mut best = Match { x: near.0, y: near.1, error: whole.misfit(near.0, near.1, f64::INFINITY) };
    if best.error > 0.0 {
        halve(image, small_image);
        halve(then, small_then);
        halve(around, small_piece);
        let small = Grey { width: width >> 1, height: height >> 1, data: small_image };
        let before = Grey { data: small_then, ..small };
        changes(small, before, small_changed);
        let small_around = Grey { width: around.width >> 1, height: around.height >> 1, data: small_piece };
        prepare(small_around, small_patch);
        small_tiles.clear();
        small_tiles.extend(tiles.iter().map(|t| Tile {
            left: t.left >> 1,
            top: t.top >> 1,
            right: t.right >> 1,
            bottom: t.bottom >> 1,
            ..*t
        }));
        let part = Puzzle { image: small, changed: small_changed, patch: small_patch, tiles: small_tiles, edge: edge >> 1 };

        // Pages scroll up and down or sideways. Anything else moves by a little from one picture to the next.
        let mut candidates = Candidates::new(FEW);
        let (x0, y0) = (near.0 >> 1, near.1 >> 1);
        let mut consider = |x: i32, y: i32| {
            let cost = distance(x * 2, y * 2);
            let worst = candidates.worst();
            if cost < worst {
                candidates.add(x, y, part.misfit(x, y, worst - cost) + cost);
            }
            candidates.0[0].error
        };
        let mut least = consider(x0, y0);
        for i in 0..81 {
            least = consider(x0 + i % 9 - 4, y0 + i / 9 - 4);
        }
        let (w, h) = (small_around.width >> 1, small_around.height >> 1);
        for y in (-h..=small.height - h).filter(|y| (y - y0).abs() > 4) {
            least = consider(x0, y);
        }
        if least > GOOD {
            for x in (-w..=small.width - w).filter(|x| (x - x0).abs() > 4) {
                consider(x, y0);
            }
        }

        // What moves like the rest of the picture is more likely than what only looks alike.
        prepare(before, all_patch);
        split(before, part.edge, [0, 0, small.width, small.height], (TILE.0 >> 1, TILE.1 >> 1), all_tiles);
        let still = Puzzle { patch: all_patch, tiles: &[], ..part };
        let mut total = 0.0;
        for tile in all_tiles.iter_mut() {
            tile.weight *= still.unfit(tile, 0, 0, 1.0, 1.0);
            total += tile.weight;
        }
        let rest = Puzzle { tiles: all_tiles, ..still };
        let alone = |x: i32, y: i32| {
            if total > 0.0 { rest.misfit(x - (left >> 1), y - (top >> 1), f64::INFINITY) / total * ALONE_COST } else { 0.0 }
        };

        let mut best_cost = best.error + alone(x0, y0);
        let mut refine = |x0: i32, y0: i32, extra: f64| {
            for y in y0 - 2..=y0 + 2 {
                for x in x0 - 2..=x0 + 2 {
                    let error = whole.misfit(x, y, best_cost);
                    let cost = error + distance(x, y) + extra;
                    if cost < best_cost {
                        best_cost = cost;
                        best = Match { x, y, error };
                    }
                }
            }
            best.error
        };
        let few: Vec<(Match, f64)> = candidates.0.iter().map(|&place| (place, alone(place.x, place.y))).collect();
        let least = few.iter().fold(f64::INFINITY, |least, (place, extra)| least.min(place.error + extra));
        let mut error = f64::INFINITY;
        for (place, extra) in few.iter().filter(|(place, extra)| place.error + extra < least + DOUBT) {
            error = refine(place.x * 2, place.y * 2, *extra);
        }
        if error > POOR {
            let start = Match { x: near.0, y: near.1, error: difference(image, patch, near.0, near.1, f64::INFINITY) };
            let other = search(image, small, patch, small_patch, start);
            refine(other.x, other.y, alone(other.x >> 1, other.y >> 1));
        }
    }

    // Things that stay could be in front of anything that moves. So whether this moved at all is decided without that
    // excuse, and by what is right next to it: it stays when something else is scrolled or dragged beside it.
    let close = |x: i32, y: i32| tiles.iter().map(|tile| whole.unfit(tile, x, y, 1.0, UNKNOWN) * tile.close).sum::<f64>();
    let mut at = (best.x, best.y);
    let mut went = 0.0;
    if at != near {
        went = close(near.0, near.1) - close(at.0, at.1) - distance(at.0, at.1);
        if went + tends <= 0.0 {
            at = near;
        }
    }
    let sum = |unknown: f64| tiles.iter().map(|tile| whole.unfit(tile, at.0, at.1, unknown, unknown) * tile.weight).sum::<f64>();
    let (fits, differs) = (1.0 - sum(1.0), sum(0.0));
    *found = [(at.0 - left) as f64, (at.1 - top) as f64, if fits < ENOUGH { 0.0 } else { fits / (fits + differs) }, went];
    found.as_ptr()
}

/// Brightness of RGBA pixels.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vision_grey(rgba: *const u8, count: usize, out: *mut u8) {
    let weights = i16x8(77, 150, 29, 0, 77, 150, 29, 0);
    let mut i = 0;
    unsafe {
        while i < count {
            // Both buffers have room for a last group that is not full.
            let mut parts = [u32x4_splat(0); 4];
            for (k, part) in parts.iter_mut().enumerate() {
                let at = i + k * 4;
                let four = if at < count { v128_load(rgba.add(at * 4).cast()) } else { u32x4_splat(0) };
                let low = i32x4_dot_i16x8(u16x8_extend_low_u8x16(four), weights);
                let high = i32x4_dot_i16x8(u16x8_extend_high_u8x16(four), weights);
                *part = u32x4_shr(i32x4_add(i32x4_shuffle::<0, 2, 4, 6>(low, high), i32x4_shuffle::<1, 3, 5, 7>(low, high)), 8);
            }
            let bytes = u8x16_narrow_i16x8(i16x8_narrow_i32x4(parts[0], parts[1]), i16x8_narrow_i32x4(parts[2], parts[3]));
            v128_store(out.add(i).cast(), bytes);
            i += 16;
        }
    }
}

/// The strongest change in any tile of 8×8 pixels, as a sum over the tile.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vision_change(a: *const u8, b: *const u8, width: usize, height: usize) -> u32 {
    let mut most = 0;
    for y in 0..height / 8 {
        for x in 0..width / 8 {
            let mut sums = u16x8_splat(0);
            for row in 0..8 {
                let at = (y * 8 + row) * width + x * 8;
                unsafe {
                    let (a, b) = (v128_load64_zero(a.add(at).cast()), v128_load64_zero(b.add(at).cast()));
                    sums = u16x8_add(sums, u16x8_extadd_pairwise_u8x16(v128_or(u8x16_sub_sat(a, b), u8x16_sub_sat(b, a))));
                }
            }
            most = most.max(add_up(sums));
        }
    }
    most
}
