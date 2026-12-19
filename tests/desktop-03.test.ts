import test from 'node:test'
import assert from 'node:assert/strict'
import { requirePost } from '../src/route-guard.ts'
import { isTrustedUpdateRequest } from '../src/plugin-updater.ts'

test('DSH 0.3 admitted owner peer accepts Desktop writes and updater (#228)', () => {
  const owner = { principal: { kind: 'owner' } }
  const req = (over: Record<string, unknown> = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-plugin-update': '1', host: '127.0.0.1:3080', cookie: 'dsh-desktop-session=secret' },
    socket: { remoteAddress: '127.0.0.1' },
    ...over
  })
  const res = { setHeader() {}, end() {}, writeHead() {} } as never
  assert.equal(requirePost(req() as never, res, owner), true)
  assert.equal(requirePost(req() as never, res, { principal: { kind: 'guest' } }), false)
  assert.equal(requirePost(req({ headers: { 'content-type': 'application/json', host: '127.0.0.1:3080' } }) as never, res, owner), true)
  assert.equal(requirePost(req() as never, res), false)
  assert.equal(isTrustedUpdateRequest(req() as never, owner), true)
  assert.equal(isTrustedUpdateRequest(req() as never, { principal: { kind: 'guest' } }), false)
  assert.equal(isTrustedUpdateRequest(req({ headers: { host: '127.0.0.1:3080' } }) as never, owner), false)
  assert.equal(isTrustedUpdateRequest(req({ socket: { remoteAddress: '8.8.8.8' } }) as never, owner), false)
})
