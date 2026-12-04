// frontend/src/tests/test_theme_system.js

import assert from 'node:assert'
import {
  THEME_IDS,
  THEME_OPTIONS,
  THEMES,
  normalizeThemeId,
  getThemeDefinition,
  readStoredTheme,
  persistTheme,
  THEME_STORAGE_KEY,
} from '../theme/themes.js'

console.log('============================================================')
console.log('AEROSPHERE — CENTRALIZED THEME SYSTEM TEST SUITE')
console.log('============================================================')

// TEST 1: Default theme preserves existing Translucent theme
{
  assert.strictEqual(normalizeThemeId(null), THEME_IDS.TRANSLUCENT)
  assert.strictEqual(normalizeThemeId(undefined), THEME_IDS.TRANSLUCENT)
  assert.strictEqual(normalizeThemeId('unknown'), THEME_IDS.TRANSLUCENT)
  const def = getThemeDefinition()
  assert.strictEqual(def.id, 'translucent')
  assert.strictEqual(def.isSolidLight, false)
  assert.strictEqual(def.surfaces.hudPanelBg, 'rgba(2, 6, 15, 0.8)')
  assert.strictEqual(def.surfaces.detailPanelBg, 'rgba(0,0,0,0.50)')
  console.log('[PASS] TEST 1: Translucent remains the default with exact original glass surfaces')
}

// TEST 2: Solid Light theme uses exact opaque palette and pure black/near-black typography
{
  const solid = getThemeDefinition(THEME_IDS.SOLID_LIGHT)
  assert.strictEqual(solid.id, 'solid-light')
  assert.strictEqual(solid.isSolidLight, true)
  assert.strictEqual(solid.surfaces.mainPanel, '#F1F1EF')
  assert.strictEqual(solid.surfaces.secondaryPanel, '#E8E8E6')
  assert.strictEqual(solid.surfaces.cardSurface, '#F6F6F4')
  assert.strictEqual(solid.surfaces.border, '#D0D0CE')
  assert.strictEqual(solid.surfaces.subtleSeparator, '#DADAD8')
  assert.strictEqual(solid.surfaces.hudPanelBlur, 'none')
  assert.strictEqual(solid.surfaces.detailPanelBlur, 'none')
  assert.strictEqual(solid.surfaces.searchBlur, 'none')
  assert.strictEqual(solid.text.primary, '#000000')
  assert.strictEqual(solid.text.secondary, '#222222')
  assert.strictEqual(solid.text.heading, '#000000')
  console.log('[PASS] TEST 2: Solid Light palette (#F1F1EF/#E8E8E6/#F6F6F4/#000000/#222222) verified')
}

// TEST 3: Theme options list cleanly exposes both Translucent and Solid Light
{
  assert.deepStrictEqual(
    THEME_OPTIONS.map(o => o.label),
    ['Translucent', 'Solid Light']
  )
  assert.strictEqual(THEMES[THEME_IDS.TRANSLUCENT].label, 'Translucent')
  assert.strictEqual(THEMES[THEME_IDS.SOLID_LIGHT].label, 'Solid Light')
  console.log('[PASS] TEST 3: Theme selector options match required Translucent / Solid Light labels')
}

// TEST 4: Persistence read/write works cleanly across restarts and survives restricted localStorage errors
{
  const backing = new Map()
  const mockStorage = {
    getItem: (k) => backing.has(k) ? backing.get(k) : null,
    setItem: (k, v) => backing.set(k, v),
  }

  assert.strictEqual(readStoredTheme(mockStorage), THEME_IDS.TRANSLUCENT)
  assert.strictEqual(persistTheme(THEME_IDS.SOLID_LIGHT, mockStorage), THEME_IDS.SOLID_LIGHT)
  assert.strictEqual(backing.get(THEME_STORAGE_KEY), 'solid-light')
  assert.strictEqual(readStoredTheme(mockStorage), THEME_IDS.SOLID_LIGHT)

  const throwingStorage = {
    getItem: () => { throw new Error('SecurityError') },
    setItem: () => { throw new Error('QuotaExceededError') },
  }
  assert.strictEqual(readStoredTheme(throwingStorage), THEME_IDS.TRANSLUCENT)
  assert.strictEqual(persistTheme(THEME_IDS.SOLID_LIGHT, throwingStorage), THEME_IDS.SOLID_LIGHT)
  console.log('[PASS] TEST 4: Persistent localStorage sync and restricted-storage error safety verified')
}

console.log('============================================================')
console.log('ALL THEME SYSTEM TESTS PASSED: 4/4')
console.log('============================================================')
