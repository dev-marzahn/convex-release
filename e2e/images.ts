import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PREFIX = 'convex-release-e2e';
export const BASE_IMAGE_VERSION = '9.9.9';

export function sh(cmd: string, args: string[], options: SpawnSyncOptions = {}): string {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${String(result.stderr ?? '').slice(-3000)}`);
  return String(result.stdout ?? '');
}
export const docker = (...args: string[]) => sh('docker', args);

const DOCKERFILE = readFileSync(join(ROOT, 'images/Dockerfile'), 'utf8');
export const BACKEND_IMAGE = /^ARG BACKEND_IMAGE=(\S+)$/m.exec(DOCKERFILE)![1]!;

export type Base = 'combined' | 'oneshot';

export function buildBaseImagesCarryingAppVersion() {
  sh('bun', ['run', 'build'], { cwd: ROOT });
  const input = DOCKERFILE.replaceAll(/^FROM \S+ AS (?:combined|oneshot)(?:-runtime)?$/gm, `$&\nENV APP_VERSION=${BASE_IMAGE_VERSION}`);
  for (const target of ['combined', 'combined-runtime', 'oneshot', 'oneshot-runtime']) {
    const tag = `${PREFIX}:${target}`;
    sh('docker', ['build', '-q', '-f', '-', '--target', target, '-t', tag, ROOT], { input });
    if (imageEnv(tag, 'APP_VERSION') !== BASE_IMAGE_VERSION) throw new Error(`${tag} doesn't carry APP_VERSION=${BASE_IMAGE_VERSION}`);
  }
}

export function imageEnv(tag: string, name: string): string | undefined {
  const env = JSON.parse(docker('image', 'inspect', '-f', '{{json .Config.Env}}', tag)) as string[];
  return env.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
}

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

export function packTarball(workspaceDir: string): string {
  const out = mkdtempSync(join(tmpdir(), `${PREFIX}-pack-`));
  sh('bun', ['pm', 'pack', '--destination', out, '--quiet'], { cwd: join(ROOT, workspaceDir) });
  const file = sh('ls', [out]).trim().split('\n')[0]!;
  return join(out, file);
}

export function buildApp(version: string, base: Base, tarballs: TarballsByPackage, pm?: PackageManager) {
  const context = mkdtempSync(join(tmpdir(), `${PREFIX}-${version}-`));
  const setup: PackageManagerSetup | undefined = pm && PACKAGE_MANAGERS[pm];
  try {
    cpSync(join(ROOT, 'e2e/apps', version), context, { recursive: true, filter: (src) => !src.includes('node_modules') });
    writeStandaloneManifest(context, tarballs, setup);
    for (const [file, content] of Object.entries(setup?.files ?? {})) writeFileSync(join(context, file), content);
    if (setup) writeLockfile(context, setup.lockCommand);
    writeFileSync(join(context, 'Dockerfile'), `FROM ${PREFIX}:${base}\n`);
    writeFileSync(join(context, '.dockerignore'), 'node_modules\n');
    const tag = appImage(pm ? `${version}-${pm}` : version, base);
    docker('build', pm ? '--progress=plain' : '-q', '-t', tag, context);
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
