import type { ReleaseInfo } from '~/types'
import ky from 'ky'
import { compareVersions, isSingBoxVersion } from '~/utils'

const METACUBEX_MIHOMO_REPOSITORY_URL = 'repos/MetaCubeX/mihomo'
const VERNESONG_MIHOMO_REPOSITORY_URL = 'repos/vernesong/mihomo'
const RELEASE_CACHE_TTL = 60 * 60 * 1000

type BackendReleaseChannel = 'alpha' | 'beta' | 'meta' | 'stable'

interface ReleaseAPIResponse {
  tag_name: string
  body: string | null
  assets: { name: string }[]
  published_at: string
  draft: boolean
  prerelease: boolean
}

interface ReleaseCacheEntry {
  expiresAt: number
  releases: Promise<ReleaseAPIResponse[]>
}

const releaseCache = new Map<string, ReleaseCacheEntry>()
let githubCooldown: { until: number; error: unknown } | undefined

export function useGithubAPI() {
  const runtimeConfig = useRuntimeConfig()
  const headers = new Headers()
  headers.set('Accept', 'application/vnd.github+json')

  const injectedToken =
    typeof window !== 'undefined'
      ? window.metacubexd?.githubToken ||
        window.__METACUBEXD_CONFIG__?.githubToken
      : undefined
  const token =
    injectedToken ||
    (runtimeConfig.public.githubToken as string | undefined) ||
    import.meta.env.VITE_APP_GH_TOKEN
  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  return ky.create({
    prefix: 'https://api.github.com',
    headers,
  })
}

function isAsciiWord(char: string | undefined): boolean {
  if (!char) return false
  const lower = char.toLowerCase()
  return (
    (lower >= 'a' && lower <= 'z') ||
    (char >= '0' && char <= '9') ||
    char === '_'
  )
}

function backendVersionParts(currentVersion: string): {
  channel: Exclude<BackendReleaseChannel, 'stable'> | undefined
  suffix: string
} {
  const value = currentVersion.toLowerCase()
  let best:
    | {
        index: number
        channel: Exclude<BackendReleaseChannel, 'stable'>
        suffix: string
      }
    | undefined

  for (const channel of ['alpha', 'beta', 'meta'] as const) {
    let index = value.indexOf(channel)
    while (index !== -1) {
      const hasBoundary = index === 0 || !isAsciiWord(value[index - 1])
      let suffixStart = index + channel.length
      if (value[suffixStart] === '-') suffixStart++
      const hasSuffix =
        suffixStart < value.length && value[suffixStart]!.trim() !== ''
      if (hasBoundary && hasSuffix) {
        let suffixEnd = suffixStart
        while (suffixEnd < value.length && value[suffixEnd]!.trim() !== '') {
          suffixEnd++
        }
        const candidate = {
          index,
          channel,
          suffix: currentVersion.slice(suffixStart, suffixEnd),
        }
        if (!best || candidate.index < best.index) best = candidate
        break
      }
      index = value.indexOf(channel, index + channel.length)
    }
  }

  return best
    ? { channel: best.channel, suffix: best.suffix }
    : { channel: undefined, suffix: '' }
}

function resolveBackendReleaseTarget(currentVersion: string): {
  channel: BackendReleaseChannel
  repositoryURL: string
  versionSuffix: string
} {
  const { channel, suffix } = backendVersionParts(currentVersion)

  return {
    channel: channel ?? 'stable',
    repositoryURL: currentVersion.toLowerCase().includes('-smart-')
      ? VERNESONG_MIHOMO_REPOSITORY_URL
      : METACUBEX_MIHOMO_REPOSITORY_URL,
    versionSuffix: suffix,
  }
}

function isStableRelease(release: ReleaseAPIResponse) {
  const tagName = release.tag_name.toLowerCase()

  return (
    !release.prerelease &&
    !tagName.includes('alpha') &&
    !tagName.includes('prerelease')
  )
}

function isAlphaRelease(release: ReleaseAPIResponse) {
  const tagName = release.tag_name.toLowerCase()

  return tagName.includes('alpha') || tagName.includes('prerelease')
}

function isRelease(value: unknown): value is ReleaseAPIResponse {
  if (!value || typeof value !== 'object') return false
  const release = value as ReleaseAPIResponse
  return (
    typeof release.tag_name === 'string' &&
    (release.body === null || typeof release.body === 'string') &&
    typeof release.published_at === 'string' &&
    typeof release.draft === 'boolean' &&
    typeof release.prerelease === 'boolean' &&
    Array.isArray(release.assets) &&
    release.assets.every((asset) => asset && typeof asset.name === 'string')
  )
}

async function cachedReleaseRequest(
  githubAPI: ReturnType<typeof useGithubAPI>,
  path: string,
  count?: number,
) {
  const url = count === undefined ? path : `${path}?per_page=${count}`
  const cached = releaseCache.get(url)
  if (cached && cached.expiresAt > Date.now()) return cached.releases
  if (githubCooldown && githubCooldown.until > Date.now())
    throw githubCooldown.error

  let expiresAt = 0
  try {
    expiresAt = Number(sessionStorage.getItem(url)) || 0
  } catch {
    // Storage is optional when browsing with persistence disabled.
  }
  const reuse =
    expiresAt > Date.now() && expiresAt <= Date.now() + RELEASE_CACHE_TTL
  const request = githubAPI
    .get(url, { cache: reuse ? 'force-cache' : 'reload', retry: 0 })
    .json<ReleaseAPIResponse | ReleaseAPIResponse[]>()
    .then((response) => {
      const data = (Array.isArray(response) ? response : [response]).filter(
        (release) => !release?.draft,
      )
      if (!data.every(isRelease))
        throw new Error('Invalid GitHub releases response')
      if (!reuse) {
        expiresAt = Date.now() + RELEASE_CACHE_TTL
        try {
          sessionStorage.setItem(url, String(expiresAt))
        } catch {
          // The in-memory cache still covers this page load.
        }
      }
      entry.expiresAt = expiresAt
      return data
    })
    .catch((error) => {
      releaseCache.delete(url)
      const response = error?.response as Response | undefined
      if (response && (response.status === 403 || response.status === 429)) {
        const headers = response.headers
        const retryAfter = Number(headers.get('retry-after')) * 1000
        const reset =
          headers.get('x-ratelimit-remaining') === '0'
            ? Number(headers.get('x-ratelimit-reset')) * 1000
            : 0
        githubCooldown = {
          until: Math.max(
            githubCooldown?.until ?? 0,
            reset || 0,
            Date.now() + (retryAfter || 60_000),
          ),
          error,
        }
      }
      throw error
    })
  const entry = { expiresAt: Infinity, releases: request }
  releaseCache.set(url, entry)
  return request
}

async function latestStableRelease(
  githubAPI: ReturnType<typeof useGithubAPI>,
  repositoryURL: string,
) {
  const releases = await cachedReleaseRequest(
    githubAPI,
    `${repositoryURL}/releases`,
    20,
  )
  return (
    releases.find(
      (release) =>
        isStableRelease(release) && /^v?\d+\.\d+\.\d+$/.test(release.tag_name),
    ) ??
    (
      await cachedReleaseRequest(githubAPI, `${repositoryURL}/releases/latest`)
    )[0]
  )
}

export async function frontendReleaseAPI(currentVersion: string) {
  const release = await latestStableRelease(
    useGithubAPI(),
    'repos/MetaCubeX/metacubexd',
  )
  if (!release) return { isUpdateAvailable: false }

  return {
    isUpdateAvailable: compareVersions(release.tag_name, currentVersion) > 0,
    changelog: release.body ?? '',
  }
}

export async function backendReleaseAPI(currentVersion: string) {
  if (isSingBoxVersion(currentVersion)) return { isUpdateAvailable: false }

  const { channel, repositoryURL, versionSuffix } =
    resolveBackendReleaseTarget(currentVersion)

  if (channel === 'beta') return { isUpdateAvailable: false }
  const githubAPI = useGithubAPI()
  let release: ReleaseAPIResponse | undefined
  if (channel === 'alpha') {
    const releases = await cachedReleaseRequest(
      githubAPI,
      `${repositoryURL}/releases`,
      20,
    )
    release = releases.find(
      (release) => release.tag_name === 'Prerelease-Alpha',
    )
    release ??= (
      await cachedReleaseRequest(
        githubAPI,
        `${repositoryURL}/releases/tags/Prerelease-Alpha`,
      )
    )[0]
  } else {
    release = await latestStableRelease(githubAPI, repositoryURL)
  }
  if (!release) return { isUpdateAvailable: false }

  return {
    isUpdateAvailable:
      channel === 'stable'
        ? compareVersions(release.tag_name, currentVersion) > 0
        : !release.assets.some(({ name }) => name.includes(versionSuffix)),
    changelog: release.body ?? '',
  }
}

function toReleaseInfo(
  release: ReleaseAPIResponse,
  isCurrent: boolean,
): ReleaseInfo {
  return {
    version: release.tag_name,
    changelog: release.body ?? '',
    publishedAt: release.published_at,
    isCurrent,
  }
}

export async function fetchFrontendReleasesAPI(
  currentVersion: string,
  count: number = 10,
): Promise<ReleaseInfo[]> {
  const releases = await cachedReleaseRequest(
    useGithubAPI(),
    'repos/MetaCubeX/metacubexd/releases',
    Math.max(20, count),
  )

  return releases
    .slice(0, count)
    .map((release) =>
      toReleaseInfo(release, release.tag_name === currentVersion),
    )
}

export async function fetchBackendReleasesAPI(
  currentVersion: string,
  count: number = 10,
): Promise<ReleaseInfo[]> {
  if (isSingBoxVersion(currentVersion)) return []
  const { channel, repositoryURL, versionSuffix } =
    resolveBackendReleaseTarget(currentVersion)
  if (channel === 'beta') return []
  const releases = await cachedReleaseRequest(
    useGithubAPI(),
    `${repositoryURL}/releases`,
    Math.max(20, channel === 'alpha' ? count * 2 : count),
  )

  return releases
    .filter(channel === 'alpha' ? isAlphaRelease : isStableRelease)
    .slice(0, count)
    .map((release) =>
      toReleaseInfo(
        release,
        channel === 'stable'
          ? release.tag_name === currentVersion
          : release.assets.some(({ name }) => name.includes(versionSuffix)),
      ),
    )
}
