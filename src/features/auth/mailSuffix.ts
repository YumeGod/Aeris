import type { Provider } from '../../domain/model.ts'
import type { LoginPolicy } from '../../services/persistence.ts'

type SuffixPolicy = Pick<LoginPolicy, 'domain' | 'allowImap' | 'presets'>

export function loginSuffixes(login: SuffixPolicy, providers: readonly Provider[]): string[] {
  const domains = new Set<string>()
  if (login.domain) domains.add(login.domain.toLowerCase())
  if (providers.includes('google')) domains.add('gmail.com')
  if (providers.includes('microsoft')) domains.add('outlook.com')
  if (login.allowImap) {
    for (const domain of Object.keys(login.presets)) domains.add(domain.toLowerCase())
  }
  return [...domains]
}

export function loginAddress(input: string, suffix: string | undefined): string {
  const value = input.trim()
  return value && suffix && !value.includes('@') ? value + '@' + suffix : value
}
