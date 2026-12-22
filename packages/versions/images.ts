import { site } from "@catalyst/site";
import { cluster } from "@catalyst/core/cluster";
import {
  images,
  postgresImages,
  type ImageEntry,
  type ImageKey,
  type PostgresMajor,
} from "./versions";

export function mirrorRepository(name: ImageEntry["name"]): string {
  if (cluster.imageSource === "upstream") {
    return name;
  }

  for (const [registry, prefix] of Object.entries(site.mirror.prefixes)) {
    if (name.startsWith(`${registry}/`)) {
      return `${site.mirror.host}/${prefix}/${name.slice(registry.length + 1)}`;
    }
  }

  throw new Error(`No mirror prefix for ${name}`);
}

export function mirrorParameters(
  repositories: Readonly<Record<string, ImageEntry["name"]>>,
): Record<string, string> {
  if (cluster.imageSource === "upstream") {
    return {};
  }

  return Object.fromEntries(
    Object.entries(repositories).map(([key, name]) => [
      key,
      mirrorRepository(name),
    ]),
  );
}

function renderImage(entry: ImageEntry): string {
  const mirrored = cluster.imageSource === "mirror" && entry.mirrored;
  const repository = mirrored ? mirrorRepository(entry.name) : entry.name;

  return `${repository}:${entry.tag}`;
}

export function image(key: ImageKey): string {
  return renderImage(images[key]);
}

export function upstreamImage(key: ImageKey): string {
  const entry = images[key];

  return `${entry.name}:${entry.tag}`;
}

export const postgresImageUid = 70;

export function postgresImage(major: PostgresMajor): string {
  return renderImage(postgresImages[major]);
}
