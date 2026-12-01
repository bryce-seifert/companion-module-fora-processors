import { generateEslintConfig } from '@companion-module/tools/eslint/config.mjs'

export default [
	...(await generateEslintConfig({
		enableTypescript: true,
	})),
	{
		// Tests and dev scripts use dev dependencies, which aren't shipped with the module.
		files: ['src/__tests__/**/*', 'scripts/**/*'],
		rules: {
			'n/no-unpublished-import': 'off',
		},
	},
]
