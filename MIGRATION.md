# Migrating a Nova component from Laravel Mix to Vite

This guide moves a Nova tool, field, card or resource tool from Laravel Mix (`webpack.mix.js`, plus `nova.mix.js` or `laravel-nova-devtool`) to Vite with `vite-plugin-nova`.

There are four steps: run the migration command, fix anything it warns about, install and build, then check the component in Nova. Expect around ten minutes per component, and most of that is the check at the end.

## 1. Run the migration

Run it from the directory that holds your components, while their `node_modules` folders are still installed:

```sh
npx vite-plugin-nova migrate nova-components/*/

# or preview one component first, without changing anything
npx vite-plugin-nova migrate nova-components/MyTool --dry-run
```

Why `node_modules` matters: most Nova components have a `postcss.config.js` that loads plugins like `postcss-import` or `tailwindcss` without listing them in `package.json`. That only works because Mix and nova-devtool depend on those plugins, so they get installed alongside. Once Mix is gone they go too, and the CSS build fails with `Cannot find module 'postcss-import'`.

The migration looks for this. For each package your PostCSS or Tailwind config loads that isn't in `package.json`, it reads the version currently installed in `node_modules` and adds it to `devDependencies` at that version (e.g. `postcss-import@^15.1.0`). That keeps you on the same major version that was building before. If `node_modules` has already been deleted there's nothing to read, so you'll get a warning and have to add the package yourself.

### What it changes

In each component's files:

- writes `vite.config.mjs`. A non-standard entry, stylesheet, output file name or `setPublicPath` from `webpack.mix.js` is carried across as a plugin option.
- deletes `webpack.mix.js` and `nova.mix.js`. If `webpack.mix.js` has something that needs porting by hand, it's renamed to `webpack.mix.js.bak` instead so you can still read it.
- leaves an existing `vite.config.*` alone, unless you pass `--force`. Running the command twice is safe.

In `package.json`:

- removes `laravel-mix`, `laravel-nova-devtool`, `vue-loader`, `@vue/compiler-sfc` and the webpack loaders
- removes the `buffer` and `process` polyfills, unless your code imports them
- removes the `node-libs-browser` and `webpack` resolutions
- adds `vite`, `vite-plugin-nova` and `vue`, plus the PostCSS/Tailwind packages described above
- points the `dev`, `development`, `watch`, `prod`, `production` and `build` scripts at `vite build`, and drops `hot` and `watch-poll`

Every change is printed as it's made. Lines starting with `!` need you to do something.

## 2. Fix the warnings

Most components have none. These are the ones you're most likely to see:

| Warning | What to do |
| --- | --- |
| `imports X, which isn't in package.json` | Add it to `dependencies`. It was being found in a parent `node_modules` (usually the Laravel app's), which works by accident and breaks after a clean install or in CI. |
| `Your PostCSS/Tailwind config uses X` | Add it to `devDependencies`. The migration couldn't find an installed copy to take the version from. |
| `uses require()` | Change it to `import`. Vite only bundles ES modules. |
| `reads process.env.X` | Mix replaced this at build time and Vite won't, so it throws `process is not defined` in the browser. Add `define: { 'process.env.X': JSON.stringify(value) }` to `vite.config.mjs`, or switch to `import.meta.env.VITE_X`. |
| `Script "x" still runs mix` | Change it to `vite build`, or delete it. |
| `compiles Sass` | Run `yarn add -D sass`. |
| `vite.config.* already exists` | Nothing to do if you've already migrated. Pass `--force` to regenerate it. |

Less common, and these all leave a `webpack.mix.js.bak` behind for reference:

| Warning | What to do |
| --- | --- |
| `builds N scripts` | One Vite config builds one entry. Split the extra script into its own component, or add a second Vite config for it. |
| `builds N stylesheets` | Import the extra stylesheets from your entry script, and they'll be bundled into the one CSS file. |
| `writes the script to ...` / `writes the stylesheet to ...` | Mix wrote somewhere other than `js/` and `css/`. Update the path in your service provider. |
| `passes PostCSS plugins inline` | Move the plugins out of `mix.postCss(...)` and into `postcss.config.js`. |
| `mix.copy()` | Use [vite-plugin-static-copy](https://github.com/sapphi-red/vite-plugin-static-copy), or move the files to where your service provider expects them. |
| `mix.alias()` / `mix.webpackConfig()` | Port it to `resolve.alias` or the matching option in `vite.config.mjs`. |
| `mix.sourceMaps()` | Add `build: { sourcemap: true }` to `vite.config.mjs`. |
| `is CommonJS but package.json has "type": "module"` | Rename the config file to `.cjs`. |

## 3. Install and build

```sh
cd nova-components/MyTool
yarn install
yarn build
```

The install removes webpack and around 550 packages that came with it from the lockfile. Commit `dist/` like you did with Mix.

If your project uses Yarn's `npmMinimalAgeGate`, a release of `vite-plugin-nova` published in the last few days will be refused as quarantined. Wait it out, or add `vite-plugin-nova` to `npmPreapprovedPackages` in `.yarnrc.yml`.

## 4. Check it in Nova

Open the page that uses the component with the browser console open, and check:

- [ ] It renders, with no errors in the console.
- [ ] The styles look right. If the component imports CSS from JavaScript (for example `import 'v-calendar/style.css'`), Mix used to inject it from the JS bundle at runtime. It now goes into `dist/css/<name>.css` instead, so your service provider needs to load the stylesheet. `Nova::mix()` does that for you. If you use `Nova::script()`, check there's a matching `Nova::style()`.
- [ ] Anything that talks to Nova still works: `Nova.request()`, `Nova.$emit`, and mixins imported from `laravel-nova`.

## What's different after migrating

Most things stay the same: the file names in `dist/`, your service provider, how the component registers with `Nova.booting(...)`, imports from `vue`, `laravel-nova`, `laravel-nova-ui` and `laravel-nova-util`, your Tailwind and PostCSS configs, `.vue` imports without the extension, and TypeScript entries.

There's no hot reload. `mix watch --hot` doesn't have an equivalent, so use `yarn watch` (`vite build --watch --mode development`) and refresh the page. Nova can't swap a component in place cleanly anyway.

Only `process.env.NODE_ENV` gets replaced at build time. Anything else under `process.env` is left in the code as written and throws in the browser. Use `define` in `vite.config.mjs` for the values you need. Don't define the whole `process.env`: that copies every environment variable from the build machine, secrets included, into the JavaScript you ship.

Webpack used to slip browser versions of Node built-ins (`Buffer`, `process`, `path`) into the bundle. Vite doesn't, so if your code relied on one, install a browser package for it and import it.

`laravel-nova` is read from `window.LaravelNova`, which Nova sets up on every page. Some older `nova.mix.js` files pointed it at `vendor/laravel/nova/resources/js/mixins/packages.js` instead. It's the same code either way, but you no longer need `vendor/` installed (or the `nova:install` script) to build.

Output is smaller. In the ten components this was tested on, JavaScript shrank by 5 to 40% and each lockfile lost 500 to 600 packages.

## Migrating by hand

If you'd rather not run the command, this is all it boils down to.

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

Then delete `webpack.mix.js` and `nova.mix.js`, remove `laravel-mix`, `laravel-nova-devtool` and the webpack loaders from `package.json`, and add any PostCSS plugins your config loads.

Name the config `vite.config.mjs` and leave `"type"` out of `package.json`. That way your existing CommonJS `postcss.config.js` and `tailwind.config.js` keep working without changes.

## Troubleshooting

### `Cannot find module 'postcss-import'` (or `tailwindcss`)

Mix or nova-devtool was installing it for you. Add it to `devDependencies`.

### `failed to resolve import "X"`

The package isn't installed in the component. Add it to `dependencies`.

### Warning: `Vue's runtime was bundled`

Something imports Vue by a path other than `vue`, like `vue/dist/vue.esm-bundler.js` or `@vue/runtime-dom`. That puts a second copy of Vue in your bundle, which breaks reactivity and component registration in Nova. Import from `vue` instead.

### The component doesn't show up and the console is empty

Check the service provider loads the file the build actually wrote. A `field.js` entry builds `dist/js/field.js`, not `tool.js`. Pass `fileName` to the plugin if you need a different name.

### `Failed to load PostCSS config` with `module is not defined`

Your `package.json` has `"type": "module"` and the PostCSS config is CommonJS. Rename it to `postcss.config.cjs`.
