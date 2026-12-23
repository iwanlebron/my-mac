import { expect, test } from "bun:test";
import { english } from "../src/en";
import {
  formatCountdownFromEpoch,
  formatCountdownFromIso,
  formatResetTimeFromEpoch,
  formatResetTimeFromIso,
  formatTokens,
  formatUptime,
} from "../src/utils/format";

test("English labels are populated and contain no untranslated Chinese text", () => {
  for (const [source, label] of Object.entries(english)) {
    expect(label.trim(), source).not.toBe("");
    expect(label, source).not.toMatch(/\p{Script=Han}/u);
  }
});

test("token counts use English compact units or the original Chinese units", () => {
  expect(formatTokens("en", 12_340)).toBe("12.34K");
  expect(formatTokens("en", 999_999)).toBe("1M");
  expect(formatTokens("en", 1_250_000_000)).toBe("1.25B");
  expect(formatTokens("zh-CN", 12_340)).toBe("1.234万");
  expect(formatTokens("zh-CN", 1_250_000_000)).toBe("12.5亿");
});

test("durations and reset times follow the selected language", () => {
  expect(formatUptime(90_000, "en")).toBe("1d 1h");
  expect(formatUptime(90_000, "zh-CN")).toBe("1天 1小时");
  const reset = Date.now() + 3_750_000;
  expect(formatCountdownFromEpoch("en", reset / 1000)).toBe("Resets in 1h 2m");
  expect(formatCountdownFromIso("zh-CN", new Date(reset).toISOString())).toBe("1小时 2分后重置");
  expect(formatCountdownFromIso("en", null)).toBe("Full quota available");
  expect(formatCountdownFromEpoch("en", 1)).toBe("Reset due");
  const sameDayNow = new Date(2026, 4, 10, 10, 0, 0).getTime();
  const sameDayReset = new Date(2026, 4, 10, 14, 30, 0).getTime();
  const nextDayReset = new Date(2026, 4, 12, 9, 15, 0).getTime();
  expect(formatResetTimeFromEpoch("zh-CN", sameDayReset / 1000, sameDayNow)).toBe("重置时间 14:30");
  expect(formatResetTimeFromEpoch("en", sameDayReset / 1000, sameDayNow)).toBe("Resets at 14:30");
  expect(formatResetTimeFromIso("zh-CN", new Date(nextDayReset).toISOString(), sameDayNow)).toContain("09:15");
  expect(formatResetTimeFromIso("en", null)).toBeUndefined();
});
