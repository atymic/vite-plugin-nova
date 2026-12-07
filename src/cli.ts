#!/usr/bin/env node
import path from 'node:path'
import { parseArgs } from 'node:util'
import { migrate } from './migrate.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'dry-run': { type: 'boolean', default: false },
    'plugin-version': { type: 'string' },
    'vite-version': { type: 'string' },
    force: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

const [command, ...directories] = positionals

if (values.help || command !== 'migrate') {
  console.log(`Usage: vite-plugin-nova migrate [directory...] [--dry-run] [--force] [--plugin-version <range>] [--vite-version <range>]

Converts Laravel Nova components from Laravel Mix to Vite:
  - writes vite.config.mjs
  - swaps laravel-mix and its loaders for vite, vite-plugin-nova and vue in package.json
  - points the dev/watch/prod scripts at vite build
  - deletes webpack.mix.js and nova.mix.js (keeps webpack.mix.js.bak if anything needs porting by hand)
  - leaves an existing vite.config.* alone unless --force

Run your package manager's install afterwards, then build.`)
  process.exit(values.help ? 0 : 1)
}

let failed = false

for (const directory of directories.length > 0 ? directories : ['.']) {
  console.log(`\n${path.resolve(directory)}${values['dry-run'] ? ' (dry run)' : ''}`)

  try {
    const { changes, warnings } = migrate(directory, {
      dryRun: values['dry-run'],
      force: values.force,
      ...(values['plugin-version'] && { pluginVersion: values['plugin-version'] }),
      ...(values['vite-version'] && { viteVersion: values['vite-version'] }),
    })

    for (const change of changes) {
      console.log(`  ✓ ${change}`)
    }

    for (const warning of warnings) {
      console.log(`  ! ${warning}`)
    }
  } catch (error) {
    failed = true
    console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`)
  }
}

process.exit(failed ? 1 : 0)
