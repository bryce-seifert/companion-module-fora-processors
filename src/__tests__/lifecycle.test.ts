import { InstanceStatus } from '@companion-module/base'
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelId } from '../models.js'
import { loadFixture, serveFixture, type FixtureServer } from './helpers/fixture.js'
import { connectInstance, waitFor, type TestInstance } from './helpers/instance.js'

let server: FixtureServer
let instance: TestInstance

afterEach(async () => {
	await instance?.destroy()
	server?.close()
})

// The units treat a value sent along with a subscribe or getDirectory as a write, which re-applies
// dependent defaults. Connecting has to leave every setting on the unit as it was.
describe.each(['1616', '9600'] as const)('FA-%s connecting', (model: ModelId) => {
	it('reads and subscribes without writing anything', async () => {
		server = await serveFixture(loadFixture(model), 0)
		instance = await connectInstance(model, '127.0.0.1', server.port)
		expect(instance.statuses).toContain(InstanceStatus.Ok)
		expect(server.writes).toEqual([])
		expect(server.valuesWithCommands).toEqual([])
	})
})

describe('a unit that goes away', () => {
	const RETRY_MS = 5000

	// Each retry builds a new client. Discarding one whose socket is still trying to connect used to
	// leave its own reconnect timer running, so a failed attempt dialled in again once the unit was back.
	it('clears values, retries, and reconnects exactly once when it returns', async () => {
		const fixture = loadFixture('9600')
		server = await serveFixture(fixture, 0)
		const { port } = server
		instance = await connectInstance('9600', '127.0.0.1', port)
		const present = instance.values.size

		server.dropClients()
		server.close()
		await waitFor(() => instance.statuses.at(-1) === InstanceStatus.ConnectionFailure)
		expect(instance.values.size).toBe(0)
		const failedAttempts = () =>
			instance.logs.filter((log) => log.message.startsWith('Reconnect attempt failed')).length
		// An attempt fails after the socket's own 5s connect timeout, then waits 5s before the next.
		await waitFor(() => failedAttempts() >= 1, 3 * RETRY_MS)

		server = await serveFixture(fixture, port)
		await waitFor(() => instance.values.size === present, 3 * RETRY_MS)
		expect(instance.statuses.at(-1)).toBe(InstanceStatus.Ok)

		await new Promise((resolve) => setTimeout(resolve, RETRY_MS + 2000))
		expect(server.connections).toBe(1)
	}, 60_000)
})
