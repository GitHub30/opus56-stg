//! The hot loops of KurokoRec, for WebAssembly with SIMD.
//!
//! Every function here has a twin in TypeScript that gives the same bytes. The twins are used where WebAssembly is
//! switched off, and the tests run both against each other.
//!
//! The page writes its input into numbered buffers, calls a function and reads the result where a pointer says. Memory
//! may move whenever something is allocated, so views have to be made anew after every call.

#![allow(clippy::missing_safety_doc)]

mod gif;
mod lzw;
mod palette;
mod png;
mod screen;
mod vision;

use core::cell::UnsafeCell;

/// State of this instance. Workers do not share memory, so there is never more than one thread.
pub(crate) struct Global<T>(UnsafeCell<T>);
unsafe impl<T> Sync for Global<T> {}
impl<T> Global<T> {
    pub(crate) const fn new(value: T) -> Self {
        Self(UnsafeCell::new(value))
    }
    /// The caller must not hold on to the result across another call.
    #[allow(clippy::mut_from_ref)]
    pub(crate) unsafe fn get(&self) -> &mut T {
        unsafe { &mut *self.0.get() }
    }
}

const EMPTY: Vec<u128> = Vec::new();
static BUFFERS: Global<[Vec<u128>; 6]> = Global::new([EMPTY; 6]);

/// A buffer of at least `bytes`, aligned for SIMD, with room to read a little past its end.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn buffer(slot: usize, bytes: usize) -> *mut u128 {
    let buffer = unsafe { &mut BUFFERS.get()[slot] };
    let words = bytes / 16 + 3;
    if buffer.len() < words {
        // Nothing in it has to survive, so the old one is let go first.
        *buffer = Vec::new();
        *buffer = vec![0; words];
    }
    buffer.as_mut_ptr()
}

/// Weighted squared distance. A uniform difference of d scores 9d².
#[inline(always)]
pub(crate) fn cost(dr: i32, dg: i32, db: i32) -> i32 {
    2 * dr * dr + 4 * dg * dg + 3 * db * db
}
