//! Row filters for PNG. Twin of src/engine/reference/png.ts.

use core::arch::wasm32::*;

/// Applies one kind of prediction to a row and returns the sum of absolute differences, PNG's usual rule of thumb for
/// how well the row will compress. The byte before and the row above must be readable.
#[inline(always)]
unsafe fn filter<const TYPE: u8>(now: *const u8, up: *const u8, depth: usize, length: usize, out: *mut u8) -> u32 {
    let mut sum = 0u32;
    let mut x = 0;
    unsafe {
        // The first pixel has nothing to its left.
        while x < depth.min(length) {
            let guess = if TYPE == 2 || TYPE == 4 { *up.add(x) } else { 0 };
            let value = (*now.add(x)).wrapping_sub(guess);
            *out.add(x) = value;
            sum += (value as i8).unsigned_abs() as u32;
            x += 1;
        }
        while x + 16 <= length {
            let here = v128_load(now.add(x).cast());
            let guess = match TYPE {
                1 => v128_load(now.add(x - depth).cast()),
                2 => v128_load(up.add(x).cast()),
                4 => {
                    paeth(v128_load(now.add(x - depth).cast()), v128_load(up.add(x).cast()), v128_load(up.add(x - depth).cast()))
                }
                _ => u8x16_splat(0),
            };
            let value = u8x16_sub(here, guess);
            v128_store(out.add(x).cast(), value);
            let sums = u32x4_extadd_pairwise_u16x8(u16x8_extadd_pairwise_u8x16(i8x16_abs(value)));
            let sums = i64x2_add(u64x2_extend_low_u32x4(sums), u64x2_extend_high_u32x4(sums));
            sum += (i64x2_extract_lane::<0>(sums) + i64x2_extract_lane::<1>(sums)) as u32;
            x += 16;
        }
        while x < length {
            let left = *now.add(x - depth) as i32;
            let above = *up.add(x) as i32;
            let guess = match TYPE {
                1 => left,
                2 => above,
                4 => {
                    let corner = *up.add(x - depth) as i32;
                    let (a, b, c) = ((above - corner).abs(), (left - corner).abs(), (left + above - 2 * corner).abs());
                    if a <= b && a <= c {
                        left
                    } else if b <= c {
                        above
                    } else {
                        corner
                    }
                }
                _ => 0,
            };
            let value = (*now.add(x)).wrapping_sub(guess as u8);
            *out.add(x) = value;
            sum += (value as i8).unsigned_abs() as u32;
            x += 1;
        }
    }
    sum
}

/// Whichever of the three is nearest to left + up - corner.
#[inline(always)]
fn paeth(left: v128, up: v128, corner: v128) -> v128 {
    let half = |a: v128, b: v128, c: v128| {
        let (pa, pb) = (i16x8_sub(b, c), i16x8_sub(a, c));
        let pc = i16x8_abs(i16x8_add(pa, pb));
        let (pa, pb) = (i16x8_abs(pa), i16x8_abs(pb));
        let first = v128_and(i16x8_le(pa, pb), i16x8_le(pa, pc));
        v128_bitselect(a, v128_bitselect(b, c, i16x8_le(pb, pc)), first)
    };
    u8x16_narrow_i16x8(
        half(u16x8_extend_low_u8x16(left), u16x8_extend_low_u8x16(up), u16x8_extend_low_u8x16(corner)),
        half(u16x8_extend_high_u8x16(left), u16x8_extend_high_u8x16(up), u16x8_extend_high_u8x16(corner)),
    )
}

/// Filters every row in the way that seems to suit it best. `out` takes one more byte per row than `pixels` has.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn png_filter(pixels: *const u8, width: usize, height: usize, depth: usize, out: *mut u8) {
    let stride = width * depth;
    let zero = vec![0u8; stride + 16];
    let mut tries = [(); 4].map(|_| vec![0u8; stride + 16]);
    for y in 0..height {
        unsafe {
            let now = pixels.add(y * stride);
            let up = if y > 0 { now.sub(stride) } else { zero.as_ptr() };
            let sums = [
                filter::<0>(now, up, depth, stride, tries[0].as_mut_ptr()),
                filter::<1>(now, up, depth, stride, tries[1].as_mut_ptr()),
                filter::<2>(now, up, depth, stride, tries[2].as_mut_ptr()),
                filter::<4>(now, up, depth, stride, tries[3].as_mut_ptr()),
            ];
            let mut best = 0;
            for i in 1..4 {
                if sums[i] < sums[best] {
                    best = i;
                }
            }
            let row = out.add(y * (stride + 1));
            *row = [0, 1, 2, 4][best];
            core::ptr::copy_nonoverlapping(tries[best].as_ptr(), row.add(1), stride);
        }
    }
}

/// Rounds the colours of RGBA pixels to multiples of `step`, and clears the pixels that `mask` leaves out.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn png_prepare(pixels: *mut u32, count: usize, step: u32, mask: *const u8) {
    let mut table = [0u8; 256];
    for (value, entry) in table.iter_mut().enumerate() {
        let steps = (2 * value as u32 + step) / (2 * step);
        *entry = (steps * step).min(255) as u8;
    }
    let pixels = unsafe { core::slice::from_raw_parts_mut(pixels, count) };
    if step > 1 {
        for pixel in pixels.iter_mut() {
            let [r, g, b, a] = pixel.to_le_bytes();
            *pixel = u32::from_le_bytes([table[r as usize], table[g as usize], table[b as usize], a]);
        }
    }
    if !mask.is_null() {
        for (i, pixel) in pixels.iter_mut().enumerate() {
            if unsafe { *mask.add(i) } == 0 {
                *pixel = 0;
            }
        }
    }
}
