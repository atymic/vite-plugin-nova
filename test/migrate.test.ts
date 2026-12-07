import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { migrate } from '../src/migrate.ts'

const repoRoot = path.resolve(import.meta.dirname, '..')
const fixtures = path.join(import.meta.dirname, 'fixtures')
const workdirs: string[] = []

afterEach(() => {
  for (const dir of workdirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function copyFixture(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vite-plugin-nova-migrate-${name}-`))
  fs.cpSync(path.join(fixtures, name), dir, { recursive: true })
  workdirs.push(dir)

  return dir
}

const readJson = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))

describe('migrate', () => {
  it('swaps laravel-mix for vite in package.json', () => {
    const dir = copyFixture('mix-tool')

    migrate(dir, { pluginVersion: '^1.0.0', viteVersion: '^8.0.0' })

    const pkg = readJson(dir, 'package.json')

    expect(pkg.devDependencies).toEqual({
      postcss: '^8.3.11',
      vite: '^8.0.0',
      'vite-plugin-nova': '^1.0.0',
      vue: '^3.5.0',
    })
    expect(pkg.dependencies).toEqual({ axios: '^1.15.0' })
    expect(pkg.resolutions).toEqual({ uuid: '^11.1.1' })
    expect(pkg.scripts).toEqual({
      dev: 'vite build --mode development',
      development: 'vite build --mode development',
      watch: 'vite build --watch --mode development',
      prod: 'vite build',
      production: 'vite build',
      'nova:install': "npm --prefix='../../vendor/laravel/nova' ci",
      build: 'vite build',
    })
  })

  it('keeps the package.json indentation', () => {
    const dir = copyFixture('mix-tool')

    migrate(dir)

    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toMatch(/^\{\n {4}"private"/)
  })

  it('defaults the plugin version to this package version', () => {
    const dir = copyFixture('mix-tool')

    migrate(dir)

    expect(readJson(dir, 'package.json').devDependencies['vite-plugin-nova']).toBe(`^${readJson(repoRoot, 'package.json').version}`)
  })

  it('writes a zero-option config for conventional paths and deletes the mix files', () => {
    const dir = copyFixture('mix-tool')

    migrate(dir)

    expect(fs.readFileSync(path.join(dir, 'vite.config.mjs'), 'utf8')).toContain('plugins: [nova()]')
    expect(fs.existsSync(path.join(dir, 'webpack.mix.js'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'nova.mix.js'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'postcss.config.js'))).toBe(true)
  })

  it('passes non-conventional entry and stylesheet paths to the plugin', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(
      path.join(dir, 'webpack.mix.js'),
      "mix.setPublicPath('dist').js('resources/js/main.js', 'js').vue({ version: 3 }).css('resources/css/app.css', 'css')",
    )

    const { config } = migrate(dir, { dryRun: true })

    expect(config).toContain("nova({ entry: 'resources/js/main.js', css: 'resources/css/app.css' })")
  })

  it('warns about mix calls and require() it cannot translate', () => {
    const dir = copyFixture('mix-tool')
    fs.appendFileSync(path.join(dir, 'webpack.mix.js'), "\nmix.copy('resources/img', 'dist/img')\n")
    fs.appendFileSync(path.join(dir, 'resources', 'js', 'tool.js'), "\nconst lodash = require('lodash')\n")

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([
      expect.stringContaining(`${path.join('resources', 'js', 'tool.js')} uses require()`),
      expect.stringContaining('mix.copy()'),
    ])
  })

  it('keeps buffer when the component imports it', () => {
    const dir = copyFixture('mix-tool')
    fs.appendFileSync(path.join(dir, 'resources', 'js', 'tool.js'), "\nimport { Buffer } from 'buffer'\nwindow.B = Buffer\n")

    migrate(dir)

    const pkg = readJson(dir, 'package.json')

    expect(pkg.devDependencies.buffer).toBe('^4.3.0')
    expect(pkg.devDependencies).not.toHaveProperty('process')
  })

  it('warns about CommonJS configs under "type": "module"', () => {
    const dir = copyFixture('mix-tool')
    const pkg = readJson(dir, 'package.json')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, type: 'module' }))

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toContainEqual(expect.stringContaining('postcss.config.js is CommonJS'))
  })

  it('adds PostCSS plugins laravel-mix used to provide, at their installed version', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'postcss.config.js'), "module.exports = { plugins: [require('postcss-import'), require('tailwindcss')] }\n")
    fs.mkdirSync(path.join(dir, 'node_modules', 'postcss-import'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', 'postcss-import', 'package.json'), '{"version": "14.1.0"}')

    const { warnings } = migrate(dir)
    const pkg = readJson(dir, 'package.json')

    expect(pkg.devDependencies['postcss-import']).toBe('^14.1.0')
    expect(pkg.devDependencies).not.toHaveProperty('tailwindcss')
    expect(warnings).toContainEqual(expect.stringContaining('uses tailwindcss'))
  })

  it('reads object-style PostCSS plugin names', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'postcss.config.js'), "module.exports = { plugins: { 'postcss-import': {}, autoprefixer: {} } }\n")

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toContainEqual(expect.stringContaining('uses postcss-import'))
  })

  it('warns about imports that only resolve through a parent node_modules', () => {
    const dir = copyFixture('mix-tool')
    fs.appendFileSync(
      path.join(dir, 'resources', 'js', 'tool.js'),
      "\nimport { CheckIcon } from '@heroicons/vue/solid'\nimport axios from 'axios'\nimport { ref } from 'vue'\nimport { FormField } from 'laravel-nova'\nimport path from 'node:path'\nimport Local from '@/components/Local.vue'\nwindow.x = [CheckIcon, axios, ref, FormField, path, Local]\n",
    )

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([expect.stringContaining('imports @heroicons/vue, which')])
  })

  it('migrates a standard Nova webpack.mix.js without warnings', () => {
    const dir = copyFixture('mix-tool')

    const { warnings, config } = migrate(dir)

    expect(warnings).toEqual([])
    expect(config).toContain('plugins: [nova()]')
  })

  it('leaves an existing vite config alone on a second run', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'webpack.mix.js'), "mix.setPublicPath('dist').js('resources/js/main.js', 'js')")
    migrate(dir)
    const firstConfig = fs.readFileSync(path.join(dir, 'vite.config.mjs'), 'utf8')

    const { warnings, changes } = migrate(dir)

    expect(firstConfig).toContain("entry: 'resources/js/main.js'")
    expect(fs.readFileSync(path.join(dir, 'vite.config.mjs'), 'utf8')).toBe(firstConfig)
    expect(changes).not.toContain('write vite.config.mjs')
    expect(warnings).toContainEqual(expect.stringContaining('vite.config.mjs already exists'))
  })

  it('replaces an existing vite config with --force', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'vite.config.js'), 'export default {}\n')

    const { changes } = migrate(dir, { force: true })

    expect(changes).toContain('overwrite vite.config.js with vite.config.mjs')
    expect(fs.existsSync(path.join(dir, 'vite.config.js'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'vite.config.mjs'), 'utf8')).toContain('nova()')
  })

  it('reads unquoted PostCSS plugin keys and ignores their nested options', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(
      path.join(dir, 'postcss.config.js'),
      "module.exports = {\n  plugins: {\n    tailwindcss: { config: './tailwind.config.js' },\n    autoprefixer: {},\n  },\n}\n",
    )

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([
      expect.stringContaining('uses tailwindcss'),
      expect.stringContaining('uses autoprefixer'),
    ])
  })

  it('warns about PostCSS plugins passed inline to mix and keeps webpack.mix.js as a backup', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(
      path.join(dir, 'webpack.mix.js'),
      "mix.setPublicPath('dist').js('resources/js/tool.js', 'js').postCss('resources/css/tool.css', 'css', [require('tailwindcss')])",
    )

    const { warnings } = migrate(dir)

    expect(warnings).toContainEqual(expect.stringContaining('mix.postCss() passes PostCSS plugins inline'))
    expect(fs.existsSync(path.join(dir, 'webpack.mix.js'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'webpack.mix.js.bak'), 'utf8')).toContain("require('tailwindcss')")
  })

  it('carries a custom output file name and public path into the config', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'webpack.mix.js'), "mix.setPublicPath('build/').js('resources/js/tool.js', 'js/acme-tool.js').css('resources/css/tool.css', 'css/acme-tool.css')")

    const { warnings, config } = migrate(dir, { dryRun: true })

    expect(config).toContain("nova({ css: 'resources/css/tool.css', fileName: 'acme-tool', outDir: 'build' })")
    expect(warnings).toEqual([])
  })

  it('warns when mix wrote outside the js and css folders', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'webpack.mix.js'), "mix.setPublicPath('dist').js('resources/js/tool.js', 'scripts')")

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([expect.stringContaining('writes the script to scripts/tool.js')])
  })

  it('warns about extra entries and keeps webpack.mix.js as a backup', () => {
    const dir = copyFixture('mix-tool')
    fs.writeFileSync(path.join(dir, 'webpack.mix.js'), "mix.setPublicPath('dist').js('resources/js/tool.js', 'js').js('resources/js/extra.js', 'js')")

    const { warnings, changes } = migrate(dir)

    expect(warnings).toEqual([expect.stringContaining('builds 2 scripts (resources/js/tool.js, resources/js/extra.js)')])
    expect(changes).toContain('rename webpack.mix.js to webpack.mix.js.bak (it has config to port by hand)')
    expect(fs.existsSync(path.join(dir, 'webpack.mix.js.bak'))).toBe(true)
  })

  it('backs up webpack.mix.js instead of deleting it when calls need porting', () => {
    const dir = copyFixture('mix-tool')
    fs.appendFileSync(path.join(dir, 'webpack.mix.js'), "\nmix.copy('resources/img', 'dist/img')\n")

    migrate(dir)

    expect(fs.readFileSync(path.join(dir, 'webpack.mix.js.bak'), 'utf8')).toContain('mix.copy(')
    expect(fs.existsSync(path.join(dir, 'nova.mix.js'))).toBe(false)
  })

  it('warns about process.env variables other than NODE_ENV', () => {
    const dir = copyFixture('mix-tool')
    fs.appendFileSync(path.join(dir, 'resources', 'js', 'tool.js'), '\nwindow.key = process.env.MIX_PUSHER_KEY + process.env.NODE_ENV + process.env.MIX_PUSHER_KEY\n')

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([expect.stringContaining('reads process.env.MIX_PUSHER_KEY. Mix inlined')])
  })

  it('warns about scripts that still run mix', () => {
    const dir = copyFixture('mix-tool')
    const pkg = readJson(dir, 'package.json')
    pkg.scripts['production:analyze'] = 'mix --production --mix-config=webpack.analyze.js'
    pkg.scripts.lint = 'eslint resources/js --ext .js,.vue'
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 4))

    const { warnings } = migrate(dir, { dryRun: true })

    expect(warnings).toEqual([expect.stringContaining('Script "production:analyze" still runs mix')])
  })

  it('changes nothing on a dry run', () => {
    const dir = copyFixture('mix-tool')
    const before = fs.readFileSync(path.join(dir, 'package.json'), 'utf8')

    const { changes } = migrate(dir, { dryRun: true })

    expect(changes.length).toBeGreaterThan(0)
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(before)
    expect(fs.existsSync(path.join(dir, 'webpack.mix.js'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'vite.config.mjs'))).toBe(false)
  })

  it('produces a project that builds with its generated vite.config.mjs', async () => {
    const dir = copyFixture('mix-tool')
    migrate(dir)

    fs.mkdirSync(path.join(dir, 'node_modules'))
    fs.symlinkSync(repoRoot, path.join(dir, 'node_modules', 'vite-plugin-nova'))
    fs.symlinkSync(path.join(repoRoot, 'node_modules', 'vite'), path.join(dir, 'node_modules', 'vite'))

    await build({ root: dir, configFile: path.join(dir, 'vite.config.mjs'), logLevel: 'silent' })

    expect(fs.existsSync(path.join(dir, 'dist', 'js', 'tool.js'))).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'dist', 'css', 'tool.css'), 'utf8')).toContain('.from-stylesheet')
    expect(Object.keys(readJson(dir, 'dist/mix-manifest.json'))).toEqual(['/js/tool.js', '/css/tool.css'])
  })

  it('migrates several directories from the command line', () => {
    const first = copyFixture('mix-tool')
    const second = copyFixture('mix-tool')

    const output = execFileSync(process.execPath, [path.join(repoRoot, 'dist', 'cli.js'), 'migrate', first, second], { encoding: 'utf8' })

    expect(output).toContain('✓ write vite.config.mjs')
    expect(fs.existsSync(path.join(first, 'vite.config.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(second, 'vite.config.mjs'))).toBe(true)
  })

  it('exits non-zero when a directory has no package.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vite-plugin-nova-migrate-empty-'))
    workdirs.push(dir)

    expect(() => execFileSync(process.execPath, [path.join(repoRoot, 'dist', 'cli.js'), 'migrate', dir], { stdio: 'pipe' })).toThrow()
  })
})
