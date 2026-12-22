use core_foundation::base::{CFRelease, CFTypeRef, TCFType};
use core_foundation::string::{CFString, CFStringRef};
use std::ffi::c_void;
use std::ptr;
use tauri::image::Image;

pub const ICON_HEIGHT: usize = 44;

type CGContextRef = *mut c_void;
type CGColorSpaceRef = *mut c_void;
type CGColorRef = *mut c_void;
type CTFontRef = *const c_void;
type CTLineRef = *const c_void;
type CFAttributedStringRef = *const c_void;
type CFDictionaryRef = *const c_void;
type CFAllocatorRef = *const c_void;

// kCGImageAlphaPremultipliedLast (1) | kCGBitmapByteOrder32Big (4 << 12)
const BITMAP_INFO_RGBA: u32 = 1 | (4 << 12);
const K_CG_LINE_CAP_ROUND: i32 = 1;
const K_CG_LINE_JOIN_ROUND: i32 = 1;
// kCTFontUIFontSystem = 2 (Clean SF Pro Regular/Medium, matches macOS menu bar)
const K_CT_FONT_UI_SYSTEM: u32 = 2;

#[repr(C)]
#[derive(Copy, Clone)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

extern "C" {
    static kCTFontAttributeName: CFStringRef;
    static kCTForegroundColorAttributeName: CFStringRef;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;

    fn CGColorSpaceCreateDeviceRGB() -> CGColorSpaceRef;
    fn CGColorSpaceRelease(space: CGColorSpaceRef);
    fn CGColorCreate(space: CGColorSpaceRef, components: *const f64) -> CGColorRef;
    fn CGColorRelease(color: CGColorRef);

    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: CGColorSpaceRef,
        bitmap_info: u32,
    ) -> CGContextRef;
    fn CGContextRelease(c: CGContextRef);

    fn CGContextSetAllowsAntialiasing(c: CGContextRef, allows: bool);
    fn CGContextSetShouldAntialias(c: CGContextRef, should: bool);
    fn CGContextSetRGBFillColor(c: CGContextRef, r: f64, g: f64, b: f64, a: f64);
    fn CGContextSetRGBStrokeColor(c: CGContextRef, r: f64, g: f64, b: f64, a: f64);
    fn CGContextSetLineWidth(c: CGContextRef, width: f64);
    fn CGContextSetLineCap(c: CGContextRef, cap: i32);
    fn CGContextSetLineJoin(c: CGContextRef, join: i32);

    fn CGContextBeginPath(c: CGContextRef);
    fn CGContextMoveToPoint(c: CGContextRef, x: f64, y: f64);
    fn CGContextAddLineToPoint(c: CGContextRef, x: f64, y: f64);
    fn CGContextAddArcToPoint(c: CGContextRef, x1: f64, y1: f64, x2: f64, y2: f64, radius: f64);
    fn CGContextAddEllipseInRect(c: CGContextRef, rect: CGRect);
    fn CGContextClosePath(c: CGContextRef);
    fn CGContextStrokePath(c: CGContextRef);
    fn CGContextFillPath(c: CGContextRef);

    fn CGContextSetTextPosition(c: CGContextRef, x: f64, y: f64);

    fn CTFontCreateUIFontForLanguage(
        ui_type: u32,
        size: f64,
        language: CFStringRef,
    ) -> CTFontRef;
    fn CFDictionaryCreate(
        allocator: CFAllocatorRef,
        keys: *const *const c_void,
        values: *const *const c_void,
        num_values: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFDictionaryRef;
    fn CFAttributedStringCreate(
        alloc: CFAllocatorRef,
        str_: CFStringRef,
        attributes: CFDictionaryRef,
    ) -> CFAttributedStringRef;
    fn CTLineCreateWithAttributedString(attr_string: CFAttributedStringRef) -> CTLineRef;
    fn CTLineGetTypographicBounds(
        line: CTLineRef,
        ascent: *mut f64,
        descent: *mut f64,
        leading: *mut f64,
    ) -> f64;
    fn CTLineDraw(line: CTLineRef, context: CGContextRef);
}

struct Canvas {
    width: usize,
    height: usize,
    rgba: Vec<u8>,
    space: CGColorSpaceRef,
    ctx: CGContextRef,
}

impl Canvas {
    fn new(width: usize, height: usize) -> Option<Self> {
        let mut rgba = vec![0u8; width * height * 4];
        unsafe {
            let space = CGColorSpaceCreateDeviceRGB();
            if space.is_null() {
                return None;
            }
            let ctx = CGBitmapContextCreate(
                rgba.as_mut_ptr() as *mut c_void,
                width,
                height,
                8,
                width * 4,
                space,
                BITMAP_INFO_RGBA,
            );
            if ctx.is_null() {
                CGColorSpaceRelease(space);
                return None;
            }
            CGContextSetAllowsAntialiasing(ctx, true);
            CGContextSetShouldAntialias(ctx, true);
            CGContextSetRGBFillColor(ctx, 0.0, 0.0, 0.0, 1.0);
            CGContextSetRGBStrokeColor(ctx, 0.0, 0.0, 0.0, 1.0);
            CGContextSetLineCap(ctx, K_CG_LINE_CAP_ROUND);
            CGContextSetLineJoin(ctx, K_CG_LINE_JOIN_ROUND);
            Some(Self {
                width,
                height,
                rgba,
                space,
                ctx,
            })
        }
    }

    fn set_line_width(&self, w: f64) {
        unsafe { CGContextSetLineWidth(self.ctx, w) }
    }

    fn line(&self, x1: f64, y1: f64, x2: f64, y2: f64) {
        unsafe {
            CGContextBeginPath(self.ctx);
            CGContextMoveToPoint(self.ctx, x1, y1);
            CGContextAddLineToPoint(self.ctx, x2, y2);
            CGContextStrokePath(self.ctx);
        }
    }

    fn polyline(&self, pts: &[(f64, f64)]) {
        if pts.len() < 2 {
            return;
        }
        unsafe {
            CGContextBeginPath(self.ctx);
            CGContextMoveToPoint(self.ctx, pts[0].0, pts[0].1);
            for &(x, y) in &pts[1..] {
                CGContextAddLineToPoint(self.ctx, x, y);
            }
            CGContextStrokePath(self.ctx);
        }
    }

    fn add_rounded_rect(&self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        let r = r.min(w / 2.0).min(h / 2.0);
        unsafe {
            CGContextBeginPath(self.ctx);
            CGContextMoveToPoint(self.ctx, x + r, y);
            CGContextAddArcToPoint(self.ctx, x + w, y, x + w, y + h, r);
            CGContextAddArcToPoint(self.ctx, x + w, y + h, x, y + h, r);
            CGContextAddArcToPoint(self.ctx, x, y + h, x, y, r);
            CGContextAddArcToPoint(self.ctx, x, y, x + w, y, r);
            CGContextClosePath(self.ctx);
        }
    }

    fn stroke_rounded_rect(&self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.add_rounded_rect(x, y, w, h, r);
        unsafe { CGContextStrokePath(self.ctx) };
    }

    fn fill_rounded_rect(&self, x: f64, y: f64, w: f64, h: f64, r: f64) {
        self.add_rounded_rect(x, y, w, h, r);
        unsafe { CGContextFillPath(self.ctx) };
    }

    fn fill_circle(&self, cx: f64, cy: f64, r: f64) {
        unsafe {
            CGContextBeginPath(self.ctx);
            CGContextAddEllipseInRect(
                self.ctx,
                CGRect {
                    origin: CGPoint {
                        x: cx - r,
                        y: cy - r,
                    },
                    size: CGSize {
                        width: r * 2.0,
                        height: r * 2.0,
                    },
                },
            );
            CGContextFillPath(self.ctx);
        }
    }

    fn stroke_circle(&self, cx: f64, cy: f64, r: f64) {
        unsafe {
            CGContextBeginPath(self.ctx);
            CGContextAddEllipseInRect(
                self.ctx,
                CGRect {
                    origin: CGPoint {
                        x: cx - r,
                        y: cy - r,
                    },
                    size: CGSize {
                        width: r * 2.0,
                        height: r * 2.0,
                    },
                },
            );
            CGContextStrokePath(self.ctx);
        }
    }

    fn draw_text_right(&self, text: &str, right_x: f64, baseline_y: f64, font_size: f64, alpha: f64) {
        unsafe {
            let font = CTFontCreateUIFontForLanguage(
                K_CT_FONT_UI_SYSTEM,
                font_size,
                ptr::null(),
            );
            if font.is_null() {
                return;
            }
            let rgba: [f64; 4] = [0.0, 0.0, 0.0, alpha];
            let color = CGColorCreate(self.space, rgba.as_ptr());
            let keys: [*const c_void; 2] = [
                kCTFontAttributeName as *const c_void,
                kCTForegroundColorAttributeName as *const c_void,
            ];
            let values: [*const c_void; 2] = [font, color as *const c_void];
            let attrs = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                2,
                &kCFTypeDictionaryKeyCallBacks as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const c_void,
            );
            let cf_str = CFString::new(text);
            let attr_str = CFAttributedStringCreate(ptr::null(), cf_str.as_concrete_TypeRef(), attrs);
            let line = CTLineCreateWithAttributedString(attr_str);

            let mut ascent = 0.0;
            let mut descent = 0.0;
            let mut leading = 0.0;
            let text_w = CTLineGetTypographicBounds(line, &mut ascent, &mut descent, &mut leading);
            let draw_x = (right_x - text_w).max(0.0);
            CGContextSetTextPosition(self.ctx, draw_x, baseline_y);
            CTLineDraw(line, self.ctx);

            CFRelease(line as CFTypeRef);
            CFRelease(attr_str as CFTypeRef);
            CFRelease(attrs as CFTypeRef);
            CGColorRelease(color);
            CFRelease(font as CFTypeRef);
        }
    }

    fn into_image(mut self) -> Image<'static> {
        let rgba = std::mem::take(&mut self.rgba);
        Image::new_owned(rgba, self.width as u32, self.height as u32)
    }
}

impl Drop for Canvas {
    fn drop(&mut self) {
        unsafe {
            if !self.ctx.is_null() {
                CGContextRelease(self.ctx);
                self.ctx = ptr::null_mut();
            }
            if !self.space.is_null() {
                CGColorSpaceRelease(self.space);
                self.space = ptr::null_mut();
            }
        }
    }
}

fn format_menu_speed(bps: f64) -> String {
    let v = bps.max(0.0);
    if v >= 1_073_741_824.0 {
        format!("{:.1} GB/s", v / 1_073_741_824.0)
    } else if v >= 1_048_576.0 {
        format!("{:.1} MB/s", v / 1_048_576.0)
    } else if v >= 1024.0 {
        format!("{:.0} KB/s", v / 1024.0)
    } else {
        format!("{:.0} B/s", v)
    }
}

pub fn net_speed_key(tx_bps: f64, rx_bps: f64) -> (String, String) {
    (format_menu_speed(tx_bps), format_menu_speed(rx_bps))
}

/// Clean minimalist Retina (@2x) template image for Network mode:
/// Compact right-aligned two-line stacked upload (top) and download (bottom) speeds.
pub fn render_net_icon(tx_bps: f64, rx_bps: f64) -> Option<Image<'static>> {
    let width = 86;
    let c = Canvas::new(width, ICON_HEIGHT)?;

    let up_active = tx_bps >= 1024.0;
    let down_active = rx_bps >= 1024.0;

    let up_text = format_menu_speed(tx_bps);
    let down_text = format_menu_speed(rx_bps);
    c.draw_text_right(&up_text, (width - 2) as f64, 25.0, 16.0, if up_active { 1.0 } else { 0.85 });
    c.draw_text_right(&down_text, (width - 2) as f64, 7.5, 16.0, if down_active { 1.0 } else { 0.85 });

    Some(c.into_image())
}

/// Apple SF-style CPU chip template icon (38x44 @2x).
pub fn render_cpu_icon() -> Option<Image<'static>> {
    let c = Canvas::new(38, ICON_HEIGHT)?;
    c.set_line_width(2.1);
    // Outer chip package
    c.stroke_rounded_rect(9.5, 12.5, 19.0, 19.0, 3.8);
    // Inner die
    c.fill_rounded_rect(15.0, 18.0, 8.0, 8.0, 1.8);
    // Top & bottom pins
    for x in [15.5, 22.5] {
        c.line(x, 31.5, x, 35.5);
        c.line(x, 8.5, x, 12.5);
    }
    // Left & right pins
    for y in [18.5, 25.5] {
        c.line(5.5, y, 9.5, y);
        c.line(28.5, y, 32.5, y);
    }
    Some(c.into_image())
}

/// Apple SF-style Memory / RAM module template icon (42x44 @2x).
pub fn render_mem_icon() -> Option<Image<'static>> {
    let c = Canvas::new(42, ICON_HEIGHT)?;
    c.set_line_width(2.1);
    // RAM PCB outline
    c.stroke_rounded_rect(5.0, 14.5, 32.0, 17.0, 3.2);
    // 3 memory ICs inside
    for x in [9.5, 18.5, 27.5] {
        c.fill_rounded_rect(x, 19.5, 5.0, 7.0, 1.2);
    }
    // Bottom edge connector pins
    for x in [11.0, 17.5, 24.5, 31.0] {
        c.line(x, 10.0, x, 14.0);
    }
    Some(c.into_image())
}

/// Apple SF-style GPU stacked-layers template icon (40x44 @2x).
pub fn render_gpu_icon() -> Option<Image<'static>> {
    let c = Canvas::new(40, ICON_HEIGHT)?;
    c.set_line_width(2.1);
    // Top diamond
    c.polyline(&[
        (20.0, 34.5),
        (33.0, 28.0),
        (20.0, 21.5),
        (7.0, 28.0),
        (20.0, 34.5),
    ]);
    // Middle layer
    c.polyline(&[(7.0, 21.5), (20.0, 15.0), (33.0, 21.5)]);
    // Bottom layer
    c.polyline(&[(7.0, 15.0), (20.0, 8.5), (33.0, 15.0)]);
    Some(c.into_image())
}

/// Apple SF-style Thermometer template icon (30x44 @2x).
pub fn render_temp_icon() -> Option<Image<'static>> {
    let c = Canvas::new(30, ICON_HEIGHT)?;
    c.set_line_width(2.1);
    // Stem capsule
    c.stroke_rounded_rect(12.0, 15.0, 6.0, 20.5, 3.0);
    // Outer bulb ring + inner filled bulb
    c.stroke_circle(15.0, 13.0, 5.5);
    c.fill_circle(15.0, 13.0, 3.2);
    // Mercury column
    c.line(15.0, 14.5, 15.0, 26.5);
    Some(c.into_image())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_alpha_pixels(img: &Image<'_>, y_range: std::ops::Range<usize>) -> usize {
        let w = img.width() as usize;
        let rgba = img.rgba();
        let mut count = 0;
        for y in y_range {
            for x in 0..w {
                let idx = (y * w + x) * 4 + 3;
                if rgba[idx] > 20 {
                    count += 1;
                }
            }
        }
        count
    }

    #[test]
    fn renders_all_mode_icons_and_stacked_net_lines() {
        let net = render_net_icon(20.0 * 1024.0, 210.0 * 1024.0).expect("net icon");
        assert_eq!(net.height(), ICON_HEIGHT as u32);
        assert!(count_alpha_pixels(&net, 0..22) > 40, "top upload line should render");
        assert!(count_alpha_pixels(&net, 22..44) > 40, "bottom download line should render");

        for (name, img) in [
            ("cpu", render_cpu_icon()),
            ("mem", render_mem_icon()),
            ("gpu", render_gpu_icon()),
            ("temp", render_temp_icon()),
        ] {
            let img = img.unwrap_or_else(|| panic!("{name} icon should render"));
            assert_eq!(img.height(), ICON_HEIGHT as u32);
            assert!(count_alpha_pixels(&img, 0..44) > 40, "{name} icon should have visible pixels");
        }
    }
}
