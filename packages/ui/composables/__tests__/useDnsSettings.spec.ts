import { applyPatch, openDocument } from '@metacubexd/config-editor'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDnsSettings } from '../useDnsSettings'

const api = {
  listProfiles: vi.fn(),
  getProfileEditor: vi.fn(),
  applyProfileEditor: vi.fn(),
  previewProfileEditor: vi.fn(),
  getRuntimeConfig: vi.fn(),
}
vi.mock('../useControlApi', () => ({ useControlApi: () => api }))
let featurePresent = true
vi.mock('../useControlInfo', () => ({
  useControlInfo: () => ({ hasFeature: () => featurePresent }),
}))
const original = `mixed-port: 7890
proxies: []
proxy-groups: []
rules: []
dns:
  enable: true
  enhanced-mode: redir-host
  nameserver:
    - https://cloudflare-dns.com/dns-query
  nameserver-policy:
    '+.internal.example': 192.0.2.53
  fallback-filter:
    geoip: true
    ipcidr: [127.0.0.1/32]
  fake-ip-filter: ['*.lan']
  custom-future-field: {keep: true}
`
let currentYaml = original
function snapshot(yaml = currentYaml) {
  return {
    profile: { id: 'active', name: 'Example', type: 'remote', active: true },
    active: true,
    revision: openDocument(yaml).revision,
    editableYaml: yaml,
    composedYaml: yaml,
    schemaVersion: 'test',
    composition: [],
    diagnostics: [],
    conflicts: [],
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  featurePresent = true
  currentYaml = original
  api.listProfiles.mockResolvedValue([
    { id: 'active', active: true, type: 'remote' },
  ])
  api.getProfileEditor.mockImplementation(async () => snapshot())
  api.getRuntimeConfig.mockImplementation(
    async () => `${currentYaml}secret: runtime-secret-not-for-dns-view\n`,
  )
  api.previewProfileEditor.mockImplementation(async (_id, patch) => {
    const result = applyPatch(currentYaml, patch)
    return { ...snapshot(result.document.yaml), conflicts: result.conflicts }
  })
  api.applyProfileEditor.mockImplementation(async (_id, patch) => {
    currentYaml = applyPatch(currentYaml, patch).document.yaml
    return { activeId: 'active', kernel: { status: 'running' } }
  })
})

describe('managed DNS settings', () => {
  it('does not fabricate fake-ip or allow save on a plain Clash API', async () => {
    featurePresent = false
    const editor = useDnsSettings()
    await editor.load()
    expect(editor.state.value).toBe('unavailable')
    expect(editor.draft.value).toEqual({})
    expect(editor.runtimeYaml.value).toBeNull()
    expect(editor.canEdit.value).toBe(false)
    expect(await editor.save()).toBe(false)
    expect(api.listProfiles).not.toHaveBeenCalled()
    expect(api.getRuntimeConfig).not.toHaveBeenCalled()
    expect(api.applyProfileEditor).not.toHaveBeenCalled()
  })

  it('reads the active Profile separately from the runtime file, exposing only DNS', async () => {
    api.getRuntimeConfig.mockResolvedValue(
      'secret: private\ndns:\n  enhanced-mode: fake-ip\n',
    )
    const editor = useDnsSettings()
    await editor.load()
    expect(editor.draft.value['enhanced-mode']).toBe('redir-host')
    expect(editor.runtimeYaml.value).toContain('fake-ip')
    expect(editor.runtimeYaml.value).not.toContain('secret')
    expect(editor.dirty.value).toBe(false)
    expect(editor.canApply.value).toBe(false)
  })

  it('leaves omitted fields omitted rather than saving invented defaults', async () => {
    currentYaml = 'rules: []\n'
    const editor = useDnsSettings()
    await editor.load()
    expect(editor.draft.value).toEqual({})
    expect(editor.dirty.value).toBe(false)
    editor.setField('nameserver', ['1.1.1.1'])
    await editor.preview()
    await editor.save()
    expect(openDocument(currentYaml).data.dns).toEqual({
      nameserver: ['1.1.1.1'],
    })
  })

  it('previews and applies one DNS-only patch, preserving advanced and unknown fields', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('nameserver', ['1.1.1.1', '8.8.8.8'])
    editor.setField('ipv6', false)
    expect(await editor.save()).toBe(false) // Review before apply.
    expect(await editor.preview()).toBe(true)
    expect(await editor.save()).toBe(true)
    expect(api.applyProfileEditor).toHaveBeenCalledTimes(1)
    const [id, patch] = api.applyProfileEditor.mock.calls[0]!
    expect(id).toBe('active')
    expect(
      patch.operations.every(
        (item: { target: { path: string[] } }) => item.target.path[0] === 'dns',
      ),
    ).toBe(true)
    const before = openDocument(original).data
    const after = openDocument(currentYaml).data
    expect(after).toEqual({
      ...before,
      dns: {
        ...(before.dns as object),
        nameserver: ['1.1.1.1', '8.8.8.8'],
        ipv6: false,
      },
    })
    expect(editor.runtimeYaml.value).toContain('8.8.8.8')
    expect(editor.dirty.value).toBe(false)
  })

  it('edits the full DNS subtree through YAML and invalidates an outdated preview', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setYaml(
      'dns:\n  nameserver-policy:\n    +.example.com: [1.1.1.1]\n  fallback-filter:\n    geoip: false\n',
    )
    expect(editor.yamlError.value).toBe('')
    await editor.preview()
    expect(editor.canApply.value).toBe(true)
    editor.setField('use-hosts', true)
    expect(editor.previewYaml.value).toBeNull()
    expect(editor.canApply.value).toBe(false)
    await editor.preview()
    await editor.save()
    expect(openDocument(currentYaml).data.dns).toEqual({
      'nameserver-policy': { '+.example.com': ['1.1.1.1'] },
      'fallback-filter': { geoip: false },
      'use-hosts': true,
    })
  })

  it.each([
    'dns: [',
    'dns: []',
    'dns: {enable: true}\nsecret: forbidden',
    'dns: {enable: true, enable: false}',
  ])('blocks invalid or out-of-scope YAML: %s', async (yaml) => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setYaml(yaml)
    expect(editor.yamlError.value).not.toBe('')
    expect(editor.canPreview.value).toBe(false)
    expect(await editor.save()).toBe(false)
    expect(api.applyProfileEditor).not.toHaveBeenCalled()
    expect(editor.yaml.value).toBe(yaml)
  })

  it('shows the composed preview, including changes from merge/script Profiles', async () => {
    api.previewProfileEditor.mockResolvedValue({
      ...snapshot(),
      composedYaml: 'dns:\n  nameserver: [9.9.9.9]\n',
    })
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('nameserver', ['1.1.1.1'])
    await editor.preview()
    expect(editor.previewYaml.value).toContain('9.9.9.9')
    expect(editor.draft.value.nameserver).toEqual(['1.1.1.1'])
  })

  it('blocks editing when no Profile is active or the loaded Profile is no longer active', async () => {
    const editor = useDnsSettings()
    api.listProfiles.mockResolvedValue([])
    await editor.load()
    expect(editor.state.value).toBe('no-active-profile')
    api.listProfiles.mockResolvedValue([{ id: 'active', active: true }])
    api.getProfileEditor.mockResolvedValue({ ...snapshot(), active: false })
    await editor.load()
    expect(editor.state.value).toBe('conflict')
    expect(editor.canEdit.value).toBe(false)
  })

  it('refuses to reactivate an old Profile if the active one changes before Apply', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('enable', false)
    await editor.preview()
    api.listProfiles.mockResolvedValue([{ id: 'other', active: true }])
    expect(await editor.save()).toBe(false)
    expect(editor.state.value).toBe('conflict')
    expect(api.applyProfileEditor).not.toHaveBeenCalled()
  })

  it('keeps the draft and reports validation or restart failures without claiming success', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('enable', false)
    await editor.preview()
    api.applyProfileEditor.mockRejectedValue(
      new Error('kernel validation failed'),
    )
    expect(await editor.save()).toBe(false)
    expect(editor.draft.value.enable).toBe(false)
    expect(editor.operationError.value).toContain('validation failed')
    expect(editor.applying.value).toBe(false)
    expect(currentYaml).toBe(original)
  })

  it('reports apply conflicts and does not overwrite the draft', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('enable', false)
    await editor.preview()
    api.applyProfileEditor.mockRejectedValue({ response: { status: 409 } })
    expect(await editor.save()).toBe(false)
    expect(editor.state.value).toBe('conflict')
    expect(editor.draft.value.enable).toBe(false)
  })

  it('distinguishes a successful apply followed by a failed readback', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('enable', false)
    await editor.preview()
    api.getRuntimeConfig.mockRejectedValue(new Error('offline'))
    expect(await editor.save()).toBe(true)
    expect(editor.refreshFailed.value).toBe(true)
    expect(editor.runtimeYaml.value).toBeNull()
    expect(editor.runtimeError.value).not.toBe('')
  })

  it('refreshing runtime feedback never overwrites unsaved edits', async () => {
    const editor = useDnsSettings()
    await editor.load()
    editor.setField('nameserver', ['9.9.9.9'])
    const draft = editor.yaml.value
    await editor.refreshRuntime()
    expect(editor.yaml.value).toBe(draft)
    expect(editor.dirty.value).toBe(true)
  })

  it('discards a stale runtime read that completes after a newer refresh', async () => {
    const editor = useDnsSettings()
    await editor.load()
    let resolveOld!: (value: string) => void
    api.getRuntimeConfig.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        resolveOld = resolve
      }),
    )
    const old = editor.refreshRuntime()
    api.getRuntimeConfig.mockResolvedValueOnce(
      'dns: {enhanced-mode: redir-host}\n',
    )
    await editor.refreshRuntime()
    resolveOld('dns: {enhanced-mode: fake-ip}\n')
    await old
    expect(editor.runtimeYaml.value).toContain('redir-host')
    expect(editor.runtimeYaml.value).not.toContain('fake-ip')
  })
})
