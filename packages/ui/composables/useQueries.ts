import type { Config, Rule, RuleProvider } from '~/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { createManagedEndpointCheck } from '~/utils/managedEndpoint'
import { toggleRuleDisabledAPI, useMockMode, useRequest } from './useApi'
import { useControlApi } from './useControlApi'
import { useControlInfo } from './useControlInfo'

// Correlated key/value patch union for PATCH /configs: nested object sections
// (`tun`, `dns`) accept partial objects while scalar keys require their exact value type.
export type ConfigPatchInput = {
  [K in keyof Config]-?: {
    key: K
    value: K extends 'tun' | 'dns' ? Partial<NonNullable<Config[K]>> : Config[K]
  }
}[keyof Config]

// ============== Query Keys ==============

export const queryKeys = {
  proxies: ['proxies'] as const,
  proxyProviders: ['proxy-providers'] as const,
  rules: ['rules'] as const,
  ruleProviders: ['rule-providers'] as const,
  config: ['config'] as const,
  version: ['version'] as const,
}

// Scope a query to the current endpoint so switching endpoints refetches
// cleanly instead of serving the previous backend's cached data.
export function useEndpointScopedKey(base: readonly string[]) {
  const endpointStore = useEndpointStore()
  return computed(() => [...base, endpointStore.selectedEndpoint])
}

// ============== Rules ==============

export function useRulesQuery() {
  return useQuery({
    queryKey: useEndpointScopedKey(queryKeys.rules),
    queryFn: async () => {
      const request = useRequest()
      const { rules } = await request
        .get('rules')
        .json<{ rules: Record<string, Omit<Rule, 'index'>> }>()
      return Object.entries(rules).map(([index, rule]) => ({
        ...rule,
        index: Number(index),
      }))
    },
  })
}

export function useToggleRuleDisabledMutation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      index,
      disabled,
    }: {
      index: number
      disabled: boolean
    }) => {
      await toggleRuleDisabledAPI(index, disabled)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.rules })
    },
  })
}

export function useRuleProvidersQuery() {
  return useQuery({
    queryKey: useEndpointScopedKey(queryKeys.ruleProviders),
    queryFn: async () => {
      const request = useRequest()
      const { providers } = await request
        .get('providers/rules')
        .json<{ providers: Record<string, RuleProvider> }>()
      return Object.values(providers)
    },
  })
}

export function useUpdateRuleProviderMutation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (providerName: string) => {
      const request = useRequest()
      await request.put(`providers/rules/${encodeURIComponent(providerName)}`)
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.rules })
      queryClient.invalidateQueries({ queryKey: queryKeys.ruleProviders })
    },
  })
}

// ============== Config ==============

export function useConfigQuery() {
  return useQuery({
    queryKey: useEndpointScopedKey(queryKeys.config),
    queryFn: async () => {
      const request = useRequest()
      return request.get('configs').json<Config>()
    },
  })
}

// Apply a single top-level config change via PATCH /configs, and best-effort
// persist the change to the active profile when backed by a Control Agent (#2070).
export async function applyConfigPatch(
  key: keyof Config,
  value: unknown,
  deps: {
    patch: (json: Record<string, unknown>) => Promise<unknown>
    persist?: (body: { key: string; value: unknown }) => Promise<unknown>
  },
): Promise<void> {
  await deps.patch({ [key]: value })
  if (!deps.persist) return
  try {
    await deps.persist({ key: String(key), value })
  } catch (e) {
    console.warn(
      '[config] failed to persist config change to the active profile:',
      e,
    )
  }
}

export function useUpdateConfigMutation() {
  const queryClient = useQueryClient()
  const controlApi = useControlApi()
  const { hasFeature } = useControlInfo()
  const endpointStore = useEndpointStore()
  const isManagedEndpoint = createManagedEndpointCheck(
    controlApi.getKernelStatus,
  )

  return useMutation({
    mutationFn: async ({ key, value }: ConfigPatchInput) => {
      const request = useRequest()
      if (useMockMode()) {
        await request.patch('configs', { json: { [key]: value } })
        return
      }
      const selectedId = endpointStore.selectedEndpoint
      const endpoint = endpointStore.currentEndpoint
      if (!endpoint) throw new Error('No endpoint selected')
      const connection = { url: endpoint.url, secret: endpoint.secret }
      const stillSelected = () =>
        endpointStore.selectedEndpoint === selectedId &&
        endpointStore.currentEndpoint?.url === connection.url &&
        endpointStore.currentEndpoint?.secret === connection.secret
      const persist =
        hasFeature('config-sections') && (await isManagedEndpoint(connection))
      if (!stillSelected())
        throw new Error('Endpoint changed while saving configuration')
      await applyConfigPatch(key, value, {
        patch: async (json) => {
          await request.patch('configs', { json })
        },
        persist: persist
          ? (body) => {
              if (!stillSelected())
                throw new Error('Endpoint changed while saving configuration')
              return controlApi.setConfigSection({ ...body, restart: false })
            }
          : undefined,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.config })
    },
  })
}

// ============== Version ==============

export function useVersionQuery() {
  return useQuery({
    queryKey: useEndpointScopedKey(queryKeys.version),
    queryFn: async () => {
      const request = useRequest()
      const { version } = await request
        .get('version')
        .json<{ version: string }>()
      return version
    },
  })
}
