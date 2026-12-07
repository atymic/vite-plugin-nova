# Migrating a Nova component from Laravel Mix to Vite

This takes a component built with `webpack.mix.js` (and `nova.mix.js` or `laravel-nova-devtool`) to `vite-plugin-nova`. Budget about ten minutes per component, most of it checking the result in Nova.

## 1. Run the migration

From the directory that holds your components:

```sh
npx vite-plugin-nova migrate nova-components/*/
# or one at a time, previewing first
npx vite-plugin-nova migrate nova-components/MyTool --dry-run
```

Run it **before** deleting `node_modules`. It looks up the versions of packages that Mix used to provide for you, so it can pin them.

For each component it:

- writes `vite.config.mjs`, carrying over a non-standard entry, stylesheet, output file name or `setPublicPath` (an existing `vite.config.*` is left alone unless you pass `--force`)
- removes `laravel-mix`, `laravel-nova-devtool`, `vue-loader`, `@vue/compiler-sfc`, webpack loaders, and the `buffer`/`process` polyfills if nothing imports them
- removes the `node-libs-browser` and `webpack` resolutions
- adds `vite`, `vite-plugin-nova` and `vue`
- adds anything your `postcss.config.js` / `tailwind.config.js` requires that was only installed because Mix or nova-devtool depended on it (typically `postcss-import` and `tailwindcss`)
- points `dev`, `development`, `watch`, `prod`, `production` and `build` at `vite build`, and drops `hot` and `watch-poll`
- deletes `webpack.mix.js` and `nova.mix.js`. If anything in `webpack.mix.js` needs porting by hand, it's renamed to `webpack.mix.js.bak` instead, so you can still read it.

It prints every change, and a `!` line for anything that needs you.

## 2. Fix the warnings

| Warning | What to do |
| --- | --- |
| `imports X, which isn't in package.json` | Add it to `dependencies`. It was resolving from a parent `node_modules` (often the host app's), which works by accident and breaks in CI or after a clean install. |
| `Your PostCSS/Tailwind config uses X` | Add it to `devDependencies`. The migration couldn't find an installed copy to pin. |
| `uses require()` | Switch to `import`. Vite only bundles ES modules. |
| `reads process.env.X` | Mix inlined it at build time. Add `define: { 'process.env.X': JSON.stringify(value) }` to `vite.config.mjs` (or move to `import.meta.env.VITE_X`), or it throws in the browser. |
| `Script "x" still runs mix` | Rewrite it with `vite build`, or delete it. |
| `builds N scripts` / `builds N stylesheets` | One config builds one entry. Import extra stylesheets from the entry script; give extra scripts their own component or a second Vite config. |
| `writes the script to …` / `writes the stylesheet to …` | Mix wrote outside `js/` and `css/`. Point the service provider at the new path. |
| `passes PostCSS plugins inline` | Move them into `postcss.config.js`. |
| `vite.config.* already exists` | Nothing to do if you've migrated before. Pass `--force` to regenerate it. |
| `compiles Sass` | `yarn add -D sass`. |
| `mix.copy()` | Use [`vite-plugin-static-copy`](https://github.com/sapphi-red/vite-plugin-static-copy), or move the files to where your provider expects them. |
| `mix.alias()` / `mix.webpackConfig()` | Port to `resolve.alias` / the matching Vite option in `vite.config.mjs`. |
| `mix.sourceMaps()` | `build: { sourcemap: true }`. |
| `is CommonJS but package.json has "type": "module"` | Rename the config to `.cjs`. |

## 3. Install and build

```sh
cd nova-components/MyTool
yarn install      # prunes webpack and its ~550 dependencies from the lockfile
yarn build
```

Commit `dist/` as before.

## 4. Check it in Nova

Load the page that uses the component, with the browser console open:

- [ ] It renders, and the console shows no errors.
- [ ] Styles look right. CSS imported from JavaScript (`import 'v-calendar/style.css'`) used to be injected at runtime by the JS bundle. It now lands in `dist/css/<name>.css`, so the provider must register the stylesheet. `Nova::mix()` does this automatically. With `Nova::script()`, check there's a matching `Nova::style()`.
- [ ] Anything that talks to Nova (`Nova.request()`, `Nova.$emit`, mixins from `laravel-nova`) still works.

## What changes, and what doesn't

**Unchanged:** file names under `dist/`, the service provider, how the component registers (`Nova.booting(...)`), imports from `vue`, `laravel-nova`, `laravel-nova-ui` and `laravel-nova-util`, Tailwind and PostCSS configs, `.vue` imports without an extension, and TypeScript entries.

**Changed:**

- **No hot reload.** `mix watch --hot` is gone; use `yarn watch` (`vite build --watch --mode development`) and refresh. Nova pages can't hot-swap a component cleanly anyway.
- **`process.env`.** Only `process.env.NODE_ENV` is replaced. Anything else under `process.env` now stays as written and throws in the browser. Inline what you need with `define` in `vite.config.mjs`, and never define the whole `process.env`.
- **Node polyfills.** Webpack 4 shimmed Node built-ins (`Buffer`, `process`, `path`) into browser bundles. Vite doesn't. Import a browser package explicitly if you relied on one.
- **`laravel-nova` comes from the page.** Some older `nova.mix.js` copies aliased it to `vendor/laravel/nova/resources/js/mixins/packages.js`. It now reads `window.LaravelNova`, which Nova sets from that same file. You no longer need `vendor/` or `nova:install` to build.
- **Smaller output.** JavaScript typically shrinks 5–40%, and the lockfile loses 500–600 packages.

## Migrating by hand

`package.json`:

```json
{
  "private": true,
  "scripts": {
    "dev": "vite build --mode development",
    "watch": "vite build --watch --mode development",
    "build": "vite build"
  },
  "devDependencies": {
    "vite": "^8.0.0",
    "vite-plugin-nova": "^0.1.0",
    "vue": "^3.5.0"
  }
}
```

`vite.config.mjs`:

```js
import { defineConfig } from 'vite'
import nova from 'vite-plugin-nova'

export default defineConfig({
  plugins: [nova()],
})
```

Then delete `webpack.mix.js` and `nova.mix.js`, and remove `laravel-mix`, `laravel-nova-devtool` and the webpack loaders.

Use `vite.config.mjs` rather than adding `"type": "module"` to `package.json`. That way an existing CommonJS `postcss.config.js` and `tailwind.config.js` keep working untouched.

## Troubleshooting

**`Cannot find module 'postcss-import'` (or `tailwindcss`)**: Mix or nova-devtool installed it for you. Add it to `devDependencies`.

**`failed to resolve import "X"`**: the package isn't installed in the component. Add it to `dependencies`.

**Warning: `Vue's runtime was bundled`**: something imports Vue other than as `vue` (`vue/dist/vue.esm-bundler.js`, `@vue/runtime-dom`). Two copies of Vue break reactivity and component registration in Nova. Import from `vue`.

**The component doesn't appear and the console is clean**: check the provider loads the file the build wrote. A `field.js` entry builds `dist/js/field.js`, not `tool.js`. Pass `fileName` if you need a different name.

**`Failed to load PostCSS config ... module is not defined`**: your package is `"type": "module"` and the config is CommonJS. Rename it to `postcss.config.cjs`.
