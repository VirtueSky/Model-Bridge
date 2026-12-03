// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', 'openspec/**', '**/coverage/**', 'apps/desktop/out/**', 'apps/desktop/release/**', 'apps/desktop/spike/**', 'apps/desktop/test-results/**', 'apps/desktop/playwright-report/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    // core must not depend on Electron, storage, filesystem, network or SDKs (design D2).
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(electron|(node:)?(sqlite|fs|fs/promises|child_process|http|https|net)|openai(/.*)?|@anthropic-ai/.*|@modelcontextprotocol/.*|@napi-rs/keyring)$',
              message: 'packages/core must stay free of runtime/SDK dependencies (see design D2).',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { globals: globals.node, sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.test.ts', 'tests/**', 'scripts/**', '**/*.config.*', 'apps/desktop/build/**', 'apps/desktop/e2e/**'],
    rules: { 'no-console': 'off' },
  },
);
