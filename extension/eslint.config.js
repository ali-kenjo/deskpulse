import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
    {ignores: ['build/**', 'node_modules/**']},
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['src/**/*.ts'],
        languageOptions: {
            globals: {...globals.es2022, global: 'readonly', log: 'readonly', logError: 'readonly', console: 'readonly', imports: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly'},
        },
        rules: {
            'no-var': 'error',
            'prefer-const': 'error',
            eqeqeq: ['error', 'always'],
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': ['error', {argsIgnorePattern: '^_', varsIgnorePattern: '^_'}],
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/no-non-null-assertion': 'off',
            'no-restricted-imports': ['error', {
                patterns: [{group: ['gi://St', 'gi://Clutter', 'gi://Shell', 'gi://Meta'], message: 'Never import shell libraries in prefs code.'}],
            }],
        },
    },
    // Shell code must not import Gtk/Gdk/Adw (they belong to the settings window).
    {
        files: ['src/**/*.ts'],
        ignores: ['src/prefs.ts'],
        rules: {
            'no-restricted-imports': ['error', {
                patterns: [{group: ['gi://Gtk', 'gi://Gtk?*', 'gi://Gdk', 'gi://Adw'], message: 'Never import Gtk, Gdk or Adw in shell code.'}],
            }],
        },
    },
);
