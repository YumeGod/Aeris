import { useState, useSyncExternalStore } from 'react'
import { Moon, Sun } from 'lucide-react'
import { Icon } from './Controls'
import { GlassSelect } from './GlassSelect'
import { language, languages, setLanguage, subscribeLanguage, t, type Language } from '../locales/i18n'
import './language.css'

export function useLanguage() {
  return useSyncExternalStore(subscribeLanguage, language, language)
}

// Both workspaces use the same controls. Once signed in, the surrounding
// toolbar owns the moving lens, so no extra glass wrapper is needed.
export function InterfaceTools({ night, onTheme, compact = false }: {
  night: boolean
  onTheme: (theme: 'light' | 'dark') => void
  compact?: boolean
}) {
  const selected = useLanguage()
  const [failed, setFailed] = useState(false)
  function select(value: Language) {
    setFailed(false)
    void setLanguage(value).catch(() => setFailed(true))
  }
  const tools = <>
    <div className="language-switch" data-compact={compact || undefined}>
      <GlassSelect label={t('界面语言')} value={selected} options={languages} onChange={select}
        languageIcon={compact ? 'compact' : 'full'} />
      {failed && <span role="alert" className="pref-account-error">{t('无法载入语言，请重试。')}</span>}
    </div>
    <Icon className="theme" label={night ? t('切换浅色') : t('切换深色')} icon={night ? Sun : Moon}
      onClick={() => onTheme(night ? 'light' : 'dark')} />
  </>
  return compact ? tools : <div className="login-tools">{tools}</div>
}
