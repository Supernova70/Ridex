export const UPDATE_REPOSITORY = {
  owner: 'Supernova70',
  repo: 'Ridex',
} as const;

const MAX_APK_BYTES = 250 * 1024 * 1024;
const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)$/;

export type UpdateRelease = {
  version: string;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
  apk: {
    url: string;
    size: number;
    sha256: string;
    name: string;
  };
};

type GithubAsset = {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  digest?: unknown;
  state?: unknown;
};

type GithubRelease = {
  tag_name?: unknown;
  html_url?: unknown;
  body?: unknown;
  published_at?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
};

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let i = 0; i < 3; i += 1) {
    const delta = a[i] - b[i];
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

export function parseGithubRelease(value: unknown): UpdateRelease {
  if (!value || typeof value !== 'object') throw new Error('GitHub returned an invalid release');
  const release = value as GithubRelease;
  if (release.draft === true || release.prerelease === true) {
    throw new Error('Only stable, published releases can be installed');
  }
  if (typeof release.tag_name !== 'string') throw new Error('Release has no version tag');
  const version = normalizeVersion(release.tag_name);
  const repositoryPath = `/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.repo}/releases`;
  if (typeof release.html_url !== 'string' || !isReleaseUrl(release.html_url, `${repositoryPath}/tag/${release.tag_name}`)) {
    throw new Error('Release page URL is invalid');
  }
  if (typeof release.published_at !== 'string' || Number.isNaN(Date.parse(release.published_at))) {
    throw new Error('Release publication date is invalid');
  }
  if (!Array.isArray(release.assets)) throw new Error('Release has no assets');

  const expectedName = `RideX-Companion-v${version}.apk`;
  const matches = release.assets.filter((candidate): candidate is GithubAsset => {
    return Boolean(candidate && typeof candidate === 'object' && candidate.name === expectedName);
  });
  if (matches.length !== 1) {
    throw new Error(`Release must contain exactly one ${expectedName}`);
  }

  const asset = matches[0];
  if (asset.state !== 'uploaded') throw new Error('Release APK has not finished uploading');
  if (typeof asset.browser_download_url !== 'string' || !isReleaseUrl(asset.browser_download_url, `${repositoryPath}/download/${release.tag_name}/${expectedName}`)) {
    throw new Error('Release APK URL is invalid');
  }
  if (typeof asset.size !== 'number' || !Number.isSafeInteger(asset.size)) {
    throw new Error('Release APK size is invalid');
  }
  if (asset.size < 1 || asset.size > MAX_APK_BYTES) throw new Error('Release APK size is unsafe');
  if (typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
    throw new Error('Release APK is missing GitHub SHA-256 metadata');
  }

  return {
    version,
    releaseUrl: release.html_url,
    notes: typeof release.body === 'string' ? release.body.slice(0, 10_000) : '',
    publishedAt: release.published_at,
    apk: {
      url: asset.browser_download_url,
      size: asset.size,
      sha256: asset.digest.slice('sha256:'.length).toLowerCase(),
      name: expectedName,
    },
  };
}

function parseVersion(value: string): [number, number, number] {
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) throw new Error(`Invalid semantic version: ${value}`);
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as [number, number, number];
  if (!parts.every(Number.isSafeInteger)) throw new Error(`Invalid semantic version: ${value}`);
  return parts;
}

function normalizeVersion(value: string): string {
  return parseVersion(value).join('.');
}

function isReleaseUrl(value: string, expectedPath: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com' &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      url.pathname === expectedPath;
  } catch {
    return false;
  }
}
