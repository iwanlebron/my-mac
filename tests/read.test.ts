import { expect, test } from "bun:test";
import { createRead } from "../src/utils/read";

test("overlapping reads share one request and reentry still fetches fresh data", async () => {
  let calls = 0;
  const source = createRead(async () => ++calls, 30_000);
  expect(source.preview()).toBeNull();
  expect(await Promise.all([source.read(), source.read()])).toEqual([1, 1]);
  expect(source.preview()).toBe(1);
  expect(await source.read()).toBe(2);
  expect(source.preview()).toBe(2);
  source.invalidate();
  expect(source.preview()).toBeNull();
});

test("late replies cannot overwrite a newer preview or release its in-flight request", async () => {
  const replies: Array<(value: number) => void> = [];
  const source = createRead(() => new Promise<number>((resolve) => replies.push(resolve)), 30_000);
  const first = source.read();
  source.invalidate();
  const second = source.read();
  source.invalidate();
  const latest = source.read();
  replies[0](1);
  await first;
  expect(source.read()).toBe(latest);
  replies[2](3);
  await latest;
  replies[1](2);
  await second;
  expect(source.preview()).toBe(3);
});

test("failed requests can be retried and previews are opt-in", async () => {
  let calls = 0;
  const source = createRead(async () => {
    if (++calls === 1) throw new Error("offline");
    return "online";
  });
  await expect(source.read()).rejects.toThrow("offline");
  expect(await source.read()).toBe("online");
  expect(source.preview()).toBeNull();
});
