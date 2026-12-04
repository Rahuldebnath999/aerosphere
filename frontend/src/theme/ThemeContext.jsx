import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  THEME_IDS,
  THEME_STORAGE_KEY,
  getThemeDefinition,
  normalizeThemeId,
  persistTheme,
  readStoredTheme,
} from './themes'

const ThemeContext = createContext({
  themeId: THEME_IDS.TRANSLUCENT,
  theme: getThemeDefinition(THEME_IDS.TRANSLUCENT),
  isSolidLight: false,
  setTheme: () => {},
})

export function ThemeProvider({ children }) {
  const [themeId, setThemeId] = useState(() => readStoredTheme())

  useEffect(() => {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.theme = themeId
    }
  }, [themeId])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const handleStorage = (event) => {
      if (event.key === THEME_STORAGE_KEY) {
        setThemeId(normalizeThemeId(event.newValue))
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])

  const setTheme = useCallback((nextThemeId) => {
    const normalized = persistTheme(nextThemeId)
    setThemeId(normalized)
  }, [])

  const value = useMemo(() => {
    const definition = getThemeDefinition(themeId)
    return {
      themeId: definition.id,
      theme: definition,
      isSolidLight: definition.isSolidLight,
      setTheme,
    }
  }, [themeId, setTheme])

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  return useContext(ThemeContext)
}
