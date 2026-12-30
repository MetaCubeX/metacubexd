import { describe, expect, it } from 'vitest'
import { shouldCloseListedOnly } from '../closeConnections'

describe('shouldCloseListedOnly', () => {
  it('closes everything when nothing is filtered', () => {
    expect(shouldCloseListedOnly('', '')).toBe(false)
  })

  it('closes only the listed connections when searching', () => {
    expect(shouldCloseListedOnly('example.com', '')).toBe(true)
  })

  it('closes only the listed connections when filtering by source IP', () => {
    expect(shouldCloseListedOnly('', '192.168.1.10')).toBe(true)
  })

  it('closes only the listed connections when both filters are set', () => {
    expect(shouldCloseListedOnly('example.com', '192.168.1.10')).toBe(true)
  })
})
