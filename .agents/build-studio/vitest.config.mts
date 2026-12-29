import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const source = resolve(process.cwd(), '../build-studio-delivery-20261229/packages')
export default defineConfig({
  resolve: { alias: [
    { find: '@tmrxjd/platform/tools/build-studio', replacement: resolve(source, 'platform/src/tools/build-studio/index.ts') },
    { find: /^thetowersdk\/(.*)$/, replacement: resolve(source, 'sdk/src') + '/$1' },
    { find: 'thetowersdk', replacement: resolve(source, 'sdk/src/index.ts') },
  ] },
  test: { include: ['src/commands/build.test.ts'], maxWorkers: 1 },
})
