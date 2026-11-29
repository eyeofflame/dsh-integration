import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      '.dsh_src/**',
      '.test-tmp/**',
      '.pnpm-home/**',
      '.pnpm-store/**',
      '.pnpm-cache/**',
      '.npm-cache/**',
      '.pack/**',
    ],
  },
})
