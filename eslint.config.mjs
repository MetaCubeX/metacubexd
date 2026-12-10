import uiConfig from './packages/ui/eslint.config.mjs'

// Root eslint config for the workspace. Extends the UI package config with
// monorepo-level build/output ignores so `eslint .` and lint-staged cover
// every package without scanning generated artifacts.
export default uiConfig.append({
  ignores: [
    '**/dist/**',
    '**/out/**',
    '**/renderer/**',
    '**/.nuxt/**',
    '**/.output/**',
    '**/.nitro/**',
    '**/coverage/**',
    '**/public/**',
    '**/e2e/**',
    '**/scripts/**',
    '**/resources/**',
    'Casks/**',
    'docs/**',
  ],
})
