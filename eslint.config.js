import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import eslintConfigPrettier from "eslint-config-prettier";
import prettierPlugin from "eslint-plugin-prettier";

export default [
	{
		// Keep these ignores in sync with .prettierignore.
		ignores: [
			".claude/worktrees/**",
			".run/**",
			"node_modules/**",
			"coverage/**",
			"bin/**",
			"gui/app.js",
			"electron/main.mjs",
			"electron/preload.cjs",
			"webspider-out/**",
			"tools/**",
		],
	},
	{
		files: ["**/*.ts"],
		languageOptions: {
			parser: tsParser,
			parserOptions: {
				project: "./tsconfig.json",
				tsconfigRootDir: import.meta.dirname,
			},
		},
		plugins: {
			"@typescript-eslint": tsPlugin,
			prettier: prettierPlugin,
		},
		rules: {
			...tsPlugin.configs.recommended.rules,
			...eslintConfigPrettier.rules,
			"prettier/prettier": "error",
			"@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
			"@typescript-eslint/ban-ts-comment": ["error", { "ts-ignore": "allow-with-description" }],
			"@typescript-eslint/consistent-type-definitions": ["error", "type"],
			"@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "separate-type-imports" }],
			"@typescript-eslint/explicit-function-return-type": ["error", { allowExpressions: true }],
			// Work nobody waits for can finish after the report is written.
			"@typescript-eslint/no-floating-promises": "error",
			"@typescript-eslint/no-misused-promises": "error",
		},
	},
];
