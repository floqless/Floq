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
