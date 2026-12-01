import { describe, expect, it } from 'vitest'
import { controlKey } from '../definitions/shared.js'
import { MODELS, type ModelId } from '../models.js'
import { buildDefinitions, NO_DEVICE_FIT } from '../state.js'
import { loadFixture } from './helpers/fixture.js'

// The model specs and definition tables have to agree with each other; nothing here needs a unit.
describe.each(['1616', '9600'] as const)('FA-%s model spec', (model: ModelId) => {
	const spec = MODELS[model]
	const definitions = buildDefinitions(model, NO_DEVICE_FIT)
	const byId = new Map(definitions.map((def) => [def.id, def]))
	const byPath = new Map(definitions.map((def) => [def.path, def]))

	it('has unique variable ids and paths', () => {
		expect(byId.size).toBe(definitions.length)
		expect(byPath.size).toBe(definitions.length)
	})

	// 0.6.0 listed FA-1616 control keys here after the lookup moved to variable ids, so every
	// colour-space and gamma choice fell back to the table's "User 01" names.
	it('labels only enum variables it actually defines', () => {
		for (const source of spec.choiceLabelSources) {
			expect(source.variableIds.length).toBeGreaterThan(0)
			for (const id of source.variableIds) expect(byId.get(id)?.control.kind, id).toBe('enum')
		}
	})

	// A label that is also a variable is subscribed, so a rename reaches choices and preset text live.
	it('exposes each renameable slot name as a read-only text variable', () => {
		for (const source of spec.choiceLabelSources) {
			for (const [choice, path] of source.labelPaths) {
				const def = byPath.get(path)
				if (model === '1616' && source.fixedLabels.size === 0 && choice >= 50) {
					expect(def, 'FA-1616 gamma presets are named by the unit and not renameable').toBeUndefined()
					continue
				}
				expect(def?.control, path).toEqual({ kind: 'string', access: 'read' })
			}
		}
	})

	it('only splits value fields for enums it groups', () => {
		const enumKeys = new Set(definitions.filter((def) => def.control.kind === 'enum').map(controlKey))
		for (const key of spec.perInstanceValueControls) expect(enumKeys, key).toContain(key)
	})

	it('finds its identity where the unit puts it', () => {
		const fixture = loadFixture(model)
		if (spec.identity.kind === 'parameter') {
			expect(fixture.parameters[spec.identity.path]?.value).toBe(spec.deviceId)
		} else {
			expect(fixture.nodes[spec.identity.root]?.description).toBe(spec.deviceId)
		}
	})
})
