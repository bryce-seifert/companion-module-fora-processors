import { describe, expect, it } from 'vitest'
import { isReadable, isWritable, parseEnumeration } from '../definitions/controls.js'
import { controlKey } from '../definitions/shared.js'
import { MODELS, type ModelId } from '../models.js'
import { buildDefinitions, NO_DEVICE_FIT } from '../state.js'
import { enumerationOf, isUnfitted, loadFixture } from './helpers/fixture.js'

// Where a unit knowingly disagrees with the tables, keyed by control key. Each entry is a quirk the
// module works around; a new mismatch means the tables or the firmware changed.
const KNOWN: Record<ModelId, { unenumerated: string[]; ranges: string[]; locked: string[] }> = {
	'1616': {
		// Served without an enumeration: the colour-processor ones only come back in the truncated,
		// field-masked `gamma-color` listing, and the event numbers are plain integers on the wire.
		unenumerated: [
			'cp_cc_bypass',
			'cp_in_color',
			'cp_in_gamma',
			'cp_out_color',
			'cp_out_gamma',
			'event_delete',
			'event_load',
			'event_save',
			'startup_event_number',
		],
		// The tree's dr-gain and sdr-gain leaves are swapped relative to the unit's UI, so each variable
		// reads the other leaf. The ranges each leaf reports stay with its name, not its function.
		ranges: ['cp_dr_gain', 'cp_sdr_gain'],
		locked: [],
	},
	'9600': {
		unenumerated: ['event_load', 'event_save', 'startup_event'],
		ranges: [],
		// SQD / 2SI Division is FS1-only; FS2 reports it read-only.
		locked: ['division'],
	},
}

describe.each(['1616', '9600'] as const)('FA-%s tables against the captured unit', (model: ModelId) => {
	const fixture = loadFixture(model)
	const known = KNOWN[model]
	const perInstance = new Set(MODELS[model].perInstanceValueControls)
	const present = buildDefinitions(model, NO_DEVICE_FIT).flatMap((def) => {
		const parameter = fixture.parameters[def.path]
		return parameter ? [{ def, key: controlKey(def), parameter }] : []
	})

	it('finds every parameter, other than in blocks the unit has no option fitted for', () => {
		const missing = buildDefinitions(model, NO_DEVICE_FIT).filter(
			(def) => !fixture.parameters[def.path] && !isUnfitted(fixture, def.path),
		)
		expect(missing.map((def) => def.path)).toEqual([])
	})

	it('offers the enum choices the unit enumerates', () => {
		const mismatched: string[] = []
		const unenumerated = new Set<string>()
		for (const { def, key } of present) {
			if (def.control.kind !== 'enum') continue
			const enumeration = enumerationOf(fixture, def.path)
			if (enumeration === undefined) {
				unenumerated.add(key)
				continue
			}
			// These take their choices from each instance's own enumeration at runtime.
			if (perInstance.has(key)) continue
			const ids = (choices: readonly { id: number }[]) => choices.map((choice) => choice.id).sort((a, b) => a - b)
			if (JSON.stringify(ids(def.control.choices)) !== JSON.stringify(ids(parseEnumeration(enumeration)))) {
				mismatched.push(def.id)
			}
		}
		expect(mismatched).toEqual([])
		expect([...unenumerated].sort()).toEqual([...known.unenumerated].sort())
	})

	it('scales and bounds numbers as the unit reports them', () => {
		const mismatched = new Set<string>()
		for (const { def, key, parameter } of present) {
			if (def.control.kind !== 'number') continue
			const { min, max, factor } = def.control
			if (parameter.minimum !== min || parameter.maximum !== max || (parameter.factor ?? 1) !== factor) {
				mismatched.add(key)
			}
		}
		expect([...mismatched].sort()).toEqual([...known.ranges].sort())
	})

	it('expects the parameter types the unit serves', () => {
		const expected = {
			number: ['Integer', 'Real'],
			enum: ['Enum', 'Integer'],
			boolean: ['Boolean'],
			string: ['String'],
		}
		const mismatched = present.filter(
			({ def, parameter }) => !expected[def.control.kind].includes(parameter.type ?? ''),
		)
		expect(mismatched.map(({ def, parameter }) => `${def.id}: ${parameter.type}`)).toEqual([])
	})

	it('matches the access the unit reports', () => {
		const locked = new Set<string>()
		const mismatched: string[] = []
		for (const { def, key, parameter } of present) {
			// A field-masked listing omits access, and the 1616 drops some of the follow-up requests.
			if (parameter.access === undefined) continue
			const unitReads = parameter.access === 'Read' || parameter.access === 'ReadWrite'
			const unitWrites = parameter.access === 'Write' || parameter.access === 'ReadWrite'
			if (isWritable(def.control) && !unitWrites) locked.add(key)
			else if (isWritable(def.control) !== unitWrites || isReadable(def.control) !== unitReads) mismatched.push(def.id)
		}
		expect(mismatched).toEqual([])
		expect([...locked].sort()).toEqual([...known.locked].sort())
	})
})

describe('FA-1616 dr-gain / sdr-gain swap', () => {
	it('reads Dynamic Range Gain from the sdr-gain leaf and SDR Gain from dr-gain', () => {
		const definitions = buildDefinitions('1616', NO_DEVICE_FIT)
		const leaf = (id: string) =>
			definitions
				.find((def) => def.id === id)
				?.path.split('/')
				.pop()
		expect(leaf('cp_prua1_lanea_dr_gain')).toBe('sdr-gain')
		expect(leaf('cp_prua1_lanea_sdr_gain')).toBe('dr-gain')
	})
})
