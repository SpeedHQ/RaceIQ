import { expect, test } from "bun:test";
import { encodeTrackId } from "../../../src/driver-profile/corners/store";

test.each([
  ["42", "42"],
  ["../../etc", "_..%2F..%2Fetc"],
  ["a\\b:c", "a%5Cb%3Ac"],
  ["GP*", "GP%2A"],
  ["Spa 24h", "Spa%2024h"],
  ["con", "_con"],
  ["COM1.old", "_COM1.old"],
  ["console", "console"],
  ["track.", "track%2E"],
  ["", "_"],
])("track id %p becomes the folder name %p", (trackId, folder) => {
  expect(encodeTrackId(trackId)).toBe(folder);
});
