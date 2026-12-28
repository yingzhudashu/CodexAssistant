import { describe, expect, it } from "vitest";
import { EphemeralMediaStore, MAX_MEDIA_BYTES } from "../src/media.js";

describe("ephemeral media cache", () => {
  it("limits type, item size and total memory, and expires content", () => {
    let now = Date.parse("2026-12-28T00:00:00.000Z");
    const store = new EphemeralMediaStore(() => now);
    const stored = store.put("../phone/photo.png", "image/png", Buffer.from([1, 2, 3]));
    expect(stored).toMatchObject({ name: ".._phone_photo.png", mimeType: "image/png", byteLength: 3 });
    expect(store.get(stored!.id)?.bytes).toEqual(Buffer.from([1, 2, 3]));
    expect(store.put("bad.svg", "image/svg+xml", Buffer.from("<svg/>"))).toBeUndefined();
    expect(store.put("large.bin", "application/octet-stream", Buffer.alloc(MAX_MEDIA_BYTES + 1))).toBeUndefined();
    now += 30 * 60 * 1000;
    expect(store.get(stored!.id)).toBeUndefined();
    expect(store.size).toBe(0);
    expect(store.bytes).toBe(0);
  });
});
