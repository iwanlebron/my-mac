import { expect, test } from "bun:test";
import { groupDockerImages } from "../src/utils/dockerImages";

const row = (id: string, repository: string, tag: string) => ({
  id, repository, tag, size: "184MB", created_since: "1 hour ago",
});

test("groups tags by full image ID, preserving order and counting the size once", () => {
  const first = "sha256:fff945278a831";
  const second = "sha256:fff945278a832";
  const images = groupDockerImages([
    row(first, "aiot", "1.0.0"),
    row(second, "aiot-base", "arm64"),
    row(first, "aiot", "latest"),
    row(second, "aiot-base", "latest"),
  ]);
  expect(images.map((image) => image.id)).toEqual([first, second]);
  expect(images[0].size).toBe("184MB");
  expect(images[0].references).toEqual(["aiot:1.0.0", "aiot:latest"]);
  expect(images[1].references).toEqual(["aiot-base:arm64", "aiot-base:latest"]);
});

test("preserves aliases across repositories and deduplicates repeated references", () => {
  const images = groupDockerImages([
    row("a", "registry:5000/web", "latest"),
    row("a", "web", "latest"),
    row("a", "web", "latest"),
  ]);
  expect(images).toHaveLength(1);
  expect(images[0].references).toEqual(["registry:5000/web:latest", "web:latest"]);
});

test("keeps untagged images distinct without inventing a <none>:<none> reference", () => {
  expect(groupDockerImages([])).toEqual([]);
  const images = groupDockerImages([row("a", "<none>", "<none>"), row("b", "<none>", "<none>")]);
  expect(images.map((image) => [image.id, image.references])).toEqual([["a", []], ["b", []]]);
});
