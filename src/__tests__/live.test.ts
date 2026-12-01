import { InstanceStatus } from '@companion-module/base'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseEnumeration } from '../definitions/controls.js'
import { MODELS, type ModelId } from '../models.js'
import { enumerationOf, loadFixture } from './helpers/fixture.js'
import { connectInstance, type TestInstance } from './helpers/instance.js'

// Against real units, read-only: nothing here writes. Opt in with the unit's address, e.g.
//   FORA_1616_HOST=172.16.14.50 FORA_9600_HOST=172.16.14.10 yarn test:live
const HOSTS: Record<ModelId, string | undefined> = {
	'1616': process.env.FORA_1616_HOST,
	'9600': process.env.FORA_9600_HOST,
}

describe.each(['1616', '9600'] as const)('live FA-%s', (model: ModelId) => {
	const host = HOSTS[model]
	const fixture = loadFixture(model)
	let instance: TestInstance

	beforeAll(async () => {
		if (host) instance = await connectInstance(model, host, MODELS[model].port)
	}, 120_000)
	afterAll(async () => instance?.destroy())

	it.skipIf(!host)('confirms the model and loads every directory', () => {
		expect(instance.statuses).toContain(InstanceStatus.Ok)
		const summary = instance.logs.find((log) => log.message.startsWith('Loaded '))?.message
		expect(summary).toMatch(/gave up on 0$/)
	})

	it.skipIf(!host)('reads every LUT slot name', () => {
		const slots = MODELS[model].choiceLabelSources.reduce((sum, source) => sum + source.labelPaths.size, 0)
		const found = instance.logs.find((log) => log.message.startsWith('Found '))?.message
		expect(found).toContain(`${slots} device-supplied enum labels`)
	})

	// A difference means new firmware or a different option fit: re-capture the fixture and review the diff.
	it.skipIf(!host)('serves what the fixture recorded', () => {
		const drift: string[] = []
		for (const def of instance.definitions) {
			const recorded = fixture.parameters[def.path]
			const present = !instance.fit.absent.has(def.id)
			if (present !== (recorded !== undefined)) drift.push(`${def.path}: ${present ? 'now present' : 'now absent'}`)
		}
		expect(drift).toEqual([])
		for (const [id, choices] of instance.fit.perInstance) {
			const recorded = enumerationOf(fixture, instance.definition(id).path) ?? ''
			expect(choices, id).toEqual(parseEnumeration(recorded))
		}
	})
})
