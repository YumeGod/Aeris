import assert from 'node:assert/strict'
import test from 'node:test'
import { navigation, parseRoute, routeHash } from '../../src/features/admin/navigation.ts'

test('all admin bookmarks keep a unique active top-level item', () => {
  const parents = {
    overview: 'overview',
    users: 'users',
    mailboxes: 'users',
    registration: 'registration',
    events: 'events',
    system: 'system',
    config: 'system',
  }
  for (const [section, group] of Object.entries(parents)) {
    assert.deepEqual(parseRoute('#' + routeHash(section)), { section, filter: 'all' })
    const nav = navigation(section)
    assert.equal(nav.group, group)
    assert.equal(nav.links.length, 5)
    assert.deepEqual(
      nav.links.filter((link) => link.value === group),
      [{ value: group, label: nav.title }],
    )
  }
})

test('overview links select the user filter and invalid filters never leak into other pages', () => {
  for (const filter of ['online', 'recent', 'suspended']) {
    assert.deepEqual(parseRoute('#' + routeHash('users', filter)), { section: 'users', filter })
    assert.equal(routeHash('mailboxes', filter), 'mailboxes')
    assert.equal(parseRoute('#events/' + filter).filter, 'all')
  }
  for (const name of ['', 'constructor', '__proto__', 'unknown']) {
    assert.equal(parseRoute('#' + name).section, 'overview')
    assert.equal(parseRoute('#users/' + name).filter, 'all')
  }
})

test('mailbox provisioning and registration are independent capabilities', () => {
  for (const management of [false, true]) {
    for (const registration of [false, true]) {
      const cfg = { management, registration }
      const nav = navigation('users', cfg)
      assert.equal(nav.mailboxes, management)
      assert.equal(nav.title, management ? '用户与邮箱' : '本站用户')
      assert.equal(
        nav.links.some((link) => link.value === 'registration'),
        registration,
      )
      assert.ok(navigation('registration', cfg).links.some((link) => link.value === 'registration'))
      assert.equal(navigation('mailboxes', cfg).mailboxes, true)
    }
  }
})
