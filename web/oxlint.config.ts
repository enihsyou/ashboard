import { defineConfig } from 'oxlint'
import reactHooks from 'eslint-plugin-react-hooks'

export default defineConfig({
  ignorePatterns: ['dist/**'],
  plugins: ['typescript'],
  jsPlugins: [
    { name: 'hooks', specifier: 'eslint-plugin-react-hooks' },
    { name: 'refresh', specifier: 'eslint-plugin-react-refresh' },
  ],
  overrides: [
    {
      files: ['scripts/*.mjs', 'tests/*.mjs'],
      env: { node: true },
      rules: { 'no-undef': 'error' },
    },
    {
      files: ['src/**/*.js', 'scripts/capture-dashboard.mjs', 'scripts/dashboard-scenes.mjs'],
      env: { browser: true },
      rules: { 'no-undef': 'error' },
    },
    {
      files: ['**/*.ts', '**/*.tsx'],
      rules: {
        ...Object.fromEntries(
          Object.entries(reactHooks.configs.recommended.rules).map(([name, level]) => [name.replace('react-hooks/', 'hooks/'), level]),
        ),
        'refresh/only-export-components': ['warn', { allowConstantExport: true }],
        'no-array-constructor': 'error',
        'no-var': 'error',
        'prefer-const': 'error',
        'prefer-rest-params': 'error',
        'prefer-spread': 'error',
        'typescript/ban-ts-comment': 'error',
        'typescript/no-empty-object-type': 'error',
        'typescript/no-explicit-any': 'error',
        'typescript/no-namespace': 'error',
        'typescript/no-require-imports': 'error',
        'typescript/no-unnecessary-type-constraint': 'error',
        'typescript/no-unsafe-function-type': 'error',
      },
    },
  ],
})
