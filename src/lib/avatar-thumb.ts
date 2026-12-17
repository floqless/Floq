// Contact photos arrive from WhatsApp at full size (tens of KiB and more); the island only takes a small inline image (see safeAvatar).
// The main window shrinks any larger photo to a small square JPEG before it goes to the island, so contact and group pictures both show.
export const AVATAR_THUMB_PX = 96;
/** Longest data URL the island accepts (island-contract safeAvatar); a thumbnail must fit well inside it. */
export const AVATAR_ISLAND_MAX_CHARS = 48_000;
const DATA_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

/** True for a valid inline image that is too big for the island as it is. */
export const needsThumbnail = (avatar: string | null | undefined): avatar is string =>
  typeof avatar === 'string' && avatar.length > AVATAR_ISLAND_MAX_CHARS && avatar.length <= 4_000_000 && DATA_RE.test(avatar);

/** Center-crop of a width x height image to a square, scaled to at most `size` px (never enlarged). */
export function thumbGeometry(width: number, height: number, size = AVATAR_THUMB_PX): { sx: number; sy: number; side: number; out: number } {
  const side = Math.max(1, Math.min(width, height));
  return { sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), side, out: Math.max(1, Math.min(size, side)) };
}

const cache = new Map<string, Promise<string | null>>();
/** A square JPEG data URL of about 96px that fits the island's limit, or null when the image cannot be decoded. Cached per source. */
export function makeThumbnail(avatar: string): Promise<string | null> {
  let hit = cache.get(avatar);
  if (!hit) {
    hit = new Promise<string | null>(resolve => {
      const img = new Image();
      img.onload = () => {
        try {
          const g = thumbGeometry(img.naturalWidth, img.naturalHeight);
          const canvas = document.createElement('canvas');
          canvas.width = g.out; canvas.height = g.out;
          const ctx = canvas.getContext('2d');
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, g.sx, g.sy, g.side, g.side, 0, 0, g.out, g.out);
          for (const quality of [0.82, 0.7, 0.55]) {
            const url = canvas.toDataURL('image/jpeg', quality);
            if (url.length <= AVATAR_ISLAND_MAX_CHARS && DATA_RE.test(url)) { resolve(url); return; }
          }
          resolve(null);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = avatar;
    });
    if (cache.size >= 64) cache.delete(cache.keys().next().value as string);
    cache.set(avatar, hit);
  }
  return hit;
}

// --- Photos, stickers and video posters (a message's media on the island card) ---
/** Longest inline thumbnail the island accepts (island-contract safeThumb). */
export const MEDIA_ISLAND_MAX_CHARS = 120_000;
/** Largest source file the main window decodes for a thumbnail (base64 of the file arrives in one response). */
export const MEDIA_SOURCE_MAX_BYTES = 16 * 1024 * 1024;
/** CSS-pixel boxes of the island card: photos and video posters up to 220x160, stickers up to 96x96. Thumbnails are drawn at 2x for sharp screens. */
export const MEDIA_BOX = { photo: { w: 220, h: 160 }, sticker: { w: 96, h: 96 } } as const;
export type MediaThumbKind = 'image' | 'sticker' | 'video';
const MEDIA_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const isMediaThumb = (url: string): boolean => url.length <= MEDIA_ISLAND_MAX_CHARS && MEDIA_DATA_RE.test(url);

/** Aspect-preserving fit of width x height into a box, never enlarged. `css` is the size the island shows, `px` the canvas size (css x scale, never above the source). */
export function fitGeometry(width: number, height: number, box: { w: number; h: number }, scale = 2): { css: { w: number; h: number }; px: { w: number; h: number } } {
  const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
  const k = Math.min(1, box.w / w, box.h / h);
  const css = { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  const s = Math.min(scale, w / css.w, h / css.h);
  return { css, px: { w: Math.max(1, Math.round(css.w * s)), h: Math.max(1, Math.round(css.h * s)) } };
}

export interface MediaThumb { kind: MediaThumbKind; thumb: string; width: number; height: number }

/** Draws a decoded source (image or video frame) into a thumbnail; JPEG for photos and posters, WebP/PNG for stickers (keeps transparency). */
export function drawThumb(source: CanvasImageSource, naturalWidth: number, naturalHeight: number, kind: MediaThumbKind): MediaThumb | null {
  if (!(naturalWidth > 0 && naturalHeight > 0)) return null;
  const box = kind === 'sticker' ? MEDIA_BOX.sticker : MEDIA_BOX.photo;
  let scale = 2;
  for (let attempt = 0; attempt < 3; attempt++, scale *= 0.7) {
    const g = fitGeometry(naturalWidth, naturalHeight, box, scale);
    const canvas = document.createElement('canvas');
    canvas.width = g.px.w; canvas.height = g.px.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, g.px.w, g.px.h);
    // A sticker keeps its alpha channel; a photo has none, so JPEG is smallest. Safari cannot encode WebP and answers PNG, which is fine too.
    const candidates = kind === 'sticker' ? [canvas.toDataURL('image/webp', 0.85), canvas.toDataURL('image/png')] : [canvas.toDataURL('image/jpeg', 0.78), canvas.toDataURL('image/jpeg', 0.6)];
    const thumb = candidates.find(isMediaThumb);
    if (thumb) return { kind, thumb, width: g.css.w, height: g.css.h };
  }
  return null;
}

/** A thumbnail of an image file (photo, sticker; animated ones give their first frame), or null when it cannot be decoded. */
export function thumbFromImage(blob: Blob, kind: 'image' | 'sticker'): Promise<MediaThumb | null> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    const done = (v: MediaThumb | null) => { URL.revokeObjectURL(url); resolve(v); };
    img.onload = () => { try { done(drawThumb(img, img.naturalWidth, img.naturalHeight, kind)); } catch { done(null); } };
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** A poster frame of a video file, or null when the webview cannot decode it. */
export function thumbFromVideo(blob: Blob): Promise<MediaThumb | null> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.muted = true; video.preload = 'auto'; video.playsInline = true;
    let finished = false;
    const done = (v: MediaThumb | null) => { if (finished) return; finished = true; clearTimeout(timer); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); resolve(v); };
    const timer = setTimeout(() => done(null), 10_000);
    const grab = () => { try { done(drawThumb(video, video.videoWidth, video.videoHeight, 'video')); } catch { done(null); } };
    video.onloadeddata = () => { if (video.duration > 0.5) { video.onseeked = grab; video.currentTime = Math.min(0.5, video.duration / 2); } else grab(); };
    video.onerror = () => done(null);
    video.src = url;
  });
}
