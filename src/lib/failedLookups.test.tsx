import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '@/App'
import { inspectUrl } from './urlInspector'

const SHORT = 'https://bit.ly/3ENLcS1'
const page = (head: string) => () => new Response(`<html><head>${head}</head></html>`)
const networkError = () => { throw new TypeError('Failed to fetch') }
const httpError = (status: number) => () => new Response('<title>Proxy error</title>', { status })

/** Direct fetches fail as they do for most sites (CORS); proxy and resolver replies are stubbed. */
function stubFetch({ proxy, resolver = networkError, direct = networkError }: {
  proxy: () => Response
  resolver?: () => Response
  direct?: () => Response
}) {
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('unshorten.me')) return resolver()
    if (url.startsWith('https://api.codetabs.com/')) return proxy()
    return direct()
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

const resolverCalls = (mock: ReturnType<typeof stubFetch>) =>
  mock.mock.calls.map(c => String(c[0])).filter(u => u.includes('unshorten.me'))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const FAILURES: [string, () => Response, string][] = [
  ['network error', networkError, SHORT],
  ['HTTP 502', httpError(502), SHORT],
  ['HTTP 429', httpError(429), 'https://example.com/a'],
  ['HTTP 404', httpError(404), 'https://example.com/a'],
  ['empty reply', () => new Response(''), 'https://example.com/a'],
  ['non-HTML reply', () => new Response('{"Error":"quota"}'), SHORT],
  ['page without an address', page('<title>Hi</title>'), 'https://example.com/a'],
  ['relative og:url', page('<meta property="og:url" content="/home">'), 'https://example.com/a'],
  ['script og:url', page('<meta property="og:url" content="javascript:alert(1)">'), 'https://example.com/a'],
  ['og:url that is still a short link', page('<meta property="og:url" content="https://tinyurl.com/x">'), SHORT],
  ['og:url for another page that drops params', page('<meta property="og:url" content="https://other.test/">'), 'https://example.com/r?id=5'],
]

describe('inspectUrl when the lookup does not finish', () => {
  it.each(FAILURES)('reports %s as unchecked', async (_name, proxy, url) => {
    stubFetch({ proxy })
    const result = await inspectUrl(url)
    expect(result.lookupIssue).toBeTruthy()
    expect(result.hops.at(-1)!.error).toBe(result.lookupIssue)
    expect(result.finalUrl.startsWith('javascript:')).toBe(false)
  })

  it('reports a timeout, including one that stalls in the reply body', async () => {
    vi.useFakeTimers()
    const stall = (signal: AbortSignal) => new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))

    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => stall(init.signal!)))
    let pending = inspectUrl(SHORT)
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await pending).lookupIssue).toMatch(/timed out/)

    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (!url.startsWith('https://api.codetabs.com/')) return networkError()
      return new Response(new ReadableStream({
        start: c => { stall(init.signal!).catch(e => c.error(e)) },
      }))
    }))
    pending = inspectUrl(SHORT)
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await pending).lookupIssue).toMatch(/timed out/)
  })

  it.each([
    ['times out', new DOMException('aborted', 'AbortError'), /timed out/],
    ['breaks off', new TypeError('network error'), /cut short/],
  ])('does not trust a matching address from a reply that %s', async (_name, error, issue) => {
    const head = '<link rel="canonical" href="https://example.com/a">'
    let sent = false
    stubFetch({ proxy: () => new Response(new ReadableStream({
      pull: c => {
        if (sent) return c.error(error)
        sent = true
        c.enqueue(new TextEncoder().encode(head))
      },
    })) })
    expect((await inspectUrl('https://example.com/a')).lookupIssue).toMatch(issue)
  })

  it('asks the proxy when a direct fetch hits a redirect the browser hides', async () => {
    const opaque = () => ({ status: 0, statusText: '', type: 'opaqueredirect', headers: new Headers() }) as Response
    stubFetch({ direct: opaque, proxy: page('<meta property="og:url" content="https://news.test/story">') })
    expect(await inspectUrl('https://example.com/a')).toMatchObject({
      lookupIssue: null, finalUrl: 'https://news.test/story', totalRedirects: 1,
    })
    stubFetch({ direct: opaque, proxy: networkError })
    expect((await inspectUrl('https://example.com/a')).lookupIssue).toBeTruthy()
  })

  it.each([
    ['never ends', { Location: 'https://example.com/loop' }],
    ['has no target', undefined],
    ['has a bad target', { Location: 'http://[' }],
  ])('reports a redirect that %s', async (_name, headers) => {
    stubFetch({ proxy: networkError, direct: () => new Response(null, { status: 302, headers }) })
    expect((await inspectUrl('https://example.com/a')).lookupIssue).toBeTruthy()
  })

  it('does not follow a wrapper whose target is not a web address', async () => {
    const mock = stubFetch({ proxy: networkError })
    const url = 'https://www.google.com/url?q=/foo'
    expect(await inspectUrl(url)).toMatchObject({ finalUrl: url, lookupIssue: expect.any(String) })
    expect(mock).not.toHaveBeenCalledWith('/foo', expect.anything())
  })

  it('does not call a short link that answers directly a destination', async () => {
    stubFetch({ proxy: networkError, direct: () => new Response('') })
    expect((await inspectUrl(SHORT)).lookupIssue).toBeTruthy()
  })
})

describe('inspectUrl when the lookup works', () => {
  it('resolves the destination', async () => {
    stubFetch({ proxy: page('<meta property="og:url" content="https://news.test/story">') })
    expect(await inspectUrl(SHORT)).toMatchObject({
      lookupIssue: null, finalUrl: 'https://news.test/story', totalRedirects: 1,
    })
  })

  it('accepts a page that confirms the address, ignoring dropped trackers', async () => {
    stubFetch({ proxy: page('<link rel="canonical" href="https://example.com/a">') })
    expect(await inspectUrl('https://example.com/a?utm_source=x')).toMatchObject({ lookupIssue: null, totalRedirects: 0 })
  })
})

describe('trackers the destination drops', () => {
  it.each([
    [`${SHORT}?utm_source=a`, 'https://news.test/story'],
    ['https://example.com/a?utm_source=x', 'https://www.example.com/a'],
  ])('do not make %s unchecked', async (url, og) => {
    stubFetch({ proxy: page(`<meta property="og:url" content="${og}">`) })
    expect(await inspectUrl(url)).toMatchObject({ lookupIssue: null, finalUrl: og })
  })
})

describe('resolver', () => {
  const reply = (resolved_url: string) => () =>
    new Response(JSON.stringify({ success: true, resolved_url, remaining_calls: 8 }))

  it.each([['fails', httpError(502)], ['gives no destination', page('')]])(
    'is tried when the proxy page fetch %s', async (_name, proxy) => {
      stubFetch({ proxy, resolver: reply('https://news.test/story') })
      expect(await inspectUrl(SHORT, true)).toMatchObject({
        lookupIssue: null, resolverUsed: true, finalUrl: 'https://news.test/story', totalRedirects: 1,
      })
    })

  it('stays unchecked when the resolver fails or echoes the short link', async () => {
    for (const resolver of [networkError, httpError(500), reply(SHORT)]) {
      stubFetch({ proxy: networkError, resolver })
      const result = await inspectUrl(SHORT, true)
      expect(result).toMatchObject({ resolverUsed: false, resolverFailed: true })
      expect(result.lookupIssue).toBeTruthy()
    }
  })

  it('is sent only short links, and only when switched on', async () => {
    let mock = stubFetch({ proxy: networkError })
    await inspectUrl(SHORT)
    await inspectUrl('https://example.com/private?token=1', true)
    expect(resolverCalls(mock)).toEqual([])

    mock = stubFetch({ proxy: networkError })
    await inspectUrl(`https://www.google.com/url?q=${SHORT}`, true)
    expect(resolverCalls(mock)).toEqual([expect.stringMatching(/bit\.ly%2F3ENLcS1$/)])
  })
})

describe('what the page says after a failed lookup', () => {
  const ALL_CLEAR = /final destination|\bdirect\b|\bclean\b|\bsafe\b|no redirects|proxy resolved|\bOK\b/i

  beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }))

  async function inspect(url: string) {
    const user = userEvent.setup()
    const { container } = render(<App />)
    await user.type(screen.getByPlaceholderText('Paste a URL to inspect...'), url)
    await user.click(screen.getByRole('button', { name: 'Inspect' }))
    return { user, container }
  }

  it.each([
    ...FAILURES,
    ['wrapped link', networkError, 'https://www.google.com/url?q=https://example.com'],
    ['tracked link', networkError, 'https://example.com/?utm_source=a&fbclid=b'],
  ] as typeof FAILURES)('gives no all-clear for %s', async (_name, proxy, url) => {
    stubFetch({ proxy })
    const { user, container } = await inspect(url)
    expect(await screen.findByText("Couldn't check the destination")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /redirect/i }))
    await user.click(screen.getByRole('switch', { name: /advanced/i }))
    expect(container.textContent).not.toMatch(ALL_CLEAR)
  })

  it('keeps the tracker breakdown, labelled as read from the address', async () => {
    stubFetch({ proxy: networkError })
    await inspect('https://example.com/?utm_source=a&fbclid=b')
    expect(await screen.findByText('2 trackers')).toBeInTheDocument()
    expect(screen.getByText(/read from the address alone/i)).toBeInTheDocument()
    expect(screen.getByText('Address without trackers')).toBeInTheDocument()
  })

  it('tries the same link again, with the resolver if it is now on', async () => {
    const mock = stubFetch({ proxy: networkError })
    const { user } = await inspect(SHORT)
    await user.click(await screen.findByRole('switch', { name: /resolver/i }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Resolver failed')).toBeInTheDocument()
    expect(resolverCalls(mock)).toHaveLength(1)

    stubFetch({ proxy: page('<meta property="og:url" content="https://news.test/story">') })
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Final Destination')).toBeInTheDocument()
    expect(screen.queryByText("Couldn't check the destination")).not.toBeInTheDocument()
  })
})
