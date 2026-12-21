import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { installExact, resolveDshHome, runtime } from '../src/plugin-updater.ts'

function makeFakeCli(tmpDir: string): string {
  const packageDir = join(tmpDir, 'fake-dsh')
  mkdirSync(packageDir, { recursive: true })
  const cliEntry = join(packageDir, 'cli.js')
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', bin: 'cli.js' }))
  writeFileSync(cliEntry, '')
  return cliEntry
}

function fakeSpawn() {
  const calls: Array<{ args: string[]; cwd?: unknown; env?: NodeJS.ProcessEnv | undefined }> = []
  const impl = ((_command: string, args: string[], options?: { cwd?: unknown; env?: NodeJS.ProcessEnv }) => {
    calls.push({ args, cwd: options?.cwd, env: options?.env })
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
      kill: () => void
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    queueMicrotask(() => child.emit('exit', 0))
    return child
  }) as unknown as typeof import('node:child_process').spawn
  return { impl, calls }
}

async function withPatchedProcess(
  options: { dshHome?: string | undefined; profileDir?: string | undefined; profileName?: string | undefined; argv: string[] },
  fn: () => Promise<void> | void,
): Promise<void> {
  const savedArgv = process.argv.slice()
  const savedHome = process.env.DSH_HOME
  const savedProfileDir = process.env.DSH_PROFILE_DIR
  const savedProfileName = process.env.DSH_PROFILE_NAME
  try {
    if (options.dshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = options.dshHome
    if (options.profileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = options.profileDir
    if (options.profileName === undefined) delete process.env.DSH_PROFILE_NAME
    else process.env.DSH_PROFILE_NAME = options.profileName
    process.argv.splice(0, process.argv.length, ...options.argv)
    await fn()
  } finally {
    process.argv.splice(0, process.argv.length, ...savedArgv)
    if (savedHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedHome
    if (savedProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = savedProfileDir
    if (savedProfileName === undefined) delete process.env.DSH_PROFILE_NAME
    else process.env.DSH_PROFILE_NAME = savedProfileName
  }
}

test('updater #230: runtime resolves web profile under DSH_HOME', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    await withPatchedProcess(
      { dshHome: '/sandbox', profileDir: undefined, profileName: undefined, argv: ['node', cli, 'web'] },
      () => {
        const target = runtime()
        assert.equal(target.profileName, 'web')
        assert.equal(target.dshHome, resolve('/sandbox'))
        assert.equal(target.profileDir, resolve('/sandbox', 'profiles', 'web'))
        assert.equal(target.cliEntry, cli)
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: runtime resolves named profile under DSH_HOME', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    const home = join(tmpDir, 'home')
    await withPatchedProcess(
      { dshHome: home, profileDir: undefined, profileName: undefined, argv: ['node', cli, '--profile', 'work'] },
      () => {
        const target = runtime()
        assert.equal(target.profileName, 'work')
        assert.equal(target.profileDir, join(home, 'profiles', 'work'))
        assert.equal(target.dshHome, home)
        assert.equal(target.cliEntry, cli)
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: explicit profile directory wins and child env/cwd/args align', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    const explicitHome = join(tmpDir, 'explicit-home')
    const explicitDir = join(explicitHome, 'profiles', 'work')
    mkdirSync(explicitDir, { recursive: true })
    const wrongHome = join(tmpDir, 'other-home')
    const spawn = fakeSpawn()
    await withPatchedProcess(
      {
        dshHome: wrongHome,
        profileDir: explicitDir,
        profileName: undefined,
        argv: ['node', cli, '--profile', 'work'],
      },
      async () => {
        const target = runtime()
        assert.equal(target.profileName, 'work')
        assert.equal(target.profileDir, explicitDir)
        assert.equal(target.dshHome, explicitHome)
        assert.equal(target.cliEntry, cli)
        await installExact(target, '@goodandready/dsh-opencode-provider@0.5.54', {
          registry: 'https://registry.example.test',
          spawnImpl: spawn.impl,
        })
        const call = spawn.calls[0]
        assert.ok(call)
        assert.deepEqual(call.args, [
          cli, 'plugin', '--profile', 'work', 'add',
          '@goodandready/dsh-opencode-provider@0.5.54',
          '--registry=https://registry.example.test',
        ])
        assert.equal(call.cwd, explicitDir)
        assert.equal(call.env?.DSH_HOME, explicitHome)
        assert.equal(call.env?.DSH_PROFILE_DIR, explicitDir)
        assert.equal(call.env?.ELECTRON_RUN_AS_NODE, '1')
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: explicit argv profile directory resolves its DSH_HOME', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    const home = join(tmpDir, 'home')
    const explicitDir = join(home, 'profiles', 'work')
    mkdirSync(explicitDir, { recursive: true })
    await withPatchedProcess(
      { dshHome: home, profileDir: undefined, profileName: undefined, argv: ['node', cli, explicitDir] },
      () => {
        const target = runtime()
        assert.equal(target.profileName, 'work')
        assert.equal(target.profileDir, explicitDir)
        assert.equal(target.dshHome, home)
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: blank DSH_HOME and blank DSH_PROFILE_DIR fall back to ~/.dsh', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    await withPatchedProcess(
      { dshHome: '   ', profileDir: '  ', profileName: undefined, argv: ['node', cli, 'web'] },
      () => {
        const target = runtime()
        assert.equal(target.profileName, 'web')
        assert.equal(target.profileDir, resolve(homedir(), '.dsh', 'profiles', 'web'))
        assert.equal(target.dshHome, resolve(homedir(), '.dsh'))
        assert.equal(resolveDshHome(), resolve(homedir(), '.dsh'))
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: profile name/directory conflict disables automatic installation', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    const home = join(tmpDir, 'home')
    const webDir = join(home, 'profiles', 'web')
    mkdirSync(webDir, { recursive: true })
    const spawn = fakeSpawn()
    await withPatchedProcess(
      { dshHome: home, profileDir: webDir, profileName: undefined, argv: ['node', cli, '--profile', 'work'] },
      async () => {
        const target = runtime()
        assert.equal(target.profileConflict, true)
        assert.equal(target.cliEntry, undefined)
        await assert.rejects(
          installExact(target, '@goodandready/dsh-opencode-provider@0.5.54', { spawnImpl: spawn.impl }),
          /unavailable/,
        )
        assert.equal(spawn.calls.length, 0, 'conflicting target must never spawn the CLI')
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('updater #230: non-standard explicit directory disables automatic installation', async () => {
  const tmpDir = mkdtempSync(join(process.env.TEMP ?? '/tmp', 'dsh-updater-home-'))
  try {
    const cli = makeFakeCli(tmpDir)
    const customDir = join(tmpDir, 'custom-profile')
    mkdirSync(customDir, { recursive: true })
    await withPatchedProcess(
      { dshHome: join(tmpDir, 'home'), profileDir: customDir, profileName: undefined, argv: ['node', cli, 'web'] },
      () => {
        const target = runtime()
        assert.equal(target.profileConflict, true)
        assert.equal(target.cliEntry, undefined)
      },
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})
