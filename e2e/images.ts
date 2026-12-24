import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PREFIX = 'convex-release-e2e';

export function sh(cmd: string, args: string[], options: SpawnSyncOptions = {}): string {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${String(result.stderr ?? '').slice(-3000)}`);
  return String(result.stdout ?? '');
}
export const docker = (...args: string[]) => sh('docker', args);

const DOCKERFILE = join(ROOT, 'images/Dockerfile');
export const BACKEND_IMAGE = /^ARG BACKEND_IMAGE=(\S+)$/m.exec(readFileSync(DOCKERFILE, 'utf8'))![1]!;

export type Base = 'combined' | 'oneshot';
export type BaseTarget = Base | `${Base}-runtime`;

const baseImage = (target: BaseTarget) => `${PREFIX}:${target}`;

export function buildBaseImages() {
  for (const target of ['combined', 'combined-runtime', 'oneshot', 'oneshot-runtime'] satisfies BaseTarget[])
    docker('build', '-q', '-f', DOCKERFILE, '--target', target, '-t', baseImage(target), ROOT);
}

interface ImageConfig {
  Env: string[];
  Labels: Record<string, string>;
  OnBuild: string[];
}

const imageConfig = (tag: string) => JSON.parse(docker('image', 'inspect', '-f', '{{json .Config}}', tag)) as ImageConfig;

export function imageEnv(tag: string, name: string): string | undefined {
  return imageConfig(tag)
    .Env.find((entry) => entry.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

export const imageLabel = (tag: string, name: string): string | undefined => imageConfig(tag).Labels[name];

export function stampBaseImage(target: BaseTarget, version: string): string {
  const source = baseImage(target);
  const stamped = `${source}-${version.replace('+', '_')}`;
  const keepBuildStepsThatCommitDrops = imageConfig(source).OnBuild.flatMap((step) => ['--change', `ONBUILD ${step}`]);
  const container = docker('create', source).trim();
  try {
    const versionChanges = ['--change', `ENV APP_VERSION=${version}`, '--change', `LABEL org.opencontainers.image.version=${version}`];
    docker('commit', ...versionChanges, ...keepBuildStepsThatCommitDrops, container, stamped);
  } finally {
    docker('rm', '-v', container);
  }
  return stamped;
}

export const ownDockerfile = (runtimeImage: string) => [
  'FROM oven/bun:1.4.4 AS deps',
  'WORKDIR /app',
  'COPY . .',
  'RUN bun install',
  `FROM ${runtimeImage} AS bundle`,
  'COPY --from=deps /app /app',
  'WORKDIR /app',
  'RUN node_modules/.bin/convex-release bundle /convex/app',
  `FROM ${runtimeImage}`,
  'COPY --from=bundle /convex/app/ /convex/app/',
];

export const appImage = (version: string, base: Base = 'combined') => `${PREFIX}-app:${version}${base === 'oneshot' ? '-oneshot' : ''}`;

export function buildAppFromDockerfile(version: string, base: Base, dockerfile: string[]) {
  sh('docker', ['build', '-q', '-t', appImage(version, base), '-'], { input: dockerfile.join('\n') });
}

interface PackageManagerSetup {
  lockCommand: string;
  packageManager?: string;
  files?: Record<string, string>;
  peers?: Record<string, string>;
}

const PEERS_YARN_DOES_NOT_INSTALL = { 'convex-helpers': '^0.1.115' };

export const PACKAGE_MANAGERS = {
  npm: { lockCommand: 'npm install --package-lock-only --no-audit --no-fund' },
  pnpm: {
    lockCommand: 'corepack pnpm install --lockfile-only',
    packageManager: 'pnpm@12.18.0',
    files: { 'pnpm-workspace.yaml': 'allowBuilds:\n  esbuild: true\n' },
  },
  yarn1: { lockCommand: 'corepack yarn install --ignore-scripts', packageManager: 'yarn@1.22.22', peers: PEERS_YARN_DOES_NOT_INSTALL },
  yarn4: {
    lockCommand: 'corepack yarn install --mode=update-lockfile',
    packageManager: 'yarn@4.18.1',
    files: { '.yarnrc.yml': 'nodeLinker: node-modules\n' },
    peers: PEERS_YARN_DOES_NOT_INSTALL,
  },
} satisfies Record<string, PackageManagerSetup>;
export type PackageManager = keyof typeof PACKAGE_MANAGERS;

export type TarballsByPackage = Record<string, string>;

const PACKAGE_DIR = 'packages/convex-release';

export function packTarball(workspaceDir: string, checkout = ROOT): string {
  const out = mkdtempSync(join(tmpdir(), `${PREFIX}-pack-`));
  sh('bun', ['pm', 'pack', '--destination', out, '--quiet'], { cwd: join(checkout, workspaceDir) });
  const file = sh('ls', [out]).trim().split('\n')[0]!;
  return join(out, file);
}

export function packPackageAs(version: string): string {
  const checkout = mkdtempSync(join(tmpdir(), `${PREFIX}-checkout-`));
  try {
    cpSync(ROOT, checkout, { recursive: true, filter: (src) => !['node_modules', 'dist', '.git'].includes(basename(src)) });
    sh('bun', ['install', '--frozen-lockfile'], { cwd: checkout });
    const manifest = join(checkout, PACKAGE_DIR, 'package.json');
    writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(readFileSync(manifest, 'utf8')) as object), version }));
    sh('bun', ['run', 'build'], { cwd: join(checkout, PACKAGE_DIR) });
    return packTarball(PACKAGE_DIR, checkout);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
}

interface AppBuild {
  base: Base;
  tarballs: TarballsByPackage;
  name?: string;
  dockerfile?: string[];
  pm?: PackageManager;
}

export function buildApp(fixture: string, { base, tarballs, name = fixture, dockerfile = [`FROM ${baseImage(base)}`], pm }: AppBuild) {
  const context = mkdtempSync(join(tmpdir(), `${PREFIX}-${name}-`));
  const setup: PackageManagerSetup | undefined = pm && PACKAGE_MANAGERS[pm];
  try {
    cpSync(join(ROOT, 'e2e/apps', fixture), context, { recursive: true, filter: (src) => !src.includes('node_modules') });
    writeStandaloneManifest(context, tarballs, setup);
    for (const [file, content] of Object.entries(setup?.files ?? {})) writeFileSync(join(context, file), content);
    if (setup) writeLockfile(context, setup.lockCommand);
    writeFileSync(join(context, 'Dockerfile'), dockerfile.join('\n'));
    writeFileSync(join(context, '.dockerignore'), 'node_modules\n');
    docker('build', '--progress=plain', '-t', appImage(name, base), context);
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

interface AppManifest {
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function writeStandaloneManifest(context: string, tarballs: TarballsByPackage, setup: PackageManagerSetup | undefined) {
  const { catalog } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { catalog: Record<string, string> };
  const file = join(context, 'package.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as AppManifest;
  const standalone = (dependencies: Record<string, string> = {}) =>
    Object.fromEntries(
      Object.entries(dependencies).map(([name, range]) => {
        if (range === 'workspace:*') return [name, copyTarball(name, context, tarballs)];
        if (range === 'catalog:') return [name, catalog[name]!];
        return [name, range];
      }),
    );
  const result: AppManifest = {
    ...manifest,
    dependencies: { ...standalone(manifest.dependencies), ...setup?.peers },
    devDependencies: standalone(manifest.devDependencies),
    ...(setup?.packageManager ? { packageManager: setup.packageManager } : {}),
  };
  writeFileSync(file, JSON.stringify(result, null, 2));
}

function copyTarball(name: string, context: string, tarballs: TarballsByPackage): string {
  const tarball = tarballs[name];
  if (!tarball) throw new Error(`a fixture app depends on workspace package ${name}, which the e2e doesn't pack`);
  const file = `${name.replace(/^@[^/]+\//, '')}.tgz`;
  cpSync(tarball, join(context, file));
  return `file:./${file}`;
}

function writeLockfile(context: string, lockCommand: string) {
  const giveFilesBackToHostUser = process.getuid ? ` && chown -R ${process.getuid()}:${process.getgid!()} /app` : '';
  const command = `${lockCommand}${giveFilesBackToHostUser}`;
  docker('run', '--rm', '-v', `${context}:/app`, '-w', '/app', '-e', 'COREPACK_ENABLE_DOWNLOAD_PROMPT=0', 'node:24-trixie-slim', 'sh', '-c', command);
  rmSync(join(context, 'node_modules'), { recursive: true, force: true });
}
