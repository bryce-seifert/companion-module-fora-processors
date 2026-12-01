import type { CompanionPresetDefinitions } from '@companion-module/base'
import { describe, expect, it } from 'vitest'
import { buildLogicalControls } from '../logical-controls.js'
import type { ModuleInstance } from '../main.js'
import { MODELS, type ModelId } from '../models.js'
import { UpdatePresets } from '../presets.js'
import { buildDefinitions, NO_DEVICE_FIT } from '../state.js'

function buttonTexts(model: ModelId): string[] {
	const definitions = buildDefinitions(model, NO_DEVICE_FIT)
	const logical = buildLogicalControls(definitions, new Set(MODELS[model].perInstanceValueControls))
	let presets: CompanionPresetDefinitions = {}
	const self = {
		label: 'fora',
		config: { host: '', model },
		definitions,
		logicalControls: logical,
		actionControls: logical,
		setPresetDefinitions: (defined: CompanionPresetDefinitions) => (presets = defined),
	}
	UpdatePresets(self as unknown as ModuleInstance)
	return Object.values(presets).flatMap((preset) => (preset?.type === 'button' ? [preset.style.text] : []))
}

// A placed button shows the variable carrying a renameable slot's name, so it follows a rename.
describe('LUT slot preset buttons', () => {
	it('FA-1616 shows user slots by variable and fixed curves by name', () => {
		const texts = buttonTexts('1616').filter((text) => text.startsWith('Input Gamma'))
		expect(texts).toContain('Input Gamma (EOTF)\n$(fora:cp_gamma_label_01)')
		expect(texts).toContain('Input Gamma (EOTF)\n$(fora:cp_gamma_label_50)')
		expect(texts.some((text) => text.endsWith('\nPreset 01'))).toBe(true)
	})

	it('FA-9600 shows each FS its own slot names', () => {
		const texts = buttonTexts('9600')
		expect(texts.some((text) => text.endsWith('$(fora:fs1_gamma_label_01)'))).toBe(true)
		expect(texts.some((text) => text.endsWith('$(fora:fs2_gamma_label_01)'))).toBe(true)
	})
})
