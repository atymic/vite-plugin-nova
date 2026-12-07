import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vuePlugin, { type Options as VueOptions } from '@vitejs/plugin-vue'
import { NOVA_GLOBALS } from './globals.ts'
import { normalizePath, version as viteVersion, type Plugin, type PluginOption, type UserConfig } from 'vite'

export interface NovaOptions {
  /**
   * Entry script, relative to the project root. Defaults to the first of
   * resources/js/{tool,field,card,resource-tool,dashboard,filter,asset,theme}.{js,ts,mjs,mts}.
   */
  entry?: string

  /**
   * Stylesheet bundled into dist/css/<fileName>.css. Defaults to
   * resources/css/<fileName>.{css,scss,sass,pcss,postcss} when present. Pass false to skip.
   */
  css?: string | false

  /** Output base name. Defaults to the entry's base name, so tool.js builds dist/js/tool.js. */
  fileName?: string

  /** Output directory, relative to the project root. Defaults to "dist". */
  outDir?: string

  /** Write a Laravel Mix compatible dist/mix-manifest.json for Nova::mix(). Defaults to true. */
  manifest?: boolean

  /** Name of the IIFE's global, used only if the entry has exports. Defaults to Nova + the directory name. */
  name?: string

  /** Extra or overriding import → window global mappings, merged over NOVA_GLOBALS. */
  globals?: Record<string, string>

  /** Options for @vitejs/plugin-vue, or false if you register the Vue plugin yourself. */
  vue?: VueOptions | false
}

export { NOVA_GLOBALS }

const ENTRY_NAMES = ['tool', 'field', 'card', 'resource-tool', 'dashboard', 'filter', 'asset', 'theme']
const SCRIPT_EXTENSIONS = ['.js', '.ts', '.mjs', '.mts']
const STYLE_EXTENSIONS = ['.css', '.scss', '.sass', '.pcss', '.postcss']
const BUNDLED_VUE_RUNTIME = /[\\/]node_modules[\\/](@vue[\\/](runtime-core|runtime-dom|reactivity)|vue)[\\/]/

export default function nova(options: NovaOptions = {}): PluginOption[] {
  const plugins: PluginOption[] = []

  if (options.vue !== false) {
    plugins.push(vuePlugin(options.vue ?? {}))
  }

  plugins.push(novaComponent(options))

  return plugins
}

function novaComponent(options: NovaOptions): Plugin {
  const globals: Record<string, string> = { ...NOVA_GLOBALS, ...options.globals }
  let root = ''
  let entryId = ''
  let style: string | null = null
  let baseName = ''
  let outDir = ''

  return {
    name: 'vite-plugin-nova',

    config(userConfig, env): UserConfig {
      root = path.resolve(userConfig.root ?? process.cwd())
      const isDevelopment = env.mode === 'development'
      const entry = resolveEntry(root, options.entry)

      entryId = normalizePath(fs.realpathSync(entry))
      baseName = options.fileName ?? path.basename(entry, path.extname(entry))
      style = resolveStyle(root, options.css, baseName)
      outDir = path.resolve(root, options.outDir ?? 'dist')

      const bundlerOptions = {
        external: (id: string) => Object.hasOwn(globals, id),
        output: {
          globals,
          assetFileNames: (asset: { name?: string; names?: string[] }) => {
            const name = asset.names?.[0] ?? asset.name ?? ''

            return name.endsWith('.css') ? `css/${baseName}.css` : 'assets/[name]-[hash][extname]'
          },
        },
      }

      return {
        publicDir: false,
        define: {
          'process.env.NODE_ENV': JSON.stringify(isDevelopment ? 'development' : 'production'),
        },
        resolve: {
          extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json', '.vue'],
        },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          cssCodeSplit: false,
          minify: !isDevelopment,
          lib: {
            entry,
            name: options.name ?? globalName(root),
            formats: ['iife'],
            fileName: () => `js/${baseName}.js`,
            cssFileName: `css/${baseName}`,
          },
          [bundlerOptionsKey()]: bundlerOptions,
        },
      }
    },

    transform(code, id) {
      if (!style || normalizePath(cleanId(id)) !== entryId) {
        return null
      }

      return { code: `import ${JSON.stringify(style)};\n${code}`, map: null }
    },

    generateBundle(_, bundle) {
      const bundledVue = Object.values(bundle)
        .flatMap((output) => (output.type === 'chunk' ? Object.keys(output.modules) : []))
        .filter((id) => BUNDLED_VUE_RUNTIME.test(id))

      if (bundledVue.length > 0) {
        this.warn(
          `Vue's runtime was bundled into the component (${path.relative(root, bundledVue[0])}). ` +
            "Nova provides Vue as a global: import from 'vue', never from 'vue/dist/*' or '@vue/runtime-*'.",
        )
      }
    },

    writeBundle(_, bundle) {
      const emitted = Object.keys(bundle)
      const assets = [`js/${baseName}.js`, `css/${baseName}.css`].filter((file) => emitted.includes(file))

      if (style && !assets.includes(`css/${baseName}.css`)) {
        const cssFile = path.join(outDir, 'css', `${baseName}.css`)

        fs.mkdirSync(path.dirname(cssFile), { recursive: true })
        fs.writeFileSync(cssFile, '')
        assets.push(`css/${baseName}.css`)
      }

      if (options.manifest !== false) {
        writeMixManifest(outDir, assets)
      }
    },
  }
}

function resolveEntry(root: string, entry: string | undefined): string {
  if (entry) {
    const file = path.resolve(root, entry)

    if (!fs.existsSync(file)) {
      throw new Error(`[vite-plugin-nova] Entry "${entry}" does not exist.`)
    }

    return file
  }

  for (const name of ENTRY_NAMES) {
    for (const extension of SCRIPT_EXTENSIONS) {
      const file = path.join(root, 'resources', 'js', `${name}${extension}`)

      if (fs.existsSync(file)) {
        return file
      }
    }
  }

  throw new Error(
    `[vite-plugin-nova] No entry found. Expected resources/js/{${ENTRY_NAMES.join(',')}}.js, or pass { entry }.`,
  )
}

function resolveStyle(root: string, css: string | false | undefined, baseName: string): string | null {
  if (css === false) {
    return null
  }

  if (typeof css === 'string') {
    const file = path.resolve(root, css)

    if (!fs.existsSync(file)) {
      throw new Error(`[vite-plugin-nova] Stylesheet "${css}" does not exist.`)
    }

    return file
  }

  for (const extension of STYLE_EXTENSIONS) {
    const file = path.join(root, 'resources', 'css', `${baseName}${extension}`)

    if (fs.existsSync(file)) {
      return file
    }
  }

  return null
}

function writeMixManifest(outDir: string, assets: string[]): void {
  const manifestPath = path.join(outDir, 'mix-manifest.json')
  const previous: Record<string, string> = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : {}
  const manifest: Record<string, string> = {}

  for (const asset of assets) {
    const hash = crypto.createHash('md5').update(fs.readFileSync(path.join(outDir, asset))).digest('hex')
    manifest[`/${asset}`] = `/${asset}?id=${hash.slice(0, 20)}`
  }

  for (const [key, value] of Object.entries(previous)) {
    if (!(key in manifest) && fs.existsSync(path.join(outDir, key))) {
      manifest[key] = value
    }
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 4) + '\n')
}

function bundlerOptionsKey(): 'rolldownOptions' | 'rollupOptions' {
  return Number.parseInt(viteVersion, 10) >= 8 ? 'rolldownOptions' : 'rollupOptions'
}

function globalName(root: string): string {
  const words = path.basename(root).split(/[^a-zA-Z0-9]+/).filter(Boolean)

  return 'Nova' + words.map((word) => word[0].toUpperCase() + word.slice(1)).join('')
}

function cleanId(id: string): string {
  return id.split('?')[0]
}
