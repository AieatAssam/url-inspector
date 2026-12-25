import { stripTrackingParams, extractTrackingParams } from './urlCleaner'

/** Headers worth surfacing in advanced mode */
const INTERESTING_HEADERS = [
  'content-type', 'content-length', 'server', 'cache-control',
  'x-cache-status', 'x-final-url', 'x-proxy-time',
  'set-cookie', 'strict-transport-security', 'x-frame-options',
  'x-content-type-options', 'referrer-policy',
]

const STATUS_MEANINGS: Record<number, string> = {
  200: 'OK \u2014 request succeeded',
  201: 'Created \u2014 resource created',
  204: 'No Content \u2014 request succeeded, no body',
  301: 'Moved Permanently \u2014 resource has a new URL, update bookmarks',
  302: 'Found \u2014 temporary redirect',
  303: 'See Other \u2014 redirect to another resource via GET',
  304: 'Not Modified \u2014 cached version is still valid',
  307: 'Temporary Redirect \u2014 repeat the request at the new URL',
  308: 'Permanent Redirect \u2014 resource has a new permanent URL',
  400: 'Bad Request \u2014 server could not understand the request',
  401: 'Unauthorized \u2014 authentication required',
  403: 'Forbidden \u2014 access denied',
  404: 'Not Found \u2014 resource does not exist',
  429: 'Too Many Requests \u2014 rate limited',
  500: 'Internal Server Error \u2014 server encountered an error',
  502: 'Bad Gateway \u2014 upstream server error',
  503: 'Service Unavailable \u2014 server is temporarily overloaded',
}

function hopHeaders(response: Response): Record<string, string> {
  const result: Record<string, string> = {}
  for (const key of INTERESTING_HEADERS) {
    const val = response.headers.get(key)
    if (val) result[key] = val
  }
  return result
}

export interface Hop {
  url: string
  statusCode: number
  statusText: string
  timingMs: number
  location: string | null
  error?: string
  isFinal: boolean
  synthetic?: boolean
  headers?: Record<string, string>
  statusMeaning?: string
}

const CORS_PROXY = 'https://api.codetabs.com/v1/proxy/?quest='

// Resolver state: tracks remaining unshorten.me calls (10/hr limit)
// Updated after each resolver call; we track it here across inspections
let resolverCallCount = 0
let resolverRemainingCount = 0

// Unshorten.me API called through codetabs (codetabs adds CORS headers)
const UNSHORTEN_API = 'https://api.codetabs.com/v1/proxy/?quest=https://unshorten.me/json/'

const SHORTENER_DOMAINS = [
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd',
  'buff.ly', 'shorturl.at', 'tiny.cc', 'bl.ink', 'lnkd.in', 'rb.gy',
  'rebrand.ly', 'cutt.ly', 'shorte.st', 'v.gd', 'clicky.me',
  'share.google', 'flip.it', 'flipboard.com',
]

/** Known URL wrapper patterns that use query params to store the real destination */
interface WrapperPattern {
  hostname: string
  pathPattern: RegExp
  param: string
  label: string
}

const URL_WRAPPERS: WrapperPattern[] = [
  { hostname: 'www.google.com', pathPattern: /^\/url\b/, param: 'q', label: 'Google Link' },
  { hostname: 'google.com',    pathPattern: /^\/url\b/, param: 'q', label: 'Google Link' },
  { hostname: 'l.facebook.com', pathPattern: /^\/l\.php\b/, param: 'u', label: 'Facebook Link' },
  { hostname: 'out.reddit.com', pathPattern: /./, param: 'url', label: 'Reddit Outbound' },
  { hostname: 'www.linkedin.com', pathPattern: /^\/feed\/update\//, param: 'url', label: 'LinkedIn Feed' },
  { hostname: 'linkedin.com', pathPattern: /^\/feed\/update\//, param: 'url', label: 'LinkedIn Feed' },
]

export function isShortUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.replace('www.', '')
    return SHORTENER_DOMAINS.includes(hostname)
  } catch {
    return false
  }
}

export function countTrackingParams(url: string): number {
  return extractTrackingParams(url).length
}

/**
 * Detect if a URL is a known URL wrapper and extract the real destination.
 */
export function unwrapUrl(url: string): { wrapper: WrapperPattern; destination: string } | null {
  try {
    const parsed = new URL(url)
    const hostname = parsed.hostname

    for (const pattern of URL_WRAPPERS) {
      if (pattern.hostname === hostname && pattern.pathPattern.test(parsed.pathname)) {
        const destination = parsed.searchParams.get(pattern.param)
        if (destination) {
          return { wrapper: pattern, destination }
        }
      }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Resolve a short URL via unshorten.me through the codetabs proxy.
 * Updates the remaining calls count from the response.
 */
async function resolveViaUnshorten(shortUrl: string): Promise<{ url: string; remaining: number } | null> {
  try {
    const encoded = encodeURIComponent(shortUrl)
    const response = await fetchWithTimeout(`${UNSHORTEN_API}${encoded}`, {
      method: 'GET',
      mode: 'cors',
    }, 8000)
    if (!response.ok) return null
    const text = await response.text()
    const jsonMatch = text.match(/\{[^{}]*\}/)
    if (!jsonMatch) return null
    const data = JSON.parse(jsonMatch[0])
    // An echoed or still-short URL means the link wasn't resolved
    if (data.success && httpUrl(data.resolved_url) && !isShortUrl(data.resolved_url)) {
      resolverCallCount++
      resolverRemainingCount = data.remaining_calls ?? 0
      return { url: data.resolved_url, remaining: resolverRemainingCount }
    }
    return null
  } catch {
    return null
  }
}

// Realistic User-Agent to avoid 403 blocks from URL shorteners and link services
const FAKE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs = 10000): Promise<Response> {
  // Left running after the headers arrive so that it also covers reading the body
  const controller = new AbortController()
  setTimeout(() => controller.abort(), timeoutMs)
  return fetch(url, {
    ...options,
    signal: controller.signal,
    headers: Object.assign({ 'User-Agent': FAKE_UA }, options.headers as Record<string, string> ?? {}),
  })
}

function isTimeout(err: unknown): boolean {
  return (err as Error | undefined)?.name === 'AbortError'
}

function httpUrl(value: string | null | undefined): string | null {
  return value && /^https?:\/\//i.test(value) && URL.canParse(value) ? value : null
}

function sameUrl(a: string, b: string): boolean {
  const normalize = (u: string) => u.replace(/\/$/, '')
  return normalize(a) === normalize(b)
}

/** Work out where the proxy ended up, from its x-final-url header or the page's own og:url / canonical URL. */
async function findFinalUrl(response: Response, currentUrl: string): Promise<{ url: string; meaning: string } | { issue: string }> {
  const headerUrl = httpUrl(response.headers.get('x-final-url'))
  if (headerUrl) {
    return { url: headerUrl, meaning: 'Redirect resolved via CORS proxy \u2014 final URL from proxy header' }
  }

  let chunk = ''
  try {
    const reader = response.clone().body?.getReader()
    if (reader) {
      let bytesRead = 0
      while (bytesRead < 150_000) {
        const { done, value } = await reader.read()
        if (done) break
        chunk += new TextDecoder().decode(value, { stream: true })
        bytesRead += value.length
      }
      reader.cancel()
    }
  } catch (err) {
    return { issue: isTimeout(err) ? 'The lookup timed out.' : "The lookup service's reply was cut short." }
  }

  // Try full og:url first, then canonical URL
  const ogUrlMatch = chunk.match(/<meta[^>]+property\s*=\s*["']og:url["'][^>]+content\s*=\s*["']([^"']+)["']/i)
  const canonMatch = chunk.match(/<link[^>]+rel\s*=\s*["']canonical["'][^>]+href\s*=\s*["']([^"']+)["']/i)
  const extractedUrl = httpUrl(ogUrlMatch?.[1]) || httpUrl(canonMatch?.[1])
  if (!extractedUrl) {
    return { issue: "The lookup service didn't say where this link ends up." }
  }

  // Only use og:url if it doesn't lose specificity from the original URL.
  // LinkedIn og:url drops commentUrn params — we should keep the original.
  const current = new URL(currentUrl)
  const extracted = new URL(extractedUrl)
  const losesParams = (from: string) => [...new URL(from).searchParams.keys()].some(k => !extracted.searchParams.has(k))
  if (losesParams(currentUrl) && sameUrl(extracted.host + extracted.pathname, current.host + current.pathname)) {
    return { url: currentUrl, meaning: '' }
  }
  // Dropped trackers are expected; dropping anything else hints at another page
  if (losesParams(stripTrackingParams(currentUrl))) {
    return { issue: `The page gives a different address (${extracted.hostname}), so this link may redirect.` }
  }

  return {
    url: extractedUrl,
    meaning: extractedUrl.startsWith('https://') && extracted.hostname !== current.hostname
      ? 'Redirect resolved via CORS proxy \u2014 final page blocked scraping, domain detected from title'
      : 'Redirect resolved via CORS proxy \u2014 server-side redirects were followed',
  }
}

async function followChain(url: string, useProxy: boolean, maxHops = 20): Promise<{ hops: Hop[]; proxyUsed: boolean; issue: string | null }> {
  const hops: Hop[] = []
  let currentUrl = url
  let proxyUsed = useProxy

  const unresolved = (issue: string) => {
    const last = hops[hops.length - 1]
    last.error = issue
    last.statusMeaning = 'Not checked \u2014 ' + issue
    return { hops, proxyUsed, issue }
  }

  // First, check if the URL is a known wrapper and extract the destination
  const wrapper = unwrapUrl(currentUrl)
  if (wrapper && httpUrl(wrapper.destination)) {
    hops.push({
      url: currentUrl,
      statusCode: 200,
      statusText: wrapper.wrapper.label,
      timingMs: 0,
      location: wrapper.destination,
      isFinal: false,
      synthetic: true,
      statusMeaning: 'URL wrapper \u2014 extracted from ' + wrapper.wrapper.label,
    })
    currentUrl = wrapper.destination
  }

  for (let i = 0; i < maxHops; i++) {
    const startTime = performance.now()
    const fetchUrl = proxyUsed ? `${CORS_PROXY}${encodeURIComponent(currentUrl)}` : currentUrl

    try {
      const response = await fetchWithTimeout(fetchUrl, {
        redirect: 'manual',
        mode: proxyUsed ? 'cors' : 'cors',
      })

      const endTime = performance.now()
      const timingMs = Math.round(endTime - startTime)

      // Find the actual redirect URL
      let location: string | null = null
      try {
        location = response.headers.get('Location') || response.headers.get('location')
      } catch {
        // Location header not available
      }

      const statusCode = response.status
      const statusText = response.statusText

      // Check if this is a redirect
      const isRedirect = statusCode >= 300 && statusCode < 400
      const isClientError = statusCode >= 400 && statusCode < 500
      const isServerError = statusCode >= 500

      // If direct fetch returned an error, or a redirect the browser won't let
      // us read (status 0), retry via CORS proxy
      if ((isClientError || isServerError || statusCode === 0) && !proxyUsed) {
        proxyUsed = true
        continue
      }

      const isFinal = !isRedirect || !location

      hops.push({
        url: currentUrl,
        statusCode,
        statusText,
        timingMs,
        location,
        isFinal,
        headers: hopHeaders(response),
        statusMeaning: STATUS_MEANINGS[statusCode],
      })

      if (isFinal && proxyUsed) {
        if (statusCode >= 400) {
          return unresolved(`The lookup service answered with an error (HTTP ${statusCode}).`)
        }
        // The proxy follows redirects server-side and doesn't report them, so
        // without an address from its reply we can't say where the link ends up.
        const found = await findFinalUrl(response, currentUrl)
        if ('issue' in found) return unresolved(found.issue)
        if (!sameUrl(found.url, currentUrl)) {
          hops.push({
            url: found.url,
            statusCode: 200,
            statusText: 'Proxy Resolved',
            timingMs: 0,
            location: null,
            isFinal: true,
            synthetic: true,
            statusMeaning: found.meaning,
          })
        }
      } else if (isFinal && isRedirect) {
        return unresolved("The link redirects, but didn't say where to.")
      }

      if (isFinal) break

      // Resolve the next URL
      try {
        currentUrl = new URL(location!, currentUrl).href
      } catch {
        // Invalid location header
        hops[hops.length - 1].isFinal = true
        return unresolved("The link redirects, but didn't say where to.")
      }

    } catch (err) {
      const endTime = performance.now()

      // If direct fetch failed and we haven't tried proxy yet
      if (!proxyUsed) {
        proxyUsed = true
        continue
      }

      hops.push({
        url: currentUrl,
        statusCode: 0,
        statusText: 'Error',
        timingMs: Math.round(endTime - startTime),
        location: null,
        isFinal: true,
      })
      return unresolved(isTimeout(err) ? 'The lookup timed out.' : "The lookup service couldn't be reached.")
    }
  }

  const last = hops[hops.length - 1]
  if (!last.isFinal) return unresolved(`Stopped after ${maxHops} redirects.`)
  if (isShortUrl(last.url)) return unresolved("This short link didn't say where it goes.")
  return { hops, proxyUsed, issue: null }
}

export interface InspectionResult {
  originalUrl: string
  cleanUrl: string | null
  hops: Hop[]
  totalRedirects: number
  totalTiming: number
  finalUrl: string
  /** Why the destination couldn't be confirmed, or null if it was. While set, finalUrl is only the last known address. */
  lookupIssue: string | null
  proxyUsed: boolean
  wrapperDetected: boolean
  resolverUsed: boolean
  resolverFailed: boolean
  resolverRemaining: number | null
}

export async function inspectUrl(url: string, resolverEnabled = false): Promise<InspectionResult> {
  // Normalize URL
  let normalizedUrl = url.trim()
  if (!normalizedUrl.startsWith('http://') && !normalizedUrl.startsWith('https://')) {
    normalizedUrl = 'https://' + normalizedUrl
  }

  const cleanUrl = stripTrackingParams(normalizedUrl)
  const cleanUrlStr = cleanUrl !== normalizedUrl ? cleanUrl : null

  const { hops: finalHops, proxyUsed, issue } = await followChain(normalizedUrl, false)
  const lastHop = finalHops[finalHops.length - 1]
  let lookupIssue = issue
  let finalUrl = lastHop.url

  let resolverUsed = false
  let resolverFailed = false
  let resolverRemaining: number | null = null

  // Optional: ask unshorten.me about a short link the proxy couldn't resolve
  if (resolverEnabled && lookupIssue && isShortUrl(finalUrl)) {
    const resolved = await resolveViaUnshorten(finalUrl)
    if (resolved) {
      resolverUsed = true
      resolverRemaining = resolved.remaining
      lastHop.isFinal = false
      finalHops.push({
        url: resolved.url,
        statusCode: 200,
        statusText: 'Proxy Resolved',
        timingMs: 0,
        location: null,
        isFinal: true,
        synthetic: true,
        statusMeaning: 'Redirect resolved via unshorten.me \u2014 final URL from external resolver',
      })
      finalUrl = resolved.url
      lookupIssue = null
    } else {
      resolverFailed = true
    }
  }

  const totalRedirects = Math.max(0, finalHops.length - 1)
  const totalTiming = finalHops.reduce((sum, h) => sum + h.timingMs, 0)

  return {
    originalUrl: normalizedUrl,
    cleanUrl: cleanUrlStr,
    hops: finalHops,
    totalRedirects,
    totalTiming,
    finalUrl,
    lookupIssue,
    proxyUsed,
    wrapperDetected: finalHops.some(h => h.synthetic),
    resolverUsed,
    resolverFailed,
    resolverRemaining,
  }
}
