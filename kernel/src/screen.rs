//! Finds what changed between frames. Twin of src/engine/reference/screen.ts.

use crate::cost;
use core::arch::wasm32::*;

pub struct Screen {
    width: usize,
    height: usize,
    started: bool,
    /// Every pixel as it was last drawn.
    drawn: Vec<u32>,
    mask: Vec<u8>,
    colors: Vec<u32>,
    part: Vec<u8>,
    bits: Vec<u8>,
    /// The current picture, where it arrives in tiles.
    tiled: Vec<u32>,
    result: [u32; 8],
}

/// Compares a stretch of a row, notes which pixels changed and draws those. Returns how many, the first and the last.
#[inline(always)]
unsafe fn compare(now: *const u32, old: *mut u32, mask: *mut u8, length: usize, limit: i32) -> (usize, usize, usize) {
    let weights = i16x8(2, 4, 3, 0, 2, 4, 3, 0);
    let most = i32x4_splat(limit);
    let (mut changed, mut first, mut last) = (0, usize::MAX, 0);
    let mut x = 0;
    unsafe {
        while x + 16 <= length {
            let mut a = [i32x4_splat(0); 4];
            let mut b = a;
            for k in 0..4 {
                a[k] = v128_load(now.add(x + k * 4).cast());
                b[k] = v128_load(old.add(x + k * 4).cast());
            }
            let different =
                v128_or(v128_or(v128_xor(a[0], b[0]), v128_xor(a[1], b[1])), v128_or(v128_xor(a[2], b[2]), v128_xor(a[3], b[3])));
            if !v128_any_true(different) {
                v128_store(mask.add(x).cast(), i32x4_splat(0));
                x += 16;
                continue;
            }
            let mut over = a;
            for k in 0..4 {
                let low = i16x8_sub(u16x8_extend_low_u8x16(a[k]), u16x8_extend_low_u8x16(b[k]));
                let high = i16x8_sub(u16x8_extend_high_u8x16(a[k]), u16x8_extend_high_u8x16(b[k]));
                let low = i32x4_dot_i16x8(low, i16x8_mul(low, weights));
                let high = i32x4_dot_i16x8(high, i16x8_mul(high, weights));
                let costs = i32x4_add(i32x4_shuffle::<0, 2, 4, 6>(low, high), i32x4_shuffle::<1, 3, 5, 7>(low, high));
                over[k] = i32x4_gt(costs, most);
                v128_store(old.add(x + k * 4).cast(), v128_bitselect(a[k], b[k], over[k]));
            }
            let bytes = i8x16_narrow_i16x8(i16x8_narrow_i32x4(over[0], over[1]), i16x8_narrow_i32x4(over[2], over[3]));
            v128_store(mask.add(x).cast(), v128_and(bytes, u8x16_splat(1)));
            let found = u8x16_bitmask(bytes) as u32;
            if found != 0 {
                changed += found.count_ones() as usize;
                if first == usize::MAX {
                    first = x + found.trailing_zeros() as usize;
                }
                last = x + 31 - found.leading_zeros() as usize;
            }
            x += 16;
        }
        while x < length {
            let (a, b) = (*now.add(x), *old.add(x));
            let part = |v: u32, shift: u32| ((v >> shift) & 255) as i32;
            let over = cost(part(a, 0) - part(b, 0), part(a, 8) - part(b, 8), part(a, 16) - part(b, 16)) > limit;
            *mask.add(x) = over as u8;
            if over {
                *old.add(x) = a;
                changed += 1;
                if first == usize::MAX {
                    first = x;
                }
                last = x;
            }
            x += 1;
        }
    }
    (changed, first, last)
}

impl Screen {
    fn whole(&mut self, frame: *const u32) {
        let count = self.width * self.height;
        self.drawn.clear();
        self.drawn.extend_from_slice(unsafe { core::slice::from_raw_parts(frame, count) });
        self.started = true;
        self.result = [0, 0, self.width as u32, self.height as u32, count as u32, self.drawn.as_ptr() as u32, 0, 0];
    }

    /// Differences that cost no more than `limit` are ignored. `[x, y, width, height]` is where to look.
    unsafe fn next(&mut self, frame: *const u32, limit: i32, area: [usize; 4]) -> u32 {
        if !self.started {
            self.whole(frame);
            return self.result[4];
        }
        let [x, y, width, height] = area;
        let (mut left, mut right, mut top, mut bottom, mut changed) = (usize::MAX, 0, usize::MAX, 0, 0);
        for row in y..y + height {
            let at = row * self.width + x;
            let (count, first, last) =
                unsafe { compare(frame.add(at), self.drawn.as_mut_ptr().add(at), self.mask.as_mut_ptr().add(at), width, limit) };
            if count == 0 {
                continue;
            }
            changed += count;
            left = left.min(x + first);
            right = right.max(x + last);
            top = top.min(row);
            bottom = row;
        }
        if changed == 0 {
            return 0;
        }
        let (w, h) = (right - left + 1, bottom - top + 1);
        let full = changed == w * h;
        self.colors.clear();
        self.part.clear();
        for row in top..=bottom {
            let at = row * self.width + left;
            self.colors.extend_from_slice(unsafe { core::slice::from_raw_parts(frame.add(at), w) });
            if !full {
                self.part.extend_from_slice(&self.mask[at..at + w]);
            }
        }
        let mask = if full { 0 } else { self.part.as_ptr() as u32 };
        self.result = [left as u32, top as u32, w as u32, h as u32, changed as u32, self.colors.as_ptr() as u32, mask, 0];
        changed as u32
    }

    /// Leaves out the pixels that stayed the same. The mask becomes one bit per pixel.
    fn pack(&mut self) {
        if self.part.is_empty() || self.result[6] == 0 {
            return;
        }
        self.bits.clear();
        self.bits.resize(self.part.len().div_ceil(8), 0);
        let mut kept = 0;
        for (n, group) in self.part.chunks(8).enumerate() {
            let mut bits = 0;
            for (i, &set) in group.iter().enumerate() {
                bits |= set << i;
            }
            if bits == 0 {
                continue;
            }
            self.bits[n] = bits;
            for i in 0..group.len() {
                self.colors[kept] = self.colors[n * 8 + i];
                kept += (bits >> i & 1) as usize;
            }
        }
        self.result[6] = self.bits.as_ptr() as u32;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn screen_new(width: usize, height: usize) -> *mut Screen {
    let count = width * height;
    Box::into_raw(Box::new(Screen {
        width,
        height,
        started: false,
        drawn: Vec::with_capacity(count),
        mask: vec![0; count],
        colors: Vec::new(),
        part: Vec::new(),
        bits: Vec::new(),
        tiled: Vec::new(),
        result: [0; 8],
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn screen_free(screen: *mut Screen) {
    drop(unsafe { Box::from_raw(screen) });
}

/// Returns how many pixels changed by more than `limit` inside the given area.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn screen_next(
    screen: &mut Screen,
    frame: *const u32,
    limit: i32,
    x: usize,
    y: usize,
    width: usize,
    height: usize,
) -> u32 {
    unsafe { screen.next(frame, limit, [x, y, width, height]) }
}

/// Edge of the squares in which the graphics card reports changes.
const TILE: usize = 16;

/// The same for a picture that differs from the one before only in some tiles. The first time, all of them are needed.
/// `places` counts tiles from the top left, row by row. `pixels` holds whole tiles, also at the edges.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn screen_next_tiles(
    screen: &mut Screen,
    places: *const u32,
    pixels: *const u32,
    count: usize,
    limit: i32,
) -> u32 {
    if count == 0 {
        return 0;
    }
    let (width, height) = (screen.width, screen.height);
    screen.tiled.resize(width * height, 0);
    let columns = width.div_ceil(TILE);
    let (mut left, mut right, mut top, mut bottom) = (usize::MAX, 0, usize::MAX, 0);
    for i in 0..count {
        let place = unsafe { *places.add(i) } as usize;
        let (x, y) = (place % columns * TILE, place / columns * TILE);
        let (w, h) = (TILE.min(width - x), TILE.min(height - y));
        for row in 0..h {
            let from = unsafe { core::slice::from_raw_parts(pixels.add((i * TILE + row) * TILE), w) };
            screen.tiled[(y + row) * width + x..][..w].copy_from_slice(from);
        }
        left = left.min(x);
        right = right.max(x + w);
        top = top.min(y);
        bottom = bottom.max(y + h);
    }
    let frame = screen.tiled.as_ptr();
    unsafe { screen.next(frame, limit, [left, top, right - left, bottom - top]) }
}

#[unsafe(no_mangle)]
pub extern "C" fn screen_pack(screen: &mut Screen) {
    screen.pack();
}

/// x, y, width, height, changed, colours, mask (0 when everything changed).
#[unsafe(no_mangle)]
pub extern "C" fn screen_result(screen: &Screen) -> *const u32 {
    screen.result.as_ptr()
}

/// The picture as it was last drawn.
#[unsafe(no_mangle)]
pub extern "C" fn screen_drawn(screen: &Screen) -> *const u32 {
    screen.drawn.as_ptr()
}

/// Puts a packed change into the picture.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn screen_apply(
    screen: &mut Screen,
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    colors: *const u32,
    bits: *const u8,
) {
    if !screen.started {
        screen.whole(colors);
        return;
    }
    let mut next = colors;
    for row in 0..height {
        let line = &mut screen.drawn[(y + row) * screen.width + x..][..width];
        unsafe {
            if bits.is_null() {
                line.copy_from_slice(core::slice::from_raw_parts(next, width));
                next = next.add(width);
                continue;
            }
            for (column, pixel) in line.iter_mut().enumerate() {
                let bit = row * width + column;
                if *bits.add(bit >> 3) >> (bit & 7) & 1 != 0 {
                    *pixel = *next;
                    next = next.add(1);
                }
            }
        }
    }
}
