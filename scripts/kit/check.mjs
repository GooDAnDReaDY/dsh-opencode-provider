import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const PRODUCT_FILES = [
  'package.json',
  'README.md',
  'README.zh.md',
  'README.ru.md',
  'CHANGELOG.md',
  'LICENSE',
  'SECURITY.md',
  '.gitignore',
  '.editorconfig',
  '.gitattributes',
]
export const PLUGIN_FILES = ['cordis.patch.yml']
export const PACK_REQUIRED_FILES = [
  'package.json',
  'README.md',
  'README.zh.md',
  'README.ru.md',
  'CHANGELOG.md',
  'LICENSE',
  'SECURITY.md',
]
export const INTERNAL_FILES = [
  'AGENTS.md',
  'index.md',
  'deploy.sh',
  'docs/design/DESIGN.md',
  'docs/architecture/baseline.md',
  'docs/testing/README.md',
  'docs/deployment/README.md',
  'docs/security/threat-model.md',
  '.gitea/workflows/ci.yml',
  '.gitea/PULL_REQUEST_TEMPLATE.md',
]
const FORBIDDEN_PACK_PREFIXES = [
  'AGENTS.md',
  'index.md',
  'deploy.sh',
  '.gitea/',
  '.worktrees/',
  '.planning/',
  '__pycache__/',
  '.ruff_cache/',
  '.venv/',
  'node_modules/',
  'openwiki/',
]
const MAX_FILE_BYTES = 262144
const PACK_WARN_BYTES = 524288
const PACK_FAIL_BYTES = 1048576
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const EMPTY_CATCH_RE = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g
const SHELL_TRUE_RE = /\bshell\s*:\s*true\b/g

function readText(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), 'utf8')
  } catch (err) {
    return null
  }
}

function pathExists(root, rel) {
  try {
    return fs.existsSync(path.join(root, rel))
  } catch (err) {
    return false
  }
}

function walkFiles(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.worktrees') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

export function findSourceFiles(root) {
  const files = []
  for (const sub of ['lib', 'bin']) walkFiles(path.join(root, sub), files)
  return files.filter((file) => /\.(?:c?m?js)$/.test(file)).sort()
}

export function scanSources(root) {
  const issues = []
  for (const file of findSourceFiles(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/')
    const text = readText(root, rel) || ''
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue
      if (EMPTY_CATCH_RE.test(line)) issues.push({ id: 'empty-catch', file: rel, line: i + 1, message: `empty catch in ${rel}:${i + 1}` })
      EMPTY_CATCH_RE.lastIndex = 0
      if (SHELL_TRUE_RE.test(line)) issues.push({ id: 'shell-true', file: rel, line: i + 1, message: `forbidden shell launch in ${rel}:${i + 1}` })
      SHELL_TRUE_RE.lastIndex = 0
    }
  }
  return issues
}

function isForbiddenPackPath(file) {
  const rel = String(file).replace(/^package\//, '')
  return FORBIDDEN_PACK_PREFIXES.some((prefix) => rel === prefix || (prefix.endsWith('/') && rel.startsWith(prefix)))
}

function extractJsonValue(text) {
  const cands=[text.indexOf('{'),text.indexOf('[')].filter(x=>x>=0)
  if(!cands.length) throw new Error('no JSON value in npm pack output')
  const start=Math.min(...cands);const stack=[];let str=false;let esc=false
  for(let i=start;i<text.length;i++){const ch=text[i]
    if(str){if(esc)esc=false;else if(ch==='\\')esc=true;else if(ch==='"')str=false;continue}
    if(ch==='"')str=true
    else if(ch==='{')stack.push('}')
    else if(ch==='[')stack.push(']')
    else if(ch==='}'||ch===']'){if(ch!==stack.pop())throw new Error('unbalanced JSON');if(!stack.length)return text.slice(start,i+1)}
  }
  throw new Error('unterminated JSON in npm pack output')
}

export function checkPack(root, pkg) {
  const checks = []
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const run = spawnSync(npmCommand, ['pack', '--dry-run', '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, npm_config_loglevel: 'error' },
  })
  if (run.error || run.status !== 0) {
    checks.push({ id: 'pack-run', ok: false, severity: 'error', message: `npm pack --dry-run failed: ${(run.error?.message || run.stderr || run.stdout || '').trim().slice(0, 300)}` })
    return { checks, stats: null }
  }
  let data
  try {
    const text = run.stdout
    data = JSON.parse(extractJsonValue(text))
  } catch (err) {
    checks.push({ id: 'pack-json', ok: false, severity: 'error', message: `cannot parse npm pack output: ${err.message}` })
    return { checks, stats: null }
  }
  let info = null
  if (Array.isArray(data)) info = data[0] || null
  else if (data && typeof data === 'object') info = Array.isArray(data.files) ? data : (data[Object.keys(data)[0]] || null)
  if (!info || !Array.isArray(info.files)) {
    checks.push({ id: 'pack-json', ok: false, severity: 'error', message: 'npm pack output has no files list' })
    return { checks, stats: null }
  }
  const paths = info.files.map((file) => String(file.path).replace(/^package\//, ''))
  const forbidden = paths.filter((file) => isForbiddenPackPath(file))
  checks.push({
    id: 'pack-forbidden',
    ok: forbidden.length === 0,
    severity: 'error',
    message: forbidden.length ? `forbidden files in package: ${forbidden.slice(0, 8).join(', ')}` : 'no forbidden files in package',
  })
  const large = info.files.filter((file) => Number(file.size) > MAX_FILE_BYTES).map((file) => `${file.path} (${file.size} B)`)
  checks.push({
    id: 'pack-large-files',
    ok: large.length === 0,
    severity: 'error',
    message: large.length ? `files exceed 256 KiB: ${large.slice(0, 5).join(', ')}` : 'all packaged files are within 256 KiB',
  })
  const required = [...PACK_REQUIRED_FILES]
  if (!pkg?.dshKit) required.push(...PLUGIN_FILES)
  const missing = required.filter((file) => !paths.includes(file))
  checks.push({
    id: 'pack-required',
    ok: missing.length === 0,
    severity: 'error',
    message: missing.length ? `missing product files in package: ${missing.join(', ')}` : 'all required product files are packaged',
  })
  const size = Number(info.size || 0)
  if (size > PACK_FAIL_BYTES) {
    checks.push({ id: 'pack-size', ok: false, severity: 'error', message: `package size ${size} B exceeds ${PACK_FAIL_BYTES} B` })
  } else if (size > PACK_WARN_BYTES) {
    checks.push({ id: 'pack-size', ok: true, severity: 'warning', message: `package size ${size} B exceeds 512 KiB budget; consider trimming` })
  } else {
    checks.push({ id: 'pack-size', ok: true, severity: 'error', message: `package size ${size} B is within budget` })
  }
  return { checks, stats: { size, fileCount: paths.length, unpackedSize: Number(info.unpackedSize || 0) } }
}

export function runChecks({ root = process.cwd(), pack = true, internal = true } = {}) {
  const checks = []
  const add = (id, ok, message, severity = 'error') => {
    checks.push({ id, ok: Boolean(ok), severity, message })
  }
  const absRoot = path.resolve(root)
  const pkgText = readText(absRoot, 'package.json')
  let pkg = null
  if (!pkgText) {
    add('package-json', false, 'package.json is missing')
  } else {
    try {
      pkg = JSON.parse(pkgText)
      add('package-json', true, 'package.json is valid JSON')
    } catch (err) {
      add('package-json', false, `package.json is invalid JSON: ${err.message}`)
    }
  }
  const isKit = Boolean(pkg && pkg.dshKit === true)
  const productFiles = isKit ? PRODUCT_FILES : [...PRODUCT_FILES, ...PLUGIN_FILES]
  for (const rel of productFiles) {
    add(`product:${rel}`, pathExists(absRoot, rel), pathExists(absRoot, rel) ? `product file present: ${rel}` : `missing required product file: ${rel}`)
  }
  if (internal) {
    for (const rel of INTERNAL_FILES) {
      add(`internal:${rel}`, pathExists(absRoot, rel), pathExists(absRoot, rel) ? `internal standard file present: ${rel}` : `missing internal standard file: ${rel}`)
    }
    if (pathExists(absRoot, INTERNAL_FILES[0])) {
      const agents = readText(absRoot, INTERNAL_FILES[0]) || ''
      add('agents-content', /dsh-plugin-kit|goodandready|DSH/i.test(agents), 'AGENTS.md has project context')
    }
  }

  if (pkg) {
    add('pkg-name', typeof pkg.name === 'string' && pkg.name.startsWith('@goodandready/'), 'package name uses @goodandready scope')
    add('pkg-version', typeof pkg.version === 'string' && SEMVER_RE.test(pkg.version), 'package version is semver')
    add('pkg-license', pkg.license === 'MIT', 'package license is MIT')
    add('pkg-engines', Boolean(pkg.engines && typeof pkg.engines.node === 'string'), 'package engines.node is declared')
    const filesField = Array.isArray(pkg.files) ? pkg.files : []
    add('pkg-files', (filesField.includes('lib/') || filesField.includes('lib')) && filesField.includes('README.md') && filesField.includes('LICENSE'), 'package files allowlist includes lib/, README.md, LICENSE')
    const forbiddenInFiles = filesField.filter((entry) => FORBIDDEN_PACK_PREFIXES.some((prefix) => String(entry) === prefix || (prefix.endsWith('/') && String(entry).startsWith(prefix))))
    add('pkg-files-forbidden', forbiddenInFiles.length === 0, forbiddenInFiles.length ? `files allowlist contains forbidden paths: ${forbiddenInFiles.join(', ')}` : 'files allowlist contains no forbidden paths')
    if (!isKit) {
      const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
      add('pkg-repository', typeof repoUrl === 'string' && /^https:\/\//.test(repoUrl), 'package repository URL is public https metadata')
      add('pkg-bugs', Boolean(pkg.bugs && (typeof pkg.bugs === 'string' || typeof pkg.bugs.url === 'string')), 'package bugs URL is declared')
      add('pkg-homepage', typeof pkg.homepage === 'string' && /^https:\/\//.test(pkg.homepage), 'package homepage is declared')
      add('pkg-private', pkg.private !== true, 'package is not marked private')
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }
      add('no-kit-dependency', !Object.prototype.hasOwnProperty.call(deps, '@goodandready/dsh-plugin-kit'), 'plugin does not depend on the internal kit package')
      const kitMetaText = readText(absRoot, 'lib/kit/kit-version.json')
      let kitMeta = null
      if (kitMetaText !== null) {
        try {
          kitMeta = JSON.parse(kitMetaText)
        } catch (err) {
          kitMeta = null
        }
      }
      add(
        'kit-vendored',
        Boolean(kitMeta && kitMeta.name === '@goodandready/dsh-plugin-kit' && typeof kitMeta.version === 'string' && kitMeta.version),
        kitMeta ? `vendored kit version ${kitMeta.version}` : 'missing lib/kit/kit-version.json (vendor kit into the plugin)',
      )
      const vendoredIndex = readText(absRoot, 'lib/kit/index.js')
      add('kit-files', vendoredIndex !== null, vendoredIndex !== null ? 'vendored kit runtime modules present' : 'missing lib/kit/index.js')
    }

    if (typeof pkg.version === 'string') {
      const changelog = readText(absRoot, 'CHANGELOG.md') || ''
      const versionRe = new RegExp(`^##\\s+v?\\[?${pkg.version.replace(/\./g, '\\.')}\\]?\\b`, 'm')
      add('doc-version-changelog', versionRe.test(changelog), versionRe.test(changelog) ? `CHANGELOG has section for ${pkg.version}` : `CHANGELOG lacks section for ${pkg.version}`)
      for (const doc of ['index.md', 'docs/design/DESIGN.md']) {
        const text = readText(absRoot, doc)
        if (text === null) continue
        add(`doc-version:${doc}`, text.includes(pkg.version), text.includes(pkg.version) ? `${doc} reflects ${pkg.version}` : `${doc} does not mention ${pkg.version}`)
      }
    }
  }

  const gitignore = readText(absRoot, '.gitignore')
  if (gitignore !== null) add('gitignore-openwiki', /(?:^|\n)\s*openwiki\/?\s*(?:\n|$)/.test(gitignore), '.gitignore ignores openwiki/')
  const zh = readText(absRoot, 'README.zh.md')
  if (zh !== null) add('readme-zh', /[\u4e00-\u9fff]/.test(zh), 'README.zh.md contains Chinese text')
  const ru = readText(absRoot, 'README.ru.md')
  if (ru !== null) add('readme-ru', /[\u0400-\u04FF]/.test(ru), 'README.ru.md contains Russian text')
  const security = readText(absRoot, 'SECURITY.md')
  if (security !== null) add('security-policy', /report|vulnerab/i.test(security) && /advis|security/i.test(security), 'SECURITY.md explains private vulnerability reporting')

  const sourceIssues = scanSources(absRoot)
  for (const id of ['empty-catch', 'shell-true']) {
    const found = sourceIssues.filter((issue) => issue.id === id)
    add(`source:${id}`, found.length === 0, found.length ? found.slice(0, 6).map((issue) => issue.message).join('; ') : `no ${id} in lib/ or bin/`)
  }

  let packStats = null
  if (pack) {
    const packResult = checkPack(absRoot, pkg)
    checks.push(...packResult.checks)
    packStats = packResult.stats
  }

  const errors = checks.filter((check) => !check.ok && check.severity === 'error')
  const warnings = checks.filter((check) => check.severity === 'warning')
  return {
    ok: errors.length === 0,
    root: absRoot,
    checks,
    errors,
    warnings,
    stats: { total: checks.length, errors: errors.length, warnings: warnings.length, pack: packStats },
  }
}
