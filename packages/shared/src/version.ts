export const TARMAC_VERSION = '0.2.2';
export const MIN_SELF_UPDATE_AGENT_VERSION = '0.2.2';
export const DEFAULT_RELEASE_REPO = 'ACCSCI/Tarmac';

/** Parse a semantic version string (e.g. "0.2.2" or "v0.2.2-beta.1") into [major, minor, patch]. */
export function parseSemver(input: string): [number, number, number] | null {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?\s*$/i.exec(input);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Compare two semantic versions. Returns -1 when a < b, 0 when equal/unparseable, 1 when a > b. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return 0;
}

/** Determine whether a reported agent version is strictly older than the target version. */
export function isAgentOutdated(
  agentVersion: string | null | undefined,
  targetVersion = TARMAC_VERSION,
): boolean {
  if (!agentVersion || agentVersion.trim().length === 0) return false;
  if (!parseSemver(agentVersion) || !parseSemver(targetVersion)) return false;
  return compareSemver(agentVersion, targetVersion) < 0;
}

/** Determine whether the agent version supports /self-update & heartbeat pendingUpgrade. */
export function supportsSelfUpdate(agentVersion: string | null | undefined): boolean {
  if (!agentVersion || agentVersion.trim().length === 0) return false;
  if (!parseSemver(agentVersion)) return false;
  return compareSemver(agentVersion, MIN_SELF_UPDATE_AGENT_VERSION) >= 0;
}

/** Map (os, arch) to GitHub release archive asset metadata matching .github/workflows/release.yml. */
export function resolveReleaseAsset(
  os: string,
  arch: string,
): { target: string; ext: 'tar.gz' | 'zip'; fileName: string } | null {
  const normOs = os.trim().toLowerCase();
  const normArch = arch.trim().toLowerCase();
  const mappedArch =
    normArch === 'amd64' || normArch === 'x86_64' || normArch === 'x64'
      ? 'x64'
      : normArch === 'aarch64' || normArch === 'arm64'
        ? 'arm64'
        : null;

  if (!mappedArch) return null;

  if (normOs === 'linux') {
    const target = `linux-${mappedArch}`;
    return { target, ext: 'tar.gz', fileName: `tarmac-${target}.tar.gz` };
  }
  if (normOs === 'darwin' || normOs === 'macos') {
    const target = `darwin-${mappedArch}`;
    return { target, ext: 'tar.gz', fileName: `tarmac-${target}.tar.gz` };
  }
  if (normOs === 'win32' || normOs === 'windows') {
    if (mappedArch !== 'x64') return null;
    return { target: 'windows-x64', ext: 'zip', fileName: 'tarmac-windows-x64.zip' };
  }
  return null;
}

/** Build a GitHub Release archive download URL for a device OS/arch and optional version tag. */
export function buildReleaseArchiveUrl(
  os: string,
  arch: string,
  version?: string,
  repo = DEFAULT_RELEASE_REPO,
): string | null {
  const asset = resolveReleaseAsset(os, arch);
  if (!asset) return null;
  const trimmedRepo = repo.trim().replace(/^\/+|\/+$/g, '') || DEFAULT_RELEASE_REPO;
  const trimmedVer = version?.trim();
  if (!trimmedVer || trimmedVer.toLowerCase() === 'latest') {
    return `https://github.com/${trimmedRepo}/releases/latest/download/${asset.fileName}`;
  }
  const tag = trimmedVer.startsWith('v') ? trimmedVer : `v${trimmedVer}`;
  return `https://github.com/${trimmedRepo}/releases/download/${tag}/${asset.fileName}`;
}
