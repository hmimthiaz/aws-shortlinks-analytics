import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: [
        'lib/**/*.ts',
        'functions/**/*.ts',
        'src/**/*.ts',
        'app/src/**/*.ts',
        'config/**/*.ts',
        'scripts/**/*.ts',
      ],
      thresholds: { lines: 74, functions: 74, branches: 76, statements: 74 },
    },
  },
})
