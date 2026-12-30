import { t as tr } from '../../locales/i18n.ts'
import { userStates, type Data, type Section, type UserFilter } from './api.ts'

const getGroups = () => ({
  overview: tr("站点概览"),
  users: tr("用户与邮箱"),
  registration: tr("注册与邀请"),
  events: tr("安全日志"),
  system: tr("系统与配置"),
} as const)
type Group = keyof ReturnType<typeof getGroups>
const parent = { mailboxes: 'users', config: 'system' } as const

export function parseRoute(hash: string) {
  const [name, option] = hash.slice(1).split('/')
  const section = Object.hasOwn(getGroups(), name) || Object.hasOwn(parent, name) ? (name as Section) : 'overview'
  const filter = section === 'users' && Object.hasOwn(userStates, option) ? (option as UserFilter) : 'all'
  return { section, filter }
}

export function routeHash(section: Section, filter: UserFilter = 'all') {
  return section === 'users' && filter !== 'all' ? 'users/' + filter : section
}

export function navigation(section: Section, config?: Pick<Data['config'], 'management' | 'registration'>) {
  const group = section === 'mailboxes' || section === 'config' ? parent[section] : section
  // A bookmarked page must still explain why a disabled feature is unavailable.
  const mailboxes = config?.management !== false || section === 'mailboxes'
  const links = (Object.keys(getGroups()) as Group[])
    .filter((key) => key !== 'registration' || config?.registration !== false || key === section)
    .map((value) => ({ value, label: value === 'users' && !mailboxes ? tr("本站用户") : getGroups()[value] }))
  return { group, mailboxes, links, title: links.find((link) => link.value === group)!.label }
}
