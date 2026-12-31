import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

// Destructuring often removes a private field before returning the rest of a record.
const unused = { ignoreRestSiblings: true, argsIgnorePattern: '^_' }

export default defineConfig(
  globalIgnores([
    'dist/',
    'release/',
    'public/pdfjs/',
    'coverage/',
    'playwright-report/',
    'blob-report/',
    'test-results/',
  ]),
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    extends: [js.configs.recommended],
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-throw-literal': 'error',
      'no-unused-vars': ['error', unused],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended],
    rules: { '@typescript-eslint/no-unused-vars': ['error', unused] },
  },
  {
    files: ['*.{js,mjs,ts}', 'config/*.mjs', 'scripts/**', 'server/**', 'tests/**'],
    languageOptions: { globals: globals.nodeBuiltin },
  },
  {
    files: ['src/**', 'tests/e2e/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['tests/**/*.test.mjs'],
    languageOptions: { globals: { window: 'readonly', indexedDB: 'readonly' } },
  },
  {
    // Playwright reads fixture dependencies from the first parameter.
    files: ['tests/e2e/fixtures.mjs'],
    rules: { 'no-empty-pattern': ['error', { allowObjectPatternsAsParameters: true }] },
  },
  {
    // Mail and address validators deliberately reject ASCII control characters.
    files: ['src/**', 'server/**'],
    rules: { 'no-control-regex': 'off' },
  },
  {
    // Do not propagate raw filesystem or document errors to callers.
    files: ['server/config/site.mjs', 'src/features/attachments/documentArchive.ts'],
    rules: { 'preserve-caught-error': 'off' },
  },
  {
    // The QuickTime file signature ends in two literal spaces.
    files: ['src/features/attachments/attachmentPreview.ts'],
    rules: { 'no-regex-spaces': 'off' },
  },
  {
    // The mock offsetWidth getter fails the test whenever it is read.
    files: ['tests/unit/buttonPress.test.mjs'],
    rules: { 'getter-return': 'off' },
  },
  {
    // Mock IMAP implementations can keep the real method signature.
    files: ['tests/integration/protocol.test.mjs'],
    rules: { 'no-unused-vars': ['error', { ...unused, args: 'none' }] },
  },
)
