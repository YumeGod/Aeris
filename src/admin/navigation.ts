import { userStates, type Data, type Section, type UserFilter } from './api.ts'

const groups = {
  overview: '站点概览',
  users: '用户与邮箱',
  registration: '注册与邀请',
  events: '安全日志',
  system: '系统与配置',
} as const
type Group = keyof typeof groups
const parent = { mailboxes: 'users', config: 'system' } as const

export function parseRoute(hash: string) {
  const [name, option] = hash.slice(1).split('/')
  const section = Object.hasOwn(groups, name) || Object.hasOwn(parent, name) ? (name as Section) : 'overview'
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
  const links = (Object.keys(groups) as Group[])
    .filter((key) => key !== 'registration' || config?.registration !== false || key === section)
    .map((value) => ({ value, label: value === 'users' && !mailboxes ? '本站用户' : groups[value] }))
  return { group, mailboxes, links, title: links.find((link) => link.value === group)!.label }
}
