import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const dir = mkdtempSync(join(tmpdir(), 'specs-install-'))
const run = (cwd, file, ...args) => execFileSync(file, args,
  { cwd, encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } })
try {
  const archives = ['../media-quality-core', '.'].map(src => {
    const [info] = JSON.parse(run(src, 'npm', 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', dir))
    console.log(info.filename, info.integrity)
    return join(dir, info.filename)
  })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  run(dir, 'npm', 'install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund', ...archives)
  for (const name of ['media-quality-core','media-platform-specs'])
    assert.equal(lstatSync(join(dir, 'node_modules/@kongbu0621', name)).isSymbolicLink(), false)
  cpSync('test/current.json', join(dir, 'current.json'))
  run(dir, process.execPath, '--input-type=module', '-e', `
    import { evaluateVerified, exampleProfiles, exampleCapabilities, pilotFacts } from '@kongbu0621/media-platform-specs'
    if (pilotFacts('douyin').account !== 'UNVERIFIED') throw Error('pilot capability')
    import facts from './current.json' with {type:'json'}
    const p = exampleProfiles()[0], cap = exampleCapabilities(p, 'one')
    cap.requested = ['UPLOAD']
    const run = () => evaluateVerified(p, facts, {title:'试用'}, cap, 50).state
    if (run() !== 'ALLOW') throw Error('current')
    delete facts.cover.report.imageCheckVersion
    if (run() !== 'UNRESOLVED') throw Error('missing')
  `)
  for (const name of ['@types/node','undici-types'])
    cpSync('node_modules/' + name, join(dir, 'node_modules', name), { recursive: true })
  cpSync('test/registry.types.ts', join(dir, 'usage.ts'))
  run(dir, process.execPath, resolve('node_modules/typescript/bin/tsc'), '--noEmit',
    '--strict', '--target', 'es2022', '--module', 'nodenext', 'usage.ts')
  console.log('Installed packages, verified decision and consumer types OK')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
