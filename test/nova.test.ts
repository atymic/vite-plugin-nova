import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { build, version as viteVersion } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import nova, { NOVA_GLOBALS, type NovaOptions } from '../src/index.ts'

const fixtures = path.resolve(import.meta.dirname, 'fixtures')
const workdirs: string[] = []

afterEach(() => {
  for (const dir of workdirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function copyFixture(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `vite-plugin-nova-${name}-`))
  fs.cpSync(path.join(fixtures, name), dir, { recursive: true })
  workdirs.push(dir)

  return dir
}

async function buildFixture(
  name: string,
  options: NovaOptions = {},
  { mode = 'production', root }: { mode?: string; root?: string } = {},
) {
  const dir = root ?? copyFixture(name)

  await build({
    root: dir,
    configFile: false,
    logLevel: 'silent',
    mode,
    plugins: [nova(options)],
  })

  return {
    dir,
    read: (file: string) => fs.readFileSync(path.join(dir, 'dist', file), 'utf8'),
    exists: (file: string) => fs.existsSync(path.join(dir, 'dist', file)),
  }
}

type Component = { setup: (props: object, context: object) => Record<string, { value: unknown }>; render: unknown }

function runInNova(code: string) {
  const registered: Record<string, Component> = {}
  const vueCalls = new Set<string | symbol>()
  const Vue = new Proxy(
    {},
    {
      get: (_, key) => {
        vueCalls.add(key)

        return (...args: Array<() => unknown>) => (key === 'computed' ? { value: args[0]?.() } : { value: args[0] })
      },
    },
  )

  const context = vm.createContext({
    Vue,
    LaravelNova: { FormField: {} },
    LaravelNovaUi: { Button: {} },
    LaravelNovaUtil: {},
    console: { log: () => {} },
    Nova: {
      booting: (callback: (app: { component: (name: string, component: Component) => void }) => void) =>
        callback({ component: (name, component) => (registered[name] = component) }),
    },
  })

  vm.runInContext(code, context)

  return { registered, vueCalls }
}

describe('vite-plugin-nova', () => {
  it('builds a tool into a single IIFE at the path Nova::script expects', async () => {
    const { read, exists } = await buildFixture('tool')

    expect(exists('js/tool.js')).toBe(true)
    expect(read('js/tool.js').trimStart()).toMatch(/^(var \w+\s*=\s*)?\(function/)
  })

  it('registers the component through Nova.booting using the globals Nova provides', async () => {
    const { read } = await buildFixture('tool')
    const { registered, vueCalls } = runInNova(read('js/tool.js'))

    expect(Object.keys(registered)).toEqual(['fixture-tool'])

    const component = registered['fixture-tool']
    const state = component.setup({}, { expose: () => {} })

    expect(state.label.value).toBe('object:object')
    expect(typeof component.render).toBe('function')
    expect([...vueCalls]).toEqual(expect.arrayContaining(['ref', 'computed']))
  })

  it('keeps vue and every laravel-nova package external', async () => {
    const { read } = await buildFixture('tool')
    const code = read('js/tool.js')

    expect(code).toMatch(/\}\)\(Vue,\s*LaravelNovaUi,\s*LaravelNova\);?\s*$/)
    expect(NOVA_GLOBALS).toEqual({
      vue: 'Vue',
      'laravel-nova': 'LaravelNova',
      'laravel-nova-ui': 'LaravelNovaUi',
      'laravel-nova-util': 'LaravelNovaUtil',
    })

    expect(code).not.toContain('__VUE_HMR_RUNTIME__')
    expect(code).not.toMatch(/function\s+createRenderer\b/)
    expect(code).not.toMatch(/from\s*["'](vue|laravel-nova)/)
  })

  it('merges the stylesheet and SFC styles into dist/css/tool.css', async () => {
    const { read } = await buildFixture('tool')
    const css = read('css/tool.css')

    expect(css).toContain('.from-stylesheet')
    expect(css).toContain('.fixture-tool')
  })

  it('writes a mix-manifest.json that Nova::mix can read', async () => {
    const { read } = await buildFixture('tool')
    const manifest = JSON.parse(read('mix-manifest.json'))
    const md5 = (file: string) => crypto.createHash('md5').update(read(file)).digest('hex').slice(0, 20)

    expect(manifest).toEqual({
      '/js/tool.js': `/js/tool.js?id=${md5('js/tool.js')}`,
      '/css/tool.css': `/css/tool.css?id=${md5('css/tool.css')}`,
    })
  })

  it('keeps manifest entries for other files that still exist and drops stale ones', async () => {
    const dir = copyFixture('tool')
    fs.mkdirSync(path.join(dir, 'dist', 'fonts'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'dist', 'fonts', 'icon.woff2'), 'font')
    fs.writeFileSync(
      path.join(dir, 'dist', 'mix-manifest.json'),
      JSON.stringify({ '/fonts/icon.woff2': '/fonts/icon.woff2?id=abc', '/js/gone.js': '/js/gone.js?id=def' }),
    )

    const { read } = await buildFixture('tool', {}, { root: dir })
    const manifest = JSON.parse(read('mix-manifest.json'))

    expect(manifest['/fonts/icon.woff2']).toBe('/fonts/icon.woff2?id=abc')
    expect(manifest).not.toHaveProperty('/js/gone.js')
  })

  it('skips the manifest when disabled', async () => {
    const { exists } = await buildFixture('tool', { manifest: false })

    expect(exists('mix-manifest.json')).toBe(false)
  })

  it('names the output after the entry, so fields build dist/js/field.js', async () => {
    const { read, exists } = await buildFixture('field')

    expect(exists('js/field.js')).toBe(true)
    expect(exists('css/field.css')).toBe(false)
    expect(Object.keys(JSON.parse(read('mix-manifest.json')))).toEqual(['/js/field.js'])
    expect(Object.keys(runInNova(read('js/field.js')).registered)).toEqual(['index-fixture-field'])
  })

  it('creates an empty stylesheet when one is configured but nothing is emitted', async () => {
    const dir = copyFixture('field')
    fs.mkdirSync(path.join(dir, 'resources', 'css'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'resources', 'css', 'field.css'), '')

    const { read, exists } = await buildFixture('field', {}, { root: dir })

    expect(exists('css/field.css')).toBe(true)
    expect(read('css/field.css')).toBe('')
  })

  it('accepts an explicit entry, stylesheet and file name', async () => {
    const dir = copyFixture('tool')
    fs.renameSync(path.join(dir, 'resources', 'js', 'tool.js'), path.join(dir, 'resources', 'js', 'main.js'))

    const { exists } = await buildFixture(
      'tool',
      { entry: 'resources/js/main.js', css: 'resources/css/tool.css', fileName: 'card' },
      { root: dir },
    )

    expect(exists('js/card.js')).toBe(true)
    expect(exists('css/card.css')).toBe(true)
  })

  it('replaces only process.env.NODE_ENV and never inlines the build environment', async () => {
    process.env.VITE_PLUGIN_NOVA_SECRET = 'do-not-ship-this-value'

    try {
      const { read } = await buildFixture('tool')
      const code = read('js/tool.js')

      expect(code).not.toContain('do-not-ship-this-value')
      expect(code).not.toContain('process.env')
      expect(code).not.toContain('development build')
    } finally {
      delete process.env.VITE_PLUGIN_NOVA_SECRET
    }
  })

  it('leaves development builds unminified with NODE_ENV set to development', async () => {
    const { read } = await buildFixture('tool', {}, { mode: 'development' })
    const code = read('js/tool.js')

    expect(code).toContain('development build')
    expect(code.split('\n').length).toBeGreaterThan(10)
  })

  it('maps extra globals when asked', async () => {
    const dir = copyFixture('tool')
    fs.appendFileSync(path.join(dir, 'resources', 'js', 'tool.js'), "\nimport axios from 'axios'\nwindow.http = axios\n")

    const { read } = await buildFixture('tool', { globals: { axios: 'NovaAxios' } }, { root: dir })

    expect(read('js/tool.js')).toContain('NovaAxios')
  })

  it('warns when the Vue runtime ends up in the bundle', async () => {
    const dir = copyFixture('tool')
    fs.appendFileSync(path.join(dir, 'resources', 'js', 'tool.js'), "\nimport { createApp } from '@vue/runtime-dom'\nwindow.x = createApp\n")
    fs.symlinkSync(path.resolve(import.meta.dirname, '..', 'node_modules'), path.join(dir, 'node_modules'))

    const warnings: string[] = []
    const bundlerOptionsKey = Number.parseInt(viteVersion, 10) >= 8 ? 'rolldownOptions' : 'rollupOptions'

    await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      plugins: [nova()],
      build: { [bundlerOptionsKey]: { onwarn: (warning: { message: string }) => warnings.push(warning.message) } },
    })

    expect(warnings.join('\n')).toContain("Vue's runtime was bundled")
  })

  it('lists CSS that only comes from single-file components in the manifest', async () => {
    const dir = copyFixture('tool')
    fs.rmSync(path.join(dir, 'resources', 'css'), { recursive: true })

    const { read } = await buildFixture('tool', {}, { root: dir })

    expect(read('css/tool.css')).toContain('.fixture-tool')
    expect(Object.keys(JSON.parse(read('mix-manifest.json')))).toEqual(['/js/tool.js', '/css/tool.css'])
  })

  it('lists emitted CSS in the manifest even with css: false', async () => {
    const { read } = await buildFixture('tool', { css: false })

    expect(read('css/tool.css')).not.toContain('.from-stylesheet')
    expect(Object.keys(JSON.parse(read('mix-manifest.json')))).toEqual(['/js/tool.js', '/css/tool.css'])
  })

  it('throws a helpful error when there is no entry', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vite-plugin-nova-empty-'))
    workdirs.push(dir)

    await expect(buildFixture('none', {}, { root: dir })).rejects.toThrow(/No entry found/)
  })
})
