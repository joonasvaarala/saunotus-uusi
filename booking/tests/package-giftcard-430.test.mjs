import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('booking_430: order-gift.js näyttää automaattisesti lisätyt paketin lisäpalvelut (FI/EN)', () => {
  const src = fs.readFileSync(new URL('../shop/src/order-gift.js', import.meta.url), 'utf8');
  assert.match(src, /r\.added_addons/);
  assert.match(src, /Pakettiin kuuluva lisäpalvelu lisättiin varaukseen:/);
  assert.match(src, /Included package add-on added to your booking:/);
});
