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

/// Sum of absolute differences of two rows. May read, but not use, up to 15 bytes past their ends.
#[inline(always)]
unsafe fn row_difference(a: *const u8, b: *const u8, length: usize) -> u32 {
    const KEEP: [u8; 32] = {
        let mut keep = [0u8; 32];
        let mut i = 0;
        while i < 16 {
            keep[i] = 255;
            i += 1;
        }
        keep
    };
    let mut sums = u16x8_splat(0);
    let mut x = 0;
    unsafe {
        let distance = |x: usize| {
            let (a, b) = (v128_load(a.add(x).cast()), v128_load(b.add(x).cast()));
            v128_or(u8x16_sub_sat(a, b), u8x16_sub_sat(b, a))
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

#[inline(always)]
fn add_up(sums: v128) -> u32 {
    let sums = u32x4_extadd_pairwise_u16x8(sums);
    let sums = i32x4_add(sums, i32x4_shuffle::<2, 3, 0, 1>(sums, sums));
    u32x4_extract_lane::<0>(i32x4_add(sums, i32x4_shuffle::<1, 0, 3, 2>(sums, sums)))
}

/// How much there is to recognise in any part of a patch: the distance of all pixels above and to the left from the
/// average, one row and one column more than the patch has.
fn prepare(patch: Grey, detail: &mut Vec<u32>) {
    let (width, height) = (patch.width as usize, patch.height as usize);
    let count = width * height;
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

/// Mean absolute difference with the patch at (x, y). At least half of it must be inside the image. What is outside
/// counts for half of what there is to recognise in it. Otherwise the blank margin of a patch would fit any blank edge.
#[inline(always)]
fn difference(image: Grey, patch: Grey, detail: &[u32], x: i32, y: i32, limit: f64) -> f64 {
    let (left, right) = (0.max(-x), patch.width.min(image.width - x));
    let (top, bottom) = (0.max(-y), patch.height.min(image.height - y));
    let full = patch.width * patch.height;
    if right <= left || bottom <= top || (right - left) * (bottom - top) * 2 < full {
        return f64::INFINITY;
    }
    let line = patch.width + 1;
    let at = |row: i32, column: i32| detail[(row * line + column) as usize];
    let inside = at(bottom, right) + at(top, left) - at(top, right) - at(bottom, left);
    let outside = (at(patch.height, patch.width) - inside) as f64 / 2.0;
    let most = limit * full as f64 - outside;
    let mut sum = 0;
    for row in top..bottom {
        let a = ((y + row) * image.width + x + left) as usize;
        let b = (row * patch.width + left) as usize;
        sum += unsafe { row_difference(image.data.as_ptr().add(a), patch.data.as_ptr().add(b), (right - left) as usize) };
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
    patch: Vec<u8>,
    detail: Vec<u32>,
    small_detail: Vec<u32>,
    found: [f64; 3],
}
static WORK: Global<Work> =
    Global::new(Work { image: Vec::new(), patch: Vec::new(), detail: Vec::new(), small_detail: Vec::new(), found: [0.0; 3] });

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
    let grey = |data: *const u8, width: i32, height: i32| Grey {
        width,
        height,
        data: unsafe { core::slice::from_raw_parts(data, (width * height) as usize) },
    };
    let image = grey(image, width, height);
    let patch = grey(patch, patch_width, patch_height);
    let work = unsafe { WORK.get() };
    let diagonal = ((width * width + height * height) as f64).sqrt();
    let travel = |x: i32, y: i32| {
        let (dx, dy) = ((x - near_x) as f64, (y - near_y) as f64);
        ((dx * dx + dy * dy).sqrt() / diagonal) * DISTANCE_COST
    };

    prepare(patch, &mut work.detail);
    let mut best = Match { x: near_x, y: near_y, error: difference(image, patch, &work.detail, near_x, near_y, f64::INFINITY) };
    let mut best_cost = best.error;
    if best_cost > 0.0 {
        halve(image, &mut work.image);
        halve(patch, &mut work.patch);
        let small = Grey { width: width >> 1, height: height >> 1, data: &work.image };
        let small_patch = Grey { width: patch_width >> 1, height: patch_height >> 1, data: &work.patch };
        prepare(small_patch, &mut work.small_detail);
        // Anything farther than this costs more than staying.
        let reach = if best_cost < DISTANCE_COST { ((best_cost / DISTANCE_COST) * diagonal) as i32 + 1 } else { width + height };
        let span = |near: i32, small: i32, patch: i32| {
            (((near - reach) >> 1).max(-(patch >> 1)), ((near + reach) >> 1).min(small - (patch >> 1)))
        };
        let (x0, x1) = span(near_x, small.width, small_patch.width);
        let (y0, y1) = span(near_y, small.height, small_patch.height);

        let mut candidates: Vec<Match> = Vec::with_capacity(CANDIDATES + 1);
        let mut worst = f64::INFINITY;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let cost = travel(x * 2, y * 2);
                if cost >= worst {
                    continue;
                }
                let error = difference(small, small_patch, &work.small_detail, x, y, worst - cost) + cost;
                if error >= worst {
                    continue;
                }
                let found = Match { x, y, error };
                match candidates.iter_mut().find(|c| (c.x - x).abs() <= 1 && (c.y - y).abs() <= 1) {
                    Some(close) if error < close.error => *close = found,
                    Some(_) => continue,
                    None => candidates.push(found),
                }
                candidates.sort_by(|a, b| a.error.total_cmp(&b.error));
                candidates.truncate(CANDIDATES);
                if candidates.len() == CANDIDATES {
                    worst = candidates[CANDIDATES - 1].error;
                }
            }
        }
        for candidate in &candidates {
            for y in candidate.y * 2 - 2..=candidate.y * 2 + 2 {
                for x in candidate.x * 2 - 2..=candidate.x * 2 + 2 {
                    let error = difference(image, patch, &work.detail, x, y, best_cost);
                    let cost = error + travel(x, y);
                    if cost < best_cost {
                        best_cost = cost;
                        best = Match { x, y, error };
                    }
                }
            }
        }
    }
    work.found = [best.x as f64, best.y as f64, best.error];
    work.found.as_ptr()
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
