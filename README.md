# vite-plugin-nova

Build Laravel Nova tools, fields, cards and resource tools with Vite instead of Laravel Mix.

Nova still scaffolds components with Laravel Mix 6, which is no longer maintained and pulls in around 700 packages (webpack, webpack-dev-server and friends), along with a steady stream of security advisories. This plugin replaces `nova.mix.js` / `laravel-nova-devtool` with one Vite plugin. The output is a drop-in replacement: same file names, same globals, and a `mix-manifest.json` so `Nova::mix()` keeps working.

```js
// vite.config.mjs
import { defineConfig } from 'vite'
import nova from 'vite-plugin-nova'

export default defineConfig({
  plugins: [nova()],
})
```

```sh
vite build                              # dist/js/tool.js, dist/css/tool.css, dist/mix-manifest.json
vite build --watch --mode development   # unminified rebuild on save
```

Already on Mix? `npx vite-plugin-nova migrate` converts a component for you. See [MIGRATION.md](MIGRATION.md).

## Install

```sh
yarn add -D vite vite-plugin-nova vue
```

Requires Node 20.19+ or 22.12+ and Vite 6, 7 or 8. `vue` is needed for the single-file-component compiler; it isn't bundled.

## What it does

| | |
| --- | --- |
| **Entry** | Finds `resources/js/{tool,field,card,resource-tool,dashboard,filter,asset,theme}.{js,ts}`. |
| **Output** | One self-contained IIFE at `dist/js/<entry>.js`, which is what `Nova::script()` loads. No chunks, no ES module imports. |
| **Styles** | `resources/css/<entry>.css`, SFC `<style>` blocks and CSS imported from JS all end up in `dist/css/<entry>.css`. |
| **Globals** | Nova's runtime packages are read from the page instead of bundled (see below). |
| **Vue** | Registers `@vitejs/plugin-vue` for you, and resolves `.vue` imports without an extension like Mix did. |
| **Env** | Replaces `process.env.NODE_ENV` and nothing else, so the build environment never ends up in your bundle. |
| **Manifest** | Writes a Mix-compatible `dist/mix-manifest.json` with `?id=` content hashes, so `Nova::mix()` registers and cache-busts the assets. |
| **Safety net** | Warns if Vue's runtime gets bundled by mistake (e.g. an import from `vue/dist/*`), which breaks Nova at runtime. |

### Nova globals

These are the same mappings Nova's own `nova.mix.js` uses:

| Import | Global |
| --- | --- |
| `vue` | `Vue` |
| `laravel-nova` | `LaravelNova` |
| `laravel-nova-ui` | `LaravelNovaUi` |
| `laravel-nova-util` | `LaravelNovaUtil` |

## Options

```js
nova({
  entry: 'resources/js/main.js',   // default: auto-detected, see above
  css: 'resources/css/app.css',    // default: resources/css/<fileName>.css if it exists; false to skip
  fileName: 'tool',                // default: the entry's base name
  outDir: 'dist',
  manifest: true,                  // write dist/mix-manifest.json
  globals: { axios: 'NovaAxios' }, // extra import → window global mappings
  vue: { script: { propsDestructure: true } }, // @vitejs/plugin-vue options, or false to register it yourself
})
```

TypeScript entries work out of the box. Anything else goes in the normal Vite config: `resolve.alias`, `build.sourcemap`, extra plugins.

## Service provider

Nothing changes. Both styles Nova generates keep working:

```php
Nova::script('my-tool', __DIR__.'/../dist/js/tool.js');
Nova::style('my-tool', __DIR__.'/../dist/css/tool.css');

// or
Nova::mix('my-tool', __DIR__.'/../dist/mix-manifest.json');
```

## Why not the configs floating around?

Most Vite-for-Nova snippets share three problems this plugin avoids:

- `define: { 'process.env': process.env }` writes every environment variable present at build time, secrets included, into the shipped JavaScript.
- `external: ['Nova', 'LaravelNova']` doesn't match the `laravel-nova` import specifier, so the package isn't actually externalised.
- UMD output, where Nova expects a plain script.

## Compatibility

Tested with Nova 5.11 and Vite 6.4, 7.3 and 8.4. Nova 4 exposes the same globals and should work, but hasn't been tested.

## Development

```sh
yarn install
yarn test        # builds fixtures with the real Vite and runs the output against stubbed Nova globals
yarn typecheck
yarn build
```

## Licence

MIT. Not affiliated with Laravel.
