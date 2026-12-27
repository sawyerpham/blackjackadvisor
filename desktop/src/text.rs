//! Reads printed words from table pixels with the text recognizer built into macOS or Windows.
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Word {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// One recognized line. Windows reports no confidence, so it is always 1 there.
#[derive(Debug, Serialize)]
pub struct Line {
    pub confidence: f32,
    pub words: Vec<Word>,
}

/// Read a little-endian width and height followed by RGBA pixels.
pub fn read(bytes: &[u8]) -> Result<Vec<Line>, String> {
    let size = |at: usize| -> Option<usize> {
        let n = u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
        (1..=16384).contains(&n).then_some(n)
    };
    let (Some(width), Some(height)) = (size(0), size(4)) else {
        return Err("Invalid text image".into());
    };
    let pixels = &bytes[8..];
    if pixels.len() != width * height * 4 {
        return Err("Invalid text image".into());
    }
    platform::read(pixels, width, height).map_err(|e| format!("Text reader unavailable · {e}"))
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{Line, Word};
    use objc2::{
        msg_send,
        rc::{autoreleasepool, Retained},
        AnyThread, ClassType,
    };
    use objc2_core_graphics::{
        CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGImageAlphaInfo,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSIndexSet, NSRange};
    use objc2_vision::{
        VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
    };

    const SEPARATE_WORDS: usize = 2;

    pub fn read(pixels: &[u8], width: usize, height: usize) -> Result<Vec<Line>, String> {
        autoreleasepool(|_| {
            let mut copy = pixels.to_vec();
            let space = CGColorSpace::new_device_rgb().ok_or("No color space")?;
            // SAFETY: `copy` holds height rows of width * 4 bytes and outlives the context.
            let image = unsafe {
                let context = CGBitmapContextCreate(
                    copy.as_mut_ptr().cast(),
                    width,
                    height,
                    8,
                    width * 4,
                    Some(&space),
                    CGImageAlphaInfo::NoneSkipLast.0,
                )
                .ok_or("No drawing context")?;
                CGBitmapContextCreateImage(Some(&context)).ok_or("No image")?
            };
            let request = VNRecognizeTextRequest::new();
            // Revision 3 joins neighboring buttons into one word on macOS 15. Revision 2 keeps them apart.
            // Apple may drop it later, and requesting a missing revision would end the app.
            // SAFETY: the revision is set only when this system lists it as supported.
            unsafe {
                let supported: Retained<NSIndexSet> =
                    msg_send![VNRecognizeTextRequest::class(), supportedRevisions];
                if supported.containsIndex(SEPARATE_WORDS) {
                    request.setRevision(SEPARATE_WORDS);
                }
            }
            request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
            request.setUsesLanguageCorrection(false);
            request.setMinimumTextHeight((9. / height as f32).min(1.));
            // SAFETY: the options dictionary is empty, so it holds no value of the wrong type.
            let handler = unsafe {
                VNImageRequestHandler::initWithCGImage_options(
                    VNImageRequestHandler::alloc(),
                    &image,
                    &NSDictionary::new(),
                )
            };
            let base: &VNRequest = &request;
            handler
                .performRequests_error(&NSArray::from_slice(&[base]))
                .map_err(|e| e.localizedDescription().to_string())?;
            let mut lines = Vec::new();
            for observation in request.results().iter().flat_map(|list| list.iter()) {
                let Some(best) = observation.topCandidates(1).firstObject() else {
                    continue;
                };
                let text = best.string().to_string();
                let mut words = Vec::new();
                let mut at = 0;
                for part in text.split(' ') {
                    let length = part.encode_utf16().count();
                    if length > 0 {
                        // SAFETY: the range lies inside the candidate's own string.
                        let found = unsafe {
                            best.boundingBoxForRange_error(NSRange::new(at, length))
                        };
                        if let Ok(found) = found {
                            // SAFETY: reads a plain rectangle from a live observation.
                            let b = unsafe { found.boundingBox() };
                            let (w, h) = (width as f64, height as f64);
                            words.push(Word {
                                text: part.into(),
                                x: b.origin.x * w,
                                y: (1. - b.origin.y - b.size.height) * h,
                                w: b.size.width * w,
                                h: b.size.height * h,
                            });
                        }
                    }
                    at += length + 1;
                }
                lines.push(Line {
                    confidence: best.confidence(),
                    words,
                });
            }
            Ok(lines)
        })
    }
}

#[cfg(windows)]
mod platform {
    use super::{Line, Word};
    use windows::{
        Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
        Media::Ocr::OcrEngine,
        Storage::Streams::DataWriter,
    };

    pub fn read(pixels: &[u8], width: usize, height: usize) -> Result<Vec<Line>, String> {
        recognize(pixels, width, height).map_err(|e| {
            if e.code().is_ok() {
                "Install a Windows language with text recognition".into()
            } else {
                e.message()
            }
        })
    }

    fn recognize(pixels: &[u8], width: usize, height: usize) -> windows::core::Result<Vec<Line>> {
        let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
        let limit = OcrEngine::MaxImageDimension()? as usize;
        // Small labels read better enlarged. Skip that on views where it would cost too much time.
        let scale = if width * height <= 1_500_000 && width.max(height) * 2 <= limit {
            2
        } else {
            1
        };
        let mut data = Vec::with_capacity(pixels.len() * scale * scale);
        for row in pixels.chunks_exact(width * 4) {
            let start = data.len();
            for p in row.chunks_exact(4) {
                for _ in 0..scale {
                    data.extend_from_slice(&[p[2], p[1], p[0], 255]);
                }
            }
            for _ in 1..scale {
                data.extend_from_within(start..start + width * 4 * scale);
            }
        }
        let writer = DataWriter::new()?;
        writer.WriteBytes(&data)?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &writer.DetachBuffer()?,
            BitmapPixelFormat::Bgra8,
            (width * scale) as i32,
            (height * scale) as i32,
        )?;
        let mut lines = Vec::new();
        for line in engine.RecognizeAsync(&bitmap)?.join()?.Lines()? {
            let mut words = Vec::new();
            for word in line.Words()? {
                let b = word.BoundingRect()?;
                let part = |n: f32| f64::from(n) / scale as f64;
                words.push(Word {
                    text: word.Text()?.to_string(),
                    x: part(b.X),
                    y: part(b.Y),
                    w: part(b.Width),
                    h: part(b.Height),
                });
            }
            lines.push(Line {
                confidence: 1.,
                words,
            });
        }
        Ok(lines)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    pub fn read(_: &[u8], _: usize, _: usize) -> Result<Vec<super::Line>, String> {
        Err("Unsupported system".into())
    }
}
