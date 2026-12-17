import test from "node:test";
import assert from "node:assert/strict";
import { formatPhoneDisplay } from "../runtime/src/plugins/whatsapp/shared/phone.ts";

// Contact search rows and the @mention suggestions show numbers like this instead of raw digits.
test("contact numbers are grouped by country code", () => {
  assert.equal(formatPhoneDisplay("5515997733281"), "+55 15 99773-3281");
  assert.equal(formatPhoneDisplay("5583987489478"), "+55 83 98748-9478");
  assert.equal(formatPhoneDisplay("15551234567"), "+1 555 123-4567");
  assert.equal(formatPhoneDisplay("351912345678"), "+351 912 345 678");
});
