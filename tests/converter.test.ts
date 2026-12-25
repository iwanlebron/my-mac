import { expect, test } from "bun:test";
import {
  detectConverterHint,
  escapeJsonString,
  formatJson,
  parseDateTimeInput,
  parseTimestampInput,
  unescapeJsonString,
} from "../src/utils/converter";

test("formats, minifies, and deep-sorts JSON keys", () => {
  const raw = '{"b":2,"a":{"d":4,"c":3}}';
  const pretty = formatJson(raw, { indent: 2, sortKeys: true });
  expect(pretty.ok).toBe(true);
  if (pretty.ok) {
    expect(pretty.rootType).toBe("object");
    expect(pretty.itemCount).toBe(2);
    expect(pretty.output).toBe('{\n  "a": {\n    "c": 3,\n    "d": 4\n  },\n  "b": 2\n}');
  }

  const minified = formatJson(raw, { minify: true, sortKeys: true });
  expect(minified.ok).toBe(true);
  if (minified.ok) {
    expect(minified.output).toBe('{"a":{"c":3,"d":4},"b":2}');
  }

  const invalid = formatJson("{bad}");
  expect(invalid.ok).toBe(false);
});

test("escapes and unescapes JSON strings cleanly", () => {
  const original = '{"hello":"world"}';
  const escaped = escapeJsonString(original);
  expect(escaped).toBe('"{\\"hello\\":\\"world\\"}"');
  const unescaped = unescapeJsonString(escaped);
  expect(unescaped).toEqual({ ok: true, output: original });
});

test("parses Unix timestamps in seconds and milliseconds with auto-detection", () => {
  const fromSec = parseTimestampInput("1700000000", "auto");
  expect(fromSec.ok).toBe(true);
  if (fromSec.ok) {
    expect(fromSec.detectedUnit).toBe("s");
    expect(fromSec.epochSec).toBe(1700000000);
    expect(fromSec.epochMs).toBe(1700000000000);
    expect(fromSec.utcIso).toBe("2023-11-14T22:13:20.000Z");
  }

  const fromMs = parseTimestampInput("1700000000123", "auto");
  expect(fromMs.ok).toBe(true);
  if (fromMs.ok) {
    expect(fromMs.detectedUnit).toBe("ms");
    expect(fromMs.epochMs).toBe(1700000000123);
    expect(fromMs.utcIso).toBe("2023-11-14T22:13:20.123Z");
  }

  expect(parseTimestampInput("not-a-number").ok).toBe(false);
});

test("parses UTC date/time strings into Unix timestamps", () => {
  const parsed = parseDateTimeInput("2023-11-14 22:13:20", "utc");
  expect(parsed.ok).toBe(true);
  if (parsed.ok) {
    expect(parsed.epochSec).toBe(1700000000);
    expect(parsed.epochMs).toBe(1700000000000);
  }
});

test("detects JSON and timestamp clipboard hints", () => {
  expect(detectConverterHint('{"a": 1}')).toBe("json");
  expect(detectConverterHint("[1, 2, 3]")).toBe("json");
  expect(detectConverterHint("1700000000")).toBe("timestamp");
  expect(detectConverterHint("1700000000123")).toBe("timestamp");
  expect(detectConverterHint("hello world")).toBeNull();
});
