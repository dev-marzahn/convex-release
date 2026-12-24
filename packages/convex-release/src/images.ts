import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import pkg from '../package.json' with { type: 'json' };
import type { Project } from './project.ts';

/** The default: the Convex backend plus the release entrypoint. */
export const IMAGE = `ghcr.io/dev-marzahn/convex-release:${imageTag(pkg.version)}`;
/** Releases to a separate backend and exits. */
export const ONESHOT_IMAGE = `ghcr.io/dev-marzahn/convex-release-oneshot:${imageTag(pkg.version)}`;

export function imageTag(packageVersion: string): string {
  return /-nightly\.\d+$/.test(packageVersion) ? 'nightly' : packageVersion;
}

export function packageVersionOfImage(imageVersion: string): string {
  const nightly = /^(?<minorLine>\d+\.\d+)\.(?<patch>\d+)\+(?<commitsSinceRelease>\d+)\.[0-9a-f]+$/.exec(imageVersion)?.groups;
  if (!nightly) return imageVersion;
  return `${nightly.minorLine}.${Number(nightly.patch) + 1}-nightly.${nightly.commitsSinceRelease}`;
}

/** `<name>:<version>` from the app's package.json, as Docker accepts it. */
export function appImageName(project: Project, suffix = ''): string {
  const manifest = JSON.parse(readFileSync(join(project.root, 'package.json'), 'utf8')) as { name?: string; version?: string };
  const name = (manifest.name ?? 'app')
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-');
  return `${name}${suffix}:${manifest.version ?? 'latest'}`;
}
