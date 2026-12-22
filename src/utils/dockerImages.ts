import type { DockerImage } from "../types";

export interface ImageGroup extends Omit<DockerImage, "tag"> {
  references: string[];
}

// Docker emits one row per repository:tag. Keep the original order and size
// of each image, including images referenced by more than one repository.
export function groupDockerImages(rows: DockerImage[]): ImageGroup[] {
  const groups = new Map<string, ImageGroup>();
  for (const { id, repository, tag, size, created_since } of rows) {
    if (!id) continue;
    let image = groups.get(id);
    if (!image) {
      image = { id, repository, size, created_since, references: [] };
      groups.set(id, image);
    }
    if (!repository || repository === "<none>" || !tag || tag === "<none>") continue;
    const reference = `${repository}:${tag}`;
    if (!image.references.includes(reference)) image.references.push(reference);
  }
  return Array.from(groups.values());
}
