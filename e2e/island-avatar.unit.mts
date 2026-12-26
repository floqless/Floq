import test from 'node:test';
import assert from 'node:assert/strict';
import { needsThumbnail, thumbGeometry, AVATAR_ISLAND_MAX_CHARS } from '../src/lib/avatar-thumb.ts';
import { safeAvatar } from '../src/lib/island-contract.ts';

const png = (chars: number) => 'data:image/png;base64,' + 'A'.repeat(chars);

test('a small avatar goes through as it is, a big contact photo needs a thumbnail', () => {
  const small = png(10_000), big = png(AVATAR_ISLAND_MAX_CHARS + 5_000);
  assert.equal(safeAvatar(small), small);
  assert.equal(needsThumbnail(small), false);
  assert.equal(safeAvatar(big), null, 'the island still refuses a big image');
  assert.equal(needsThumbnail(big), true);
});

test('only valid inline images are thumbnailed (no remote URL, SVG or absurd size)', () => {
  assert.equal(needsThumbnail('https://pictures.example.test/a.jpg'), false);
  assert.equal(needsThumbnail('data:image/svg+xml;base64,' + 'A'.repeat(60_000)), false);
  assert.equal(needsThumbnail(png(5_000_000)), false);
  assert.equal(needsThumbnail(null), false);
});

test('thumbnail geometry: centered square crop, scaled down only', () => {
  assert.deepEqual(thumbGeometry(640, 480), { sx: 80, sy: 0, side: 480, out: 96 });
  assert.deepEqual(thumbGeometry(300, 900), { sx: 0, sy: 300, side: 300, out: 96 });
  assert.deepEqual(thumbGeometry(64, 64), { sx: 0, sy: 0, side: 64, out: 64 });
});
