import { builtinModules } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { NOVA_GLOBALS } from './globals.ts'

export interface MigrateOptions {
  /** Report what would change without writing anything. */
  dryRun?: boolean
  /** Version range written for vite-plugin-nova. Defaults to this package's version. */
  pluginVersion?: string
  /** Version range written for vite. */
  viteVersion?: string
  /** Version range written for vue, when the component doesn't already depend on it. */
  vueVersion?: string
  /** Overwrite an existing vite.config.*. */
  force?: boolean
}

export interface MigrateResult {
  changes: string[]
  warnings: string[]
  config: string
}

interface PackageJson {
  type?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  resolutions?: Record<string, string>
  [key: string]: unknown
}

type DependencyField = 'dependencies' | 'devDependencies'

const DEPENDENCY_FIELDS: DependencyField[] = ['dependencies', 'devDependencies']

const MIX_FILES = ['webpack.mix.js', 'webpack.mix.cjs', 'nova.mix.js', 'nova.mix']

const MIX_PACKAGES = [
  'laravel-mix',
  'laravel-nova-devtool',
  'laravel-mix-tailwind',
  'vue-loader',
  'vue-style-loader',
  'vue-template-compiler',
  '@vue/compiler-sfc',
  'webpack',
  'webpack-cli',
  'css-loader',
  'postcss-loader',
  'sass-loader',
  'resolve-url-loader',
  'ts-loader',
  'babel-loader',
]

const POLYFILL_PACKAGES = ['buffer', 'process']

const MIX_RESOLUTIONS = ['node-libs-browser', 'webpack']

const SCRIPTS: Record<string, string> = {
  dev: 'vite build --mode development',
  development: 'vite build --mode development',
  watch: 'vite build --watch --mode development',
  prod: 'vite build',
  production: 'vite build',
  build: 'vite build',
}

const OBSOLETE_SCRIPTS = ['hot', 'watch-poll']

const UNSUPPORTED_MIX_CALLS = [
  'copy',
  'copyDirectory',
  'less',
  'stylus',
  'react',
  'extract',
  'alias',
  'webpackConfig',
  'override',
  'babelConfig',
  'sourceMaps',
  'browserSync',
  'options',
]

const VITE_CONFIG_FILES = ['vite.config.js', 'vite.config.mjs', 'vite.config.cjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.cts']

const ENTRY_METHODS = ['js', 'ts']

const STYLE_METHODS = ['css', 'postCss', 'sass']

const BUILD_CONFIG_FILES = ['postcss.config.js', 'postcss.config.cjs', 'postcss.config.mjs', 'tailwind.config.js', 'tailwind.config.cjs', 'tailwind.config.mjs']

const DEFAULT_ENTRY = /^resources\/js\/(tool|field|card|resource-tool|dashboard|filter|asset|theme)\.(js|ts|mjs|mts)$/

interface MixCall {
  method: string
  args: string[]
}

interface PluginConfig {
  entry: string | null
  css: string | null
  fileName: string | null
  outDir: string | null
}

export function migrate(directory: string, options: MigrateOptions = {}): MigrateResult {
  const { dryRun = false, force = false, pluginVersion = ownVersionRange(), viteVersion = '^8.0.0', vueVersion = '^3.5.0' } = options
  const root = path.resolve(directory)
  const packagePath = path.join(root, 'package.json')

  if (!fs.existsSync(packagePath)) {
    throw new Error(`No package.json in ${root}`)
  }

  const mixFile = ['webpack.mix.js', 'webpack.mix.cjs'].map((file) => path.join(root, file)).find((file) => fs.existsSync(file))
  const mixSource = mixFile ? fs.readFileSync(mixFile, 'utf8') : ''
  const changes: string[] = []
  const warnings: string[] = []

  const manual: string[] = []
  const calls = mixCalls(mixSource)
  const plugin = pluginConfig(calls, manual)

  for (const call of UNSUPPORTED_MIX_CALLS) {
    if (calls.some(({ method }) => method === call)) {
      manual.push(`webpack.mix.js calls mix.${call}(), which has no automatic equivalent. Port it to vite.config.mjs by hand.`)
    }
  }

  if (calls.some(({ method }) => method === 'sass')) {
    warnings.push('webpack.mix.js compiles Sass: add sass (or sass-embedded) to devDependencies so Vite can too.')
  }

  const config = viteConfig(plugin)
  const existingConfig = VITE_CONFIG_FILES.find((file) => fs.existsSync(path.join(root, file)))
  const writeConfig = !existingConfig || force

  if (writeConfig) {
    changes.push(existingConfig ? `overwrite ${existingConfig} with vite.config.mjs` : 'write vite.config.mjs')
  } else {
    warnings.push(`${existingConfig} already exists, so it was left alone. Pass --force to replace it.`)
  }

  const pkg: PackageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
  const indent = detectIndent(fs.readFileSync(packagePath, 'utf8'))

  for (const field of DEPENDENCY_FIELDS) {
    for (const name of MIX_PACKAGES) {
      if (pkg[field]?.[name]) {
        delete pkg[field][name]
        changes.push(`remove ${name} from ${field}`)
      }
    }
  }

  for (const name of MIX_RESOLUTIONS) {
    if (pkg.resolutions?.[name]) {
      delete pkg.resolutions[name]
      changes.push(`remove resolutions.${name}`)
    }
  }

  if (pkg.resolutions && Object.keys(pkg.resolutions).length === 0) {
    delete pkg.resolutions
  }

  const sources = findFiles(path.join(root, 'resources'), /\.(js|ts|vue)$/).map((file): [string, string] => [file, fs.readFileSync(file, 'utf8')])

  for (const name of POLYFILL_PACKAGES) {
    const imported = sources.some(([, source]) => new RegExp(`(from|import|require\\()\\s*['"]${name}['"/]`).test(source))

    for (const field of DEPENDENCY_FIELDS) {
      if (pkg[field]?.[name] && !imported) {
        delete pkg[field][name]
        changes.push(`remove ${name} from ${field} (webpack 5 polyfill, not imported)`)
      }
    }
  }

  pkg.devDependencies ??= {}

  const additions: Record<string, string> = { vite: viteVersion, 'vite-plugin-nova': pluginVersion, vue: vueVersion }

  for (const [name, version] of Object.entries(additions)) {
    if (!pkg.dependencies?.[name] && !pkg.devDependencies[name]) {
      pkg.devDependencies[name] = version
      changes.push(`add ${name}@${version} to devDependencies`)
    }
  }

  pkg.scripts ??= {}

  for (const name of OBSOLETE_SCRIPTS) {
    if (pkg.scripts[name]) {
      delete pkg.scripts[name]
      changes.push(`remove script "${name}"`)
    }
  }

  for (const [name, command] of Object.entries(SCRIPTS)) {
    if (pkg.scripts[name] && pkg.scripts[name] !== command) {
      pkg.scripts[name] = command
      changes.push(`script "${name}" → ${command}`)
    }
  }

  for (const name of ['dev', 'watch', 'build']) {
    if (!pkg.scripts[name]) {
      pkg.scripts[name] = SCRIPTS[name]
      changes.push(`add script "${name}"`)
    }
  }

  if (pkg.devDependencies['cross-env'] && !Object.values(pkg.scripts).some((script) => script.includes('cross-env'))) {
    delete pkg.devDependencies['cross-env']
    changes.push('remove cross-env from devDependencies (no script uses it)')
  }

  if (pkg.type === 'module') {
    for (const file of ['postcss.config.js', 'tailwind.config.js']) {
      if (fs.existsSync(path.join(root, file)) && /module\.exports|require\(/.test(fs.readFileSync(path.join(root, file), 'utf8'))) {
        warnings.push(`${file} is CommonJS but package.json has "type": "module". Rename it to .cjs.`)
      }
    }
  }

  const declared = (name: string) => Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name])

  for (const name of buildConfigPackages(root)) {
    if (declared(name)) {
      continue
    }

    const version = installedVersion(root, name)

    if (version) {
      pkg.devDependencies![name] = `^${version}`
      changes.push(`add ${name}@^${version} to devDependencies (used by your PostCSS/Tailwind config)`)
    } else {
      warnings.push(`Your PostCSS/Tailwind config uses ${name}, which isn't in package.json (laravel-mix or laravel-nova-devtool provided it). Add it to devDependencies.`)
    }
  }

  pkg.devDependencies = sortKeys(pkg.devDependencies!)

  const undeclared = new Set(
    sources
      .flatMap(([, source]) => importedPackages(source))
      .filter((name) => !declared(name) && !Object.hasOwn(NOVA_GLOBALS, name)),
  )

  for (const name of undeclared) {
    warnings.push(`resources/ imports ${name}, which isn't in package.json. It only resolves through a parent node_modules: add it to dependencies.`)
  }

  for (const [file, source] of sources) {
    const relative = path.relative(root, file)

    if (/\brequire\(\s*['"]/.test(source)) {
      warnings.push(`${relative} uses require(). Vite only bundles ES imports: switch it to import.`)
    }

    const envVariables = [...new Set([...source.matchAll(/\bprocess\.env\.([A-Za-z_]\w*)/g)].map((match) => match[1]))].filter((name) => name !== 'NODE_ENV')

    if (envVariables.length > 0) {
      warnings.push(
        `${relative} reads ${envVariables.map((name) => `process.env.${name}`).join(', ')}. Mix inlined these at build time; Vite only replaces process.env.NODE_ENV. Add a define entry to vite.config.mjs or the build will throw "process is not defined" in the browser.`,
      )
    }
  }

  for (const [name, script] of Object.entries(pkg.scripts)) {
    if (/(^|[\s;&|(])mix(\s|$)/.test(script)) {
      warnings.push(`Script "${name}" still runs mix ("${script}"), which is no longer installed. Rewrite or remove it.`)
    }
  }

  warnings.push(...manual)

  const mixFiles = MIX_FILES.filter((file) => fs.existsSync(path.join(root, file)))
  const keptMixFile = manual.length > 0 && mixFile ? path.basename(mixFile) : null

  for (const file of mixFiles) {
    changes.push(file === keptMixFile ? `rename ${file} to ${file}.bak (it has config to port by hand)` : `delete ${file}`)
  }

  if (!dryRun) {
    if (writeConfig) {
      if (existingConfig && existingConfig !== 'vite.config.mjs') {
        fs.rmSync(path.join(root, existingConfig))
      }

      fs.writeFileSync(path.join(root, 'vite.config.mjs'), config)
    }

    fs.writeFileSync(packagePath, JSON.stringify(pkg, null, indent) + '\n')

    for (const file of mixFiles) {
      if (file === keptMixFile) {
        fs.renameSync(path.join(root, file), path.join(root, `${file}.bak`))
      } else {
        fs.rmSync(path.join(root, file), { force: true })
      }
    }
  }

  return { changes, warnings, config }
}

function pluginConfig(calls: MixCall[], manual: string[]): PluginConfig {
  const entries = calls.filter(({ method }) => ENTRY_METHODS.includes(method))
  const styles = calls.filter(({ method }) => STYLE_METHODS.includes(method))
  const publicPath = stringValue(calls.findLast(({ method }) => method === 'setPublicPath')?.args[0])
  const plugin: PluginConfig = { entry: null, css: null, fileName: null, outDir: null }

  if (publicPath && trimSlashes(publicPath) !== 'dist') {
    plugin.outDir = trimSlashes(publicPath)
  }

  if (entries.length > 1) {
    manual.push(
      `webpack.mix.js builds ${entries.length} scripts (${entries.map(({ args }) => stringValue(args[0])).join(', ')}). vite-plugin-nova builds one per config, so only the first was migrated.`,
    )
  }

  const entry = stringValue(entries[0]?.args[0])

  if (!entry) {
    return plugin
  }

  const entryBase = path.basename(entry, path.extname(entry))
  const output = outputPath(stringValue(entries[0].args[1]) ?? 'js', entryBase, '.js')

  plugin.entry = DEFAULT_ENTRY.test(entry) ? null : entry
  plugin.fileName = output.name === entryBase ? null : output.name

  if (output.dir !== 'js') {
    manual.push(`webpack.mix.js writes the script to ${output.dir}/${output.name}.js. vite-plugin-nova always writes js/${output.name}.js: update the path in your service provider.`)
  }

  const style = styles[0]

  if (style) {
    const css = stringValue(style.args[0])
    const styleOutput = outputPath(stringValue(style.args[1]) ?? 'css', css ? path.basename(css, path.extname(css)) : output.name, '.css')

    if (css && !new RegExp(`^resources/css/${output.name}\\.(css|scss|sass|pcss|postcss)$`).test(css)) {
      plugin.css = css
    }

    if (style.args.length > 2) {
      manual.push(`mix.${style.method}() passes PostCSS plugins inline. Move them into postcss.config.js, or the stylesheet builds without them.`)
    }

    if (styleOutput.dir !== 'css' || styleOutput.name !== output.name) {
      manual.push(`webpack.mix.js writes the stylesheet to ${styleOutput.dir}/${styleOutput.name}.css. vite-plugin-nova writes css/${output.name}.css: update the path in your service provider.`)
    }

    if (styles.length > 1) {
      manual.push(`webpack.mix.js builds ${styles.length} stylesheets. Import the extra ones from your entry script so they're bundled into css/${output.name}.css.`)
    }
  }

  return plugin
}

function outputPath(output: string, fallbackName: string, extension: string): { dir: string; name: string } {
  const value = trimSlashes(output)

  if (value.endsWith(extension)) {
    return { dir: trimSlashes(path.posix.dirname(value)).replace(/^\.$/, ''), name: path.posix.basename(value, extension) }
  }

  return { dir: value, name: fallbackName }
}

function viteConfig(plugin: PluginConfig): string {
  const pluginOptions = Object.entries(plugin)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => `${key}: '${value}'`)

  const args = pluginOptions.length > 0 ? `{ ${pluginOptions.join(', ')} }` : ''

  return `import { defineConfig } from 'vite'
import nova from 'vite-plugin-nova'

export default defineConfig({
  plugins: [nova(${args})],
})
`
}

function mixCalls(source: string): MixCall[] {
  const calls: MixCall[] = []

  for (const match of source.matchAll(/\.([A-Za-z]+)\(/g)) {
    const body = balanced(source, match.index + match[0].length - 1)

    if (body !== null) {
      calls.push({ method: match[1], args: splitTopLevel(body) })
    }
  }

  return calls
}

function balanced(source: string, open: number): string | null {
  const closers: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const stack: string[] = []

  for (let index = open; index < source.length; index++) {
    const char = source[index]

    if (char === "'" || char === '"' || char === '`') {
      index = skipString(source, index)
    } else if (closers[char]) {
      stack.push(closers[char])
    } else if (char === stack.at(-1)) {
      stack.pop()

      if (stack.length === 0) {
        return source.slice(open + 1, index)
      }
    }
  }

  return null
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0

  for (let index = 0; index < body.length; index++) {
    const char = body[index]

    if (char === "'" || char === '"' || char === '`') {
      index = skipString(body, index)
    } else if ('([{'.includes(char)) {
      depth++
    } else if (')]}'.includes(char)) {
      depth--
    } else if (char === ',' && depth === 0) {
      parts.push(body.slice(start, index))
      start = index + 1
    }
  }

  parts.push(body.slice(start))

  return parts.map((part) => part.trim()).filter(Boolean)
}

function skipString(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === '\\') {
      index++
    } else if (source[index] === source[start]) {
      return index
    }
  }

  return source.length
}

function stringValue(argument: string | undefined): string | null {
  return argument?.match(/^(['"`])(.*)\1$/s)?.[2] ?? null
}

function trimSlashes(value: string): string {
  return value.replace(/^\.?\/+|\/+$/g, '')
}

function ownVersionRange(): string {
  const pkg: { version: string } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  return `^${pkg.version}`
}

function buildConfigPackages(root: string): string[] {
  const names = BUILD_CONFIG_FILES.map((file) => path.join(root, file))
    .filter((file) => fs.existsSync(file))
    .flatMap((file) => {
      const source = fs.readFileSync(file, 'utf8')
      const required = [...source.matchAll(/(?:require\(|from\s+|import\s+)\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
      const plugins = file.includes('postcss') ? postcssObjectPlugins(source) : []

      return [...required, ...plugins]
    })

  return [...new Set(names.map(packageName).filter((name): name is string => name !== null))]
}

function postcssObjectPlugins(source: string): string[] {
  const match = /\bplugins\s*:\s*\{/.exec(source)
  let body = match ? balanced(source, match.index + match[0].length - 1) : null

  if (body === null) {
    return []
  }

  for (let previous = ''; previous !== body; ) {
    previous = body
    body = body.replace(/\{[^{}]*\}|\[[^[\]]*\]|\([^()]*\)/g, '0')
  }

  return [...body.matchAll(/(?:^|,)\s*(['"]?)((?:@[\w.-]+\/)?[\w.-]+)\1\s*:/g)].map((entry) => entry[2])
}

function importedPackages(source: string): string[] {
  const specifiers = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((match) => match[1])

  return specifiers.map(packageName).filter((name): name is string => name !== null)
}

function packageName(specifier: string): string | null {
  if (/^[./]/.test(specifier) || specifier.startsWith('@/') || specifier.startsWith('~') || specifier.includes(':')) {
    return null
  }

  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]

  return builtinModules.includes(name) ? null : name
}

function installedVersion(root: string, name: string): string | null {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json')

    if (fs.existsSync(manifest)) {
      return (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string }).version
    }

    if (path.dirname(dir) === dir) {
      return null
    }
  }
}

function detectIndent(source: string): string {
  return source.match(/\n([ \t]+)"/)?.[1] ?? '  '
}

function sortKeys(object: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)))
}

function findFiles(dir: string, pattern: RegExp): string[] {
  if (!fs.existsSync(dir)) {
    return []
  }

  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)

    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : findFiles(file, pattern)
    }

    return pattern.test(entry.name) ? [file] : []
  })
}
