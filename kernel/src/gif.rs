//! One frame of a GIF, from changed pixels to compressed data. Twin of src/engine/reference/gif.ts.

use crate::Global;
use crate::lzw::{self, Lossy};
use crate::palette::{self, Pixels};

/// The shared palette keeps one entry free for transparency.
const SHARED_COLORS: usize = 255;

struct Output {
    palette: Vec<[u8; 3]>,
    indices: Vec<u8>,
    image: Vec<u8>,
    /// Entries, whether they are for this frame alone, colours, image and its length.
    result: [u32; 5],
}
static OUTPUT: Global<Output> =
    Global::new(Output { palette: Vec::new(), indices: Vec::new(), image: Vec::new(), result: [0; 5] });

fn palette_bits(entries: usize) -> u32 {
    (entries.max(2) - 1).ilog2() + 1
}

unsafe fn pixels<'a>(colors: *const u32, mask: *const u8, width: usize, height: usize) -> Pixels<'a> {
    let count = width * height;
    unsafe {
        Pixels {
            colors: core::slice::from_raw_parts(colors, count),
            mask: (!mask.is_null()).then(|| core::slice::from_raw_parts(mask, count)),
            width,
        }
    }
}

/// Reduces a whole picture to a palette that the frames after it may share. Returns a pointer to: entries, whether it is
/// exact, colours.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gif_palette(colors: *const u32, width: usize, height: usize, max: usize) -> *const u32 {
    let (rgb, exact) = palette::reduce(unsafe { pixels(colors, core::ptr::null(), width, height) }, max);
    let output = unsafe { OUTPUT.get() };
    output.palette = rgb;
    output.result = [output.palette.len() as u32, exact as u32, output.palette.as_ptr() as u32, 0, 0];
    output.result.as_ptr()
}

/// Sets the shared palette, which usually comes from another instance. Without entries there is none.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gif_share(rgb: *const [u8; 3], entries: usize, exact: bool) {
    palette::share(unsafe { core::slice::from_raw_parts(rgb, entries) }.to_vec(), exact);
}

/// Returns a pointer to: entries used, 1 if they belong to this frame alone, colours, image data, its length.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gif_frame(
    colors: *const u32,
    mask: *const u8,
    width: usize,
    height: usize,
    x: usize,
    y: usize,
    changed: usize,
    max_colors: usize,
    dither: f64,
    lossy: f64,
) -> *const u32 {
    let pixels = unsafe { pixels(colors, mask, width, height) };
    let Output { indices, image, result, .. } = unsafe { OUTPUT.get() };
    let hole = pixels.mask.is_some() as usize;

    // A small change, such as a moving pointer or a typed letter, usually fits the colours that are already there, and
    // a palette of its own would cost more than its pixels.
    let step = if changed > 40_000 { 7 } else { 1 };
    let shared = palette::shared_fits(pixels, step, 0.8 + lossy * 0.1, 8.0 + lossy * 0.7);
    let rgb = if shared {
        let rgb = palette::shared_colors();
        palette::map_shared(pixels, x, y, dither, rgb.len() as u8, indices);
        rgb
    } else {
        palette::map_local(pixels, max_colors.min(256) - hole, x, y, dither, indices)
    };

    let entries = if shared { SHARED_COLORS + 1 } else { rgb.len() + hole };
    let transparent = if hole > 0 { rgb.len() } else { usize::MAX };
    image.clear();
    lzw::encode(
        image,
        indices,
        palette_bits(entries).max(2),
        (lossy > 0.0).then_some(Lossy { tolerance: lossy, wanted: pixels.colors, palette: rgb, transparent }),
    );
    *result = [rgb.len() as u32, !shared as u32, rgb.as_ptr() as u32, image.as_ptr() as u32, image.len() as u32];
    result.as_ptr()
}
