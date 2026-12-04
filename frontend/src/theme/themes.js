// Centralized visual theme definitions for AeroSphere HUD.
// The globe, space background, stars, and aircraft markers remain untouched across themes.

export const THEME_STORAGE_KEY = 'aerosphere-theme'

export const THEME_IDS = {
  TRANSLUCENT: 'translucent',
  SOLID_LIGHT: 'solid-light',
}

export const THEME_OPTIONS = [
  { id: THEME_IDS.TRANSLUCENT, label: 'Translucent' },
  { id: THEME_IDS.SOLID_LIGHT, label: 'Solid Light' },
]

export const THEMES = {
  [THEME_IDS.TRANSLUCENT]: {
    id: THEME_IDS.TRANSLUCENT,
    label: 'Translucent',
    isSolidLight: false,
    colorScheme: 'dark',
    surfaces: {
      hudPanelBg: 'rgba(2, 6, 15, 0.8)',
      hudPanelBorder: '1px solid rgba(0, 212, 255, 0.12)',
      hudPanelShadow: '0 8px 32px rgba(0,0,0,0.5)',
      hudPanelBlur: 'blur(16px)',

      settingsPanelBg: 'rgba(0,0,0,0.38)',
      settingsPanelBorder: '1px solid rgba(0,212,255,0.12)',
      settingsPanelBlur: 'blur(18px)',

      detailPanelBg: 'rgba(0,0,0,0.50)',
      detailPanelBorder: '1px solid rgba(0,212,255,0.16)',
      detailPanelBlur: 'blur(28px)',
      detailPanelShadow: 'none',

      searchBarBg: 'rgba(5, 13, 31, 0.9)',
      searchDropdownBg: 'rgba(5, 13, 31, 0.95)',
      searchBorder: 'rgba(0,212,255,0.15)',
      searchFocusBorder: 'rgba(0,212,255,0.4)',
      searchDropdownShadow: '0 20px 60px rgba(0,0,0,0.7)',
      searchBlur: 'blur(20px)',
      searchDropdownBlur: 'blur(24px)',

      secondarySurface: 'rgba(255,255,255,0.03)',
      cardSurface: 'rgba(255,255,255,0.025)',
      separatorColor: 'rgba(0,212,255,0.15)',
      subtleDivider: 'rgba(255,255,255,0.08)',
    },
    text: {
      primary: '#FFFFFF',
      secondary: '#7BA7CC',
      muted: '#3D6080',
      heading: '#00D4FF',
      inverse: '#000000',
    },
  },

  [THEME_IDS.SOLID_LIGHT]: {
    id: THEME_IDS.SOLID_LIGHT,
    label: 'Solid Light',
    isSolidLight: true,
    colorScheme: 'light',
    surfaces: {
      mainPanel: '#F1F1EF',
      secondaryPanel: '#E8E8E6',
      cardSurface: '#F6F6F4',
      border: '#D0D0CE',
      subtleSeparator: '#DADAD8',

      hudPanelBg: '#F1F1EF',
      hudPanelBorder: '1px solid #D0D0CE',
      hudPanelShadow: '0 8px 24px rgba(0,0,0,0.28)',
      hudPanelBlur: 'none',

      settingsPanelBg: '#F1F1EF',
      settingsPanelBorder: '1px solid #D0D0CE',
      settingsPanelBlur: 'none',

      detailPanelBg: '#F1F1EF',
      detailPanelBorder: '1px solid #D0D0CE',
      detailPanelBlur: 'none',
      detailPanelShadow: '0 12px 32px rgba(0,0,0,0.32)',

      searchBarBg: '#F1F1EF',
      searchDropdownBg: '#F1F1EF',
      searchBorder: '#D0D0CE',
      searchFocusBorder: '#000000',
      searchDropdownShadow: '0 18px 48px rgba(0,0,0,0.32)',
      searchBlur: 'none',
      searchDropdownBlur: 'none',

      secondarySurface: '#E8E8E6',
      separatorColor: '#DADAD8',
      subtleDivider: '#DADAD8',
    },
    text: {
      primary: '#000000',
      secondary: '#222222',
      muted: '#222222',
      heading: '#000000',
      inverse: '#F6F6F4',
    },
  },
}

export function normalizeThemeId(value) {
  return value === THEME_IDS.SOLID_LIGHT ? THEME_IDS.SOLID_LIGHT : THEME_IDS.TRANSLUCENT
}

export function getThemeDefinition(themeId) {
  return THEMES[normalizeThemeId(themeId)]
}

export function readStoredTheme(storage) {
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null)
    if (!store || typeof store.getItem !== 'function') return THEME_IDS.TRANSLUCENT
    return normalizeThemeId(store.getItem(THEME_STORAGE_KEY))
  } catch {
    return THEME_IDS.TRANSLUCENT
  }
}

export function persistTheme(themeId, storage) {
  const normalized = normalizeThemeId(themeId)
  try {
    const store = storage ?? (typeof globalThis !== 'undefined' && 'localStorage' in globalThis ? globalThis.localStorage : null)
    if (store && typeof store.setItem === 'function') {
      store.setItem(THEME_STORAGE_KEY, normalized)
    }
  } catch {
    // Ignore storage quota/privacy mode failures; state still applies in memory.
  }
  return normalized
}
