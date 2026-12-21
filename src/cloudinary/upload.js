// Cloudinary media uploads.
//
// Cloudinary currently has NO folders — do not create or require folders. We
// use the existing UNSIGNED "seedwel" upload preset directly with the
// application's cloud name. Because the preset is unsigned, media can be
// uploaded straight to the client without exposing a private API secret.
//
// Client-side pre-upload compression:
//   Large raster photos (JPEG/PNG/WebP >= ~400 KB) destined for `image` uploads
//   are downscaled on the phone to at most 1600px on the long edge and re-encoded
//   as WebP at quality ~0.78 before the FormData POST. That turns a 4–8 MB camera
//   photo into ~150–350 KB on our metered upload connection — uploading the raw
//   photo directly is what used to time out or drain mobile data bundles.
//   Skipped: small images (<400 KB), GIF (preserve animation), SVG, HEIC, videos
//   and documents. Validation of the ORIGINAL file (`validateUploadFile`) runs
//   unchanged for non-explicit-resourceType uploads; and compression itself is
//   best-effort — if `createImageBitmap`, canvas or encoding fails for ANY reason
//   we silently upload the original file instead.

import { validateDocumentFile } from '../utils/attachments';

export { MAX_DOCUMENT_BYTES, validateDocumentFile } from '../utils/attachments';

// Public Cloudinary configuration (safe to ship to the browser).
export const CLOUDINARY_CLOUD_NAME =
  import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || 'nqyylkmd';
export const CLOUDINARY_UPLOAD_PRESET =
  import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || 'seedwel';

export const UPLOAD_ENDPOINT = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_VIDEO_BYTES = 80 * 1024 * 1024; // 80 MB

// Compression constants (pure defaults, overridable in tests via options).
export const MIN_COMPRESS_BYTES = 400 * 1024; // 400 KB
export const MAX_IMAGE_DIMENSION = 1600;
export const COMPRESS_QUALITY = 0.78;

const COMPRESSIBLE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

const ACCEPTED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
];

export function isImageFile(file) {
  return Boolean(file && ACCEPTED_IMAGE_TYPES.includes(file.type));
}

export function isVideoFile(file) {
  return Boolean(file && /^video\//.test(file.type || ''));
}

/**
 * Pure decision: should this file be downscaled/re-encoded client-side before
 * an `image` upload? Never touches DOM or canvas — safe in Node tests.
 */
export function shouldCompressImage(file, { minBytes = MIN_COMPRESS_BYTES } = {}) {
  if (!file || typeof file.type !== 'string') return false;
  const mime = file.type.toLowerCase().trim();
  if (!COMPRESSIBLE_MIME.has(mime)) return false; // GIF/SVG/HEIC/videos/docs skipped
  const size = Number(file.size);
  if (!Number.isFinite(size) || size < Number(minBytes)) return false;
  return true;
}

/** Pure integer sizing: scales down so max(w, h) <= maxDimension; never upscales. */
export function computeTargetSize(width, height, maxDimension = MAX_IMAGE_DIMENSION) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const maxDim = Math.max(1, Number(maxDimension) || MAX_IMAGE_DIMENSION);
  const longest = Math.max(w, h);
  if (longest <= maxDim) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  const ratio = maxDim / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
  };
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    try {
      if (!canvas || typeof canvas.toBlob !== 'function') {
        resolve(null);
        return;
      }
      canvas.toBlob((blob) => resolve(blob || null), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function decodeDrawable(file) {
  const win = typeof window !== 'undefined' ? window : globalThis;
  if (typeof win.createImageBitmap === 'function') {
    const bitmap = await win.createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        try {
          if (typeof bitmap.close === 'function') bitmap.close();
        } catch {
          /* ignore */
        }
      },
    };
  }

  if (
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    typeof win.URL !== 'undefined' &&
    typeof win.URL.createObjectURL === 'function'
  ) {
    const url = win.URL.createObjectURL(file);
    try {
      const img = document.createElement('img');
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('decode timeout')), 8000);
        img.onload = () => {
          clearTimeout(timer);
          resolve();
        };
        img.onerror = () => {
          clearTimeout(timer);
          reject(new Error('decode failed'));
        };
      });
      img.src = url;
      await loaded;
      return {
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => {
          try {
            win.URL.revokeObjectURL(url);
          } catch {
            /* ignore */
          }
        },
      };
    } catch (err) {
      try {
        win.URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  throw new Error('Image decoding is not available in this browser.');
}

function outputFileFromBlob(blob, original) {
  const ext = blob.type === 'image/webp' ? '.webp' : '.jpg';
  const rawName = (original && original.name) || 'photo.jpg';
  const base = rawName.replace(/\.[a-z0-9]{1,5}$/i, '') || 'photo';
  const name = `${base}${ext}`;

  try {
    if (typeof File !== 'undefined') {
      return new File([blob], name, { type: blob.type, lastModified: Date.now() });
    }
  } catch {
    /* fall through to Blob with name */
  }
  const clone = new Blob([blob], { type: blob.type });
  try {
    Object.defineProperty(clone, 'name', { value: name, enumerable: true });
  } catch {
    /* FormData accepts plain Blobs without a filename override */
  }
  return clone;
}

/**
 * Compresses a large raster image before upload — NEVER rejects. On any failure
 * (unsupported API, CORS/decode failure, corrupt file, canvas failure, blob not
 * smaller than original) returns the original `file` unchanged.
 */
export async function compressImageForUpload(file, options = {}) {
  if (!shouldCompressImage(file, options)) return file;

  let drawable = null;
  try {
    drawable = await decodeDrawable(file);
    const srcW = Number(drawable.width) || 0;
    const srcH = Number(drawable.height) || 0;
    if (!srcW || !srcH) return file;

    const maxDim = options.maxDimension || MAX_IMAGE_DIMENSION;
    const target = computeTargetSize(srcW, srcH, maxDim);
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return file;
    }

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx) return file;

    // First try WebP (keeps alpha, much smaller than PNG/JPEG at equal quality).
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(drawable.source, 0, 0, target.width, target.height);
    const quality = options.quality || COMPRESS_QUALITY;
    let blob = await canvasToBlob(canvas, 'image/webp', quality);

    if (!blob || blob.size === 0 || blob.type !== 'image/webp') {
      // Browser cannot encode WebP -> fall back to JPEG (flatten transparency on white).
      canvas.width = target.width;
      canvas.height = target.height;
      const jctx = canvas.getContext('2d');
      if (jctx) {
        jctx.fillStyle = '#ffffff';
        jctx.fillRect(0, 0, target.width, target.height);
        jctx.drawImage(drawable.source, 0, 0, target.width, target.height);
        const jpgBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
        if (jpgBlob && jpgBlob.size > 0) blob = jpgBlob;
      }
    }

    if (!blob || !blob.size || (file.size && blob.size >= file.size)) {
      // Never replace a smaller original with a larger re-encode.
      return file;
    }
    return outputFileFromBlob(blob, file);
  } catch {
    return file; // silent fallback to original upload — never break the user's upload
  } finally {
    if (drawable && typeof drawable.cleanup === 'function') {
      try {
        drawable.cleanup();
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Uploads a file to Cloudinary and returns the secure URL.
 * Uses the built-in unsigned preset via a simple FormData POST — no SDK, no
 * private key, NO `folder` parameter.
 */
export async function uploadToCloudinary(file, options = {}) {
  // Keep original validation flow unchanged for callers without explicit
  // `resourceType` (validates type + 10MB image / 80MB video size cap on the
  // ORIGINAL file before compression).
  const resourceType = options.resourceType || validateUploadFile(file);

  let uploadFile = file;
  if (resourceType === 'image') {
    uploadFile = await compressImageForUpload(file, options.compression || {});
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/${resourceType}/upload`;

  const formData = new FormData();
  formData.append('file', uploadFile);
  formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
  if (options.publicId) formData.append('public_id', options.publicId);

  const response = await fetch(endpoint, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    let message = 'Upload failed. Please try again.';
    try {
      const data = await response.json();
      if (data && data.message) message = data.message;
    } catch (e) {
      // ignore parse errors
    }
    throw new Error(message);
  }

  const data = await response.json();

  const url = data.secure_url || data.url;
  if (!url) {
    throw new Error('Upload completed but no URL was returned. Please try again.');
  }

  return {
    url,
    secureUrl: data.secure_url,
    publicId: data.public_id,
    resourceType,
    bytes: data.bytes,
    format: data.format,
  };
}

export function validateUploadFile(file) {
  if (!file) {
    throw new Error('Please choose a file to upload.');
  }
  if (isImageFile(file)) {
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error('That image is too large. Please choose an image under 10 MB.');
    }
    return 'image';
  }
  if (isVideoFile(file)) {
    if (file.size > MAX_VIDEO_BYTES) {
      throw new Error('That video is too large. Please choose a smaller video.');
    }
    return 'video';
  }
  throw new Error('This file type is not supported. Please choose an image or video.');
}

/** Validated upload for a chat document (PDF / office / text only). */
export function uploadDocumentToCloudinary(file) {
  validateDocumentFile(file);
  return uploadToCloudinary(file, { resourceType: 'raw' });
}

// Convenience wrapper for images.
export function uploadImageToCloudinary(file, options = {}) {
  return uploadToCloudinary(file, { ...options, resourceType: 'image' });
}

// Convenience wrapper for videos.
export function uploadVideoToCloudinary(file, options = {}) {
  return uploadToCloudinary(file, { ...options, resourceType: 'video' });
}
