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
  'ts',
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

const BUILD_CONFIG_FILES = ['postcss.config.js', 'postcss.config.cjs', 'postcss.config.mjs', 'tailwind.config.js', 'tailwind.config.cjs', 'tailwind.config.mjs']

const DEFAULT_ENTRY = /^resources\/js\/(tool|field|card|resource-tool|dashboard|filter|asset|theme)\.(js|ts|mjs|mts)$/

export function migrate(directory: string, options: MigrateOptions = {}): MigrateResult {
  const { dryRun = false, pluginVersion = ownVersionRange(), viteVersion = '^8.0.0', vueVersion = '^3.5.0' } = options
  const root = path.resolve(directory)
  const packagePath = path.join(root, 'package.json')

  if (!fs.existsSync(packagePath)) {
    throw new Error(`No package.json in ${root}`)
  }

  const mixFile = ['webpack.mix.js', 'webpack.mix.cjs'].map((file) => path.join(root, file)).find((file) => fs.existsSync(file))
  const mixSource = mixFile ? fs.readFileSync(mixFile, 'utf8') : ''
  const changes: string[] = []
  const warnings: string[] = []

  const entry = firstMatch(mixSource, /\.(?:js|vue)\(\s*['"]([^'"]+)['"]/)
  const css = firstMatch(mixSource, /\.(?:css|postCss|sass)\(\s*['"]([^'"]+)['"]/)

  for (const call of UNSUPPORTED_MIX_CALLS) {
    if (new RegExp(`\\.${call}\\(`).test(mixSource)) {
      warnings.push(`webpack.mix.js calls mix.${call}(), which has no automatic equivalent. Port it to vite.config.mjs by hand.`)
    }
  }

  if (/\.sass\(/.test(mixSource)) {
    warnings.push('webpack.mix.js compiles Sass: add sass (or sass-embedded) to devDependencies so Vite can too.')
  }

  const config = viteConfig({ entry, css })
  changes.push('write vite.config.mjs')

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

  const removed = MIX_FILES.filter((file) => fs.existsSync(path.join(root, file)))
  changes.push(...removed.map((file) => `delete ${file}`))

  for (const [file, source] of sources) {
    if (/\brequire\(\s*['"]/.test(source)) {
      warnings.push(`${path.relative(root, file)} uses require(). Vite only bundles ES imports: switch it to import.`)
    }
  }

  if (!dryRun) {
    fs.writeFileSync(path.join(root, 'vite.config.mjs'), config)
    fs.writeFileSync(packagePath, JSON.stringify(pkg, null, indent) + '\n')

    for (const file of removed) {
      fs.rmSync(path.join(root, file), { force: true })
    }
  }

  return { changes, warnings, config }
}

function viteConfig({ entry, css }: { entry: string | null; css: string | null }): string {
  const pluginOptions: string[] = []

  if (entry && !DEFAULT_ENTRY.test(entry)) {
    pluginOptions.push(`entry: '${entry}'`)
  }

  if (css && entry) {
    const base = path.basename(entry, path.extname(entry))

    if (!new RegExp(`^resources/css/${base}\\.(css|scss|sass|pcss|postcss)$`).test(css)) {
      pluginOptions.push(`css: '${css}'`)
    }
  }

  const args = pluginOptions.length > 0 ? `{ ${pluginOptions.join(', ')} }` : ''

  return `import { defineConfig } from 'vite'
import nova from 'vite-plugin-nova'

export default defineConfig({
  plugins: [nova(${args})],
})
`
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
      const plugins = file.includes('postcss')
        ? [...source.matchAll(/['"]((?:@[\w.-]+\/)?[\w.-]+)['"]\s*:/g)].map((match) => match[1])
        : []

      return [...required, ...plugins]
    })

  return [...new Set(names.map(packageName).filter((name): name is string => name !== null))]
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

function firstMatch(source: string, pattern: RegExp): string | null {
  return source.match(pattern)?.[1] ?? null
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
