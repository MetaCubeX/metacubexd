import type { Endpoint } from '~/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { kyCreate, kyGet } = vi.hoisted(() => ({
  kyCreate: vi.fn(),
  kyGet: vi.fn(),
}))

vi.mock('ky', () => ({
  default: { create: kyCreate, get: kyGet },
}))

describe('composables/useApi & useConnect credentials support (#2302)', () => {
  let endpointList: Endpoint[]
  let selectedEndpoint: string
  let routerReplace: ReturnType<typeof vi.fn>
  let api: typeof import('../useApi')
  let connectModule: typeof import('../useConnect')

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})

    endpointList = []
    selectedEndpoint = ''
    routerReplace = vi.fn()

    vi.stubGlobal('useRouter', () => ({ replace: routerReplace }))
    vi.stubGlobal('useConfigStore', () => ({ defaultPage: '/overview' }))
    vi.stubGlobal('useEndpointStore', () => ({
      get endpointList() {
        return endpointList
      },
      get selectedEndpoint() {
        return selectedEndpoint
      },
      get currentEndpoint() {
        return endpointList.find((e) => e.id === selectedEndpoint)
      },
      setEndpointList: (list: Endpoint[]) => {
        endpointList = list
      },
      setSelectedEndpoint: (id: string) => {
        selectedEndpoint = id
      },
      updateEndpoint: (id: string, updates: Partial<Endpoint>) => {
        endpointList = endpointList.map((e) =>
          e.id === id ? { ...e, ...updates } : e,
        )
      },
    }))

    // Default jsdom origin is http://localhost:3000 (or http://localhost)
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://ui.example.com/setup'),
    })

    kyCreate.mockReturnValue({
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    })

    api = await import('../useApi')
    connectModule = await import('../useConnect')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('useRequest', () => {
    it('omits credentials by default so standard Mihomo wildcard CORS keeps working', () => {
      endpointList = [{ id: '1', url: 'https://api.example.com', secret: 's' }]
      selectedEndpoint = '1'

      api.useRequest()

      expect(kyCreate).toHaveBeenCalledOnce()
      const opts = kyCreate.mock.calls[0]![0] as Record<string, unknown>
      expect(opts.prefix).toBe('https://api.example.com')
      expect(opts.credentials).toBeUndefined()
    })

    it('sets credentials: include when endpoint.includeCredentials is enabled', () => {
      endpointList = [
        {
          id: '1',
          url: 'https://api.example.com',
          secret: 's',
          includeCredentials: true,
        },
      ]
      selectedEndpoint = '1'

      api.useRequest()

      expect(kyCreate).toHaveBeenCalledOnce()
      const opts = kyCreate.mock.calls[0]![0] as Record<string, unknown>
      expect(opts.prefix).toBe('https://api.example.com')
      expect(opts.credentials).toBe('include')
    })
  })

  describe('checkEndpointAPI', () => {
    it('does not send credentials on a successful default probe', async () => {
      kyGet.mockResolvedValueOnce({})

      const result = await api.checkEndpointAPI(
        'https://api.example.com',
        'sec',
      )

      expect(result).toEqual({ error: null, includeCredentials: false })
      expect(kyGet).toHaveBeenCalledOnce()
      expect(kyGet).toHaveBeenCalledWith('https://api.example.com/version', {
        headers: { Authorization: 'Bearer sec' },
        timeout: 5000,
      })
    })

    it('sends credentials: include directly when explicitly requested', async () => {
      kyGet.mockResolvedValueOnce({})

      const result = await api.checkEndpointAPI('https://api.example.com', '', {
        includeCredentials: true,
      })

      expect(result).toEqual({ error: null, includeCredentials: true })
      expect(kyGet).toHaveBeenCalledOnce()
      expect(kyGet).toHaveBeenCalledWith('https://api.example.com/version', {
        headers: {},
        timeout: 5000,
        credentials: 'include',
      })
    })

    it('retries cross-origin 401/403 once with credentials: include (Authelia authz)', async () => {
      kyGet
        .mockRejectedValueOnce({ response: { status: 401 } })
        .mockResolvedValueOnce({})

      const result = await api.checkEndpointAPI('https://api.example.com', '')

      expect(result).toEqual({ error: null, includeCredentials: true })
      expect(kyGet).toHaveBeenCalledTimes(2)
      expect(kyGet).toHaveBeenNthCalledWith(
        2,
        'https://api.example.com/version',
        {
          headers: {},
          timeout: 5000,
          credentials: 'include',
          retry: 0,
        },
      )
    })

    it('retries cross-origin network/CORS failure once with credentials: include (Authelia 302 redirect)', async () => {
      kyGet
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce({})

      const result = await api.checkEndpointAPI('https://api.example.com', '')

      expect(result).toEqual({ error: null, includeCredentials: true })
      expect(kyGet).toHaveBeenCalledTimes(2)
    })

    it('preserves original auth_error when credentialed fallback also fails', async () => {
      kyGet
        .mockRejectedValueOnce({ response: { status: 401 } })
        .mockRejectedValueOnce(new TypeError('CORS blocked'))

      const result = await api.checkEndpointAPI(
        'https://api.example.com',
        'wrong',
      )

      expect(result).toEqual({ error: 'auth_error', includeCredentials: false })
      expect(kyGet).toHaveBeenCalledTimes(2)
    })

    it('does not retry on TimeoutError', async () => {
      const timeoutErr = new Error('Request timed out')
      timeoutErr.name = 'TimeoutError'
      kyGet.mockRejectedValueOnce(timeoutErr)

      const result = await api.checkEndpointAPI('https://api.example.com', '')

      expect(result).toEqual({
        error: 'network_error',
        includeCredentials: false,
      })
      expect(kyGet).toHaveBeenCalledOnce()
    })

    it('does not retry on mixed_content or same-origin errors', async () => {
      kyGet.mockRejectedValueOnce(new TypeError('Mixed content'))
      const mixed = await api.checkEndpointAPI('http://127.0.0.1:9090', '')
      expect(mixed).toEqual({
        error: 'mixed_content',
        includeCredentials: false,
      })
      expect(kyGet).toHaveBeenCalledTimes(1)

      kyGet.mockRejectedValueOnce({ response: { status: 401 } })
      const sameOrigin = await api.checkEndpointAPI(
        'https://ui.example.com/api',
        '',
      )
      expect(sameOrigin).toEqual({
        error: 'auth_error',
        includeCredentials: false,
      })
      expect(kyGet).toHaveBeenCalledTimes(2)
    })
  })

  describe('useConnect', () => {
    it('persists includeCredentials: true when auto-detected during connect()', async () => {
      kyGet
        .mockRejectedValueOnce({ response: { status: 401 } })
        .mockResolvedValueOnce({})

      const { connect } = connectModule.useConnect()
      const ok = await connect('https://api.example.com', 'sec')

      expect(ok).toBe(true)
      expect(endpointList).toHaveLength(1)
      expect(endpointList[0]).toMatchObject({
        url: 'https://api.example.com',
        secret: 'sec',
        includeCredentials: true,
      })
      expect(routerReplace).toHaveBeenCalledWith('/overview')
    })

    it('clears includeCredentials when re-saving an existing endpoint without credentials', async () => {
      endpointList = [
        {
          id: 'ep-1',
          url: 'https://api.example.com',
          secret: 'old',
          includeCredentials: true,
        },
      ]
      kyGet.mockResolvedValueOnce({})

      const { connect } = connectModule.useConnect()
      const ok = await connect('https://api.example.com', 'new', {
        includeCredentials: false,
      })

      expect(ok).toBe(true)
      expect(endpointList[0]).toEqual({
        id: 'ep-1',
        url: 'https://api.example.com',
        secret: 'new',
      })
    })

    it('upgrades a saved endpoint to includeCredentials: true in selectEndpoint() when auto-detected', async () => {
      endpointList = [
        { id: 'ep-1', url: 'https://api.example.com', secret: '' },
      ]
      kyGet
        .mockRejectedValueOnce({ response: { status: 401 } })
        .mockResolvedValueOnce({})

      const { selectEndpoint } = connectModule.useConnect()
      const ok = await selectEndpoint('ep-1')

      expect(ok).toBe(true)
      expect(endpointList[0]?.includeCredentials).toBe(true)
    })

    it('honors credentials=include in autoLogin query parameters', async () => {
      kyGet.mockResolvedValueOnce({})
      const formData = { url: '', secret: '', includeCredentials: false }

      const { autoLogin } = connectModule.useConnect()
      await autoLogin(
        { hostname: 'api.example.com', https: 'true', credentials: 'include' },
        formData,
      )

      expect(formData.includeCredentials).toBe(true)
      expect(endpointList[0]?.includeCredentials).toBe(true)
      expect(kyGet).toHaveBeenCalledWith('https://api.example.com/version', {
        headers: {},
        timeout: 5000,
        credentials: 'include',
      })
    })
  })
})
