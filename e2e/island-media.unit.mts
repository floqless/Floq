import test from 'node:test';
import assert from 'node:assert/strict';
import { fitGeometry, isMediaThumb, MEDIA_BOX } from '../src/lib/avatar-thumb.ts';
import { capAttention, safeMedia, safeThumb, MAX_MEDIA_THUMB_CHARS } from '../src/lib/island-contract.ts';

const jpeg = (chars: number) => 'data:image/jpeg;base64,' + 'A'.repeat(chars);
const note = (media: unknown) => ({ kind: 'notification', id: 'n1', createdAt: 'x', notification: { id: 'n1', title: 'Maria', body: 'Photo', plugin: { id: 'whatsapp', name: 'WhatsApp', subtitle: null, avatar: null, actions: [], media } } });
const mediaOf = (item: unknown) => (capAttention([note((item as { m: unknown }).m) as never])[0] as unknown as { notification: { plugin: { media: unknown } } }).notification.plugin.media;

test('a thumbnail is a strict inline png, jpeg or webp up to the cap', () => {
  assert.equal(safeThumb(jpeg(MAX_MEDIA_THUMB_CHARS - 30)), jpeg(MAX_MEDIA_THUMB_CHARS - 30));
  assert.equal(safeThumb(jpeg(MAX_MEDIA_THUMB_CHARS)), null, 'too long');
  assert.equal(safeThumb('data:image/svg+xml;base64,AAAA'), null);
  assert.equal(safeThumb('data:image/gif;base64,AAAA'), null);
  assert.equal(safeThumb('https://example.com/a.jpg'), null);
  assert.equal(safeThumb('data:image/png;base64,AA" onerror="x'), null);
  assert.equal(isMediaThumb(jpeg(100)), true);
});

test('media without a usable thumbnail or size is dropped; the caption is capped', () => {
  const ok = { kind: 'image', thumb: jpeg(500), width: 220, height: 124, caption: 'olha isso' };
  assert.deepEqual(safeMedia(ok), ok);
  assert.equal(safeMedia({ ...ok, kind: 'document' }), null);
  assert.equal(safeMedia({ ...ok, thumb: null }), null);
  assert.equal(safeMedia({ ...ok, width: 0 }), null);
  assert.equal(safeMedia({ ...ok, height: 9999 }), null);
  assert.equal(safeMedia(null), null);
  assert.equal(safeMedia({ ...ok, caption: '  ' })?.caption, null);
  assert.ok((safeMedia({ ...ok, caption: 'x'.repeat(1000) })?.caption?.length ?? 0) <= 240);
});

test('the snapshot never carries the message id of the media', () => {
  const out = mediaOf({ m: { kind: 'sticker', id: 'false_551199_ABC', thumb: jpeg(300), width: 96, height: 96, caption: null } }) as Record<string, unknown>;
  assert.equal(out.id, undefined);
  assert.equal(out.kind, 'sticker');
  assert.equal(mediaOf({ m: { kind: 'image', id: 'x', thumb: undefined, width: 10, height: 10 } }), null, 'no thumbnail yet: the card keeps its text');
});

test('thumbnail sizing keeps the aspect ratio inside the box and never enlarges', () => {
  assert.deepEqual(fitGeometry(4000, 3000, MEDIA_BOX.photo), { css: { w: 213, h: 160 }, px: { w: 426, h: 320 } });
  assert.deepEqual(fitGeometry(3000, 4000, MEDIA_BOX.photo), { css: { w: 120, h: 160 }, px: { w: 240, h: 320 } });
  assert.deepEqual(fitGeometry(512, 512, MEDIA_BOX.sticker), { css: { w: 96, h: 96 }, px: { w: 192, h: 192 } });
  assert.deepEqual(fitGeometry(100, 50, MEDIA_BOX.photo), { css: { w: 100, h: 50 }, px: { w: 100, h: 50 } }, 'a small source stays small');
  assert.deepEqual(fitGeometry(320, 160, MEDIA_BOX.photo), { css: { w: 220, h: 110 }, px: { w: 320, h: 160 } }, 'the pixel size is capped by the source, not the 2x ideal');
});
