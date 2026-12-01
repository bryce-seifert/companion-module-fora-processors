import { InstanceStatus } from '@companion-module/base'
import { Model } from 'emberplus-connection'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { gammaUserLabelPath } from '../definitions/fa1616.js'
import { MODELS } from '../models.js'
import { isUnfitted, loadFixture, serveFixture, type Fixture, type FixtureServer } from './helpers/fixture.js'
import { connectInstance, waitFor, type TestInstance } from './helpers/instance.js'

// The real ForaApi against a local Ember+ provider serving what each unit served when captured.
// One connection per model is shared by its tests, so each test leaves the values it reads alone.

let server: FixtureServer
let instance: TestInstance

const connect = async (fixture: Fixture): Promise<void> => {
	server = await serveFixture(fixture, 0)
	instance = await connectInstance(fixture.model, '127.0.0.1', server.port)
}
const disconnect = async (): Promise<void> => {
	await instance?.destroy()
	server?.close()
}

const choicesOf = (id: string) => {
	const { control } = instance.definition(id)
	if (control.kind !== 'enum') throw new Error(`${id} is not an enum`)
	return control.choices
}

afterEach(() => {
	server.applies = () => true
	server.writes.length = 0
})

describe('FA-1616', () => {
	const fixture = loadFixture('1616')
	const [gammaLabels] = MODELS['1616'].choiceLabelSources
	const pathOf = (id: string) => instance.definition(id).path

	beforeAll(async () => connect(fixture))
	afterAll(disconnect)

	it('confirms the model from the root description and reads every fitted parameter', () => {
		expect(instance.statuses).toContain(InstanceStatus.Ok)
		const absent = instance.definitions.filter((def) => instance.fit.absent.has(def.id))
		expect(absent.length).toBeGreaterThan(0)
		for (const def of absent) expect(isUnfitted(fixture, def.path), def.path).toBe(true)
		expect(instance.values.size).toBe(instance.definitions.length - absent.length)
	})

	it('names colour-processor choices from the shared label table', () => {
		const presetLabel = fixture.parameters[gammaLabels.labelPaths.get(50) ?? '']?.value
		expect(presetLabel).toBeTypeOf('string')
		expect(fixture.parameters[pathOf('cp_prua1_lanea_in_gamma')]?.value).toBe(50)
		expect(instance.values.get('cp_prua1_lanea_in_gamma')).toBe(presetLabel)
		expect(choicesOf('cp_prub4_laned_out_gamma')[50]?.label).toBe(presetLabel)
	})

	// color-label/p-01..03 exist but repeat the first user names, so the presets use the manual's.
	it('labels the colour-space presets from the manual, not the unit', () => {
		const base = 'root/processor/video/color-processor/common/color-label'
		for (const n of [1, 2, 3]) {
			expect(fixture.parameters[`${base}/p-0${n}/name`]?.value).toBe(fixture.parameters[`${base}/u-0${n}/name`]?.value)
		}
		expect(
			choicesOf('cp_prua1_lanea_in_color')
				.slice(10)
				.map((choice) => choice.label),
		).toEqual([...MODELS['1616'].choiceLabelSources[1].fixedLabels.values()])
	})

	it('follows a slot renamed on the unit without reconnecting', async () => {
		server.change(pathOf('cp_prua1_lanea_in_gamma'), { value: 0 })
		await waitFor(
			() => instance.values.get('cp_prua1_lanea_in_gamma') === fixture.parameters[gammaUserLabelPath(1)]?.value,
		)

		server.change(gammaUserLabelPath(1), { value: 'Customer LUT' })
		await waitFor(() => instance.values.get('cp_prua1_lanea_in_gamma') === 'Customer LUT')
		expect(instance.values.get('cp_gamma_label_01')).toBe('Customer LUT')
		expect(choicesOf('cp_prub4_laned_out_gamma')[0]?.label).toBe('Customer LUT')
	})

	it('writes Dynamic Range Gain to the swapped sdr-gain leaf, scaled', async () => {
		await instance.api.setNumber('cp_prua1_lanea_dr_gain', 1.5)
		await waitFor(() => server.writes.length > 0)
		expect(server.writes).toEqual([{ path: expect.stringMatching(/color-processor-1a\/gain\/sdr-gain$/), value: 150 }])
		await waitFor(() => instance.values.get('cp_prua1_lanea_dr_gain') !== undefined && server.writes.length === 1)
	})

	// A User slot with no file imported takes the write without complaint and keeps its old value.
	it('warns when the unit keeps its old value after a write', async () => {
		server.applies = () => false
		const before = instance.values.get('cp_prub4_laned_in_gamma')
		await instance.api.setEnum('cp_prub4_laned_in_gamma', 3)
		await waitFor(() => instance.logs.some((log) => log.message.includes('did not apply')))
		expect(server.writes).toHaveLength(1)
		expect(instance.values.get('cp_prub4_laned_in_gamma')).toBe(before)
	})
})

describe('FA-9600', () => {
	const fixture = loadFixture('9600')

	beforeAll(async () => connect(fixture))
	afterAll(disconnect)

	it('confirms the model on the processor root and reads data from the root tree', () => {
		expect(instance.statuses).toContain(InstanceStatus.Ok)
		expect(instance.fit.absent.size).toBe(0)
		expect(instance.values.size).toBe(instance.definitions.length)
	})

	it('offers each FS the choices it enumerates', () => {
		const ids = (id: string) => choicesOf(id).map((choice) => choice.id)
		expect(ids('fs1_standard')).toContain(3)
		expect(ids('fs2_standard')).not.toContain(3)
		expect(ids('fs1_loss_mode')).toEqual([0, 1, 8, 10, 11])
		expect(ids('fs2_loss_mode')).toEqual([2, 8, 9])
	})

	// emberplus-connection 0.3.x copies only value, isOnline and access onto a parameter it already
	// holds, so a new enumeration is dropped and the choices stay as first listed until a reconnect.
	it.fails('picks up choices a mode switch changes without reconnecting', async () => {
		server.change(instance.definition('fs2_standard').path, { enumeration: 'SD\n720\n1080\n2160' })
		await waitFor(() => choicesOf('fs2_standard').some((choice) => choice.id === 3), 500)
	})

	it('treats FS2 Division as read-only and does not write it', async () => {
		expect(instance.fit.readOnly).toEqual(new Set(['fs2_division']))
		await instance.api.setEnum('fs2_division', 1)
		expect(server.writes).toEqual([])
		expect(instance.logs.some((log) => log.message.includes('read-only in its current mode'))).toBe(true)
	})

	it('unlocks a parameter when the unit reports it writable again', async () => {
		server.change(instance.definition('fs2_division').path, { access: Model.ParameterAccess.ReadWrite })
		await waitFor(() => !instance.fit.readOnly.has('fs2_division'))
		await instance.api.setEnum('fs2_division', 1)
		await waitFor(() => server.writes.length === 1)
	})

	it('names each FS’s LUT slots separately', async () => {
		const fs2Label = 'root/video/fs-2/color-processor/gamma-color/lut-1d-color/gamma-label/label-01/name'
		expect(fixture.parameters[instance.definition('fs2_lut_in_gamma').path]?.value).toBe(1)

		server.change(fs2Label, { value: 'FS2 LUT' })
		await waitFor(() => instance.values.get('fs2_lut_in_gamma') === 'FS2 LUT')
		expect(choicesOf('fs1_lut_in_gamma').find((choice) => choice.id === 1)?.label).not.toBe('FS2 LUT')
	})
})

describe('model check', () => {
	afterAll(disconnect)

	it('stops with a config error when the unit is a different model', async () => {
		server = await serveFixture(loadFixture('9600'), 0)
		instance = await connectInstance('1616', '127.0.0.1', server.port)
		expect(instance.statuses.at(-1)).toBe(InstanceStatus.BadConfig)
		expect(instance.values.size).toBe(0)
	})
})
