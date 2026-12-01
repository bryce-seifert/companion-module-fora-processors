import type { CompanionVariableValue, InstanceStatus } from '@companion-module/base'
import { ForaApi } from '../../api.js'
import type { ModuleInstance } from '../../main.js'
import { MODELS, type ModelId } from '../../models.js'
import { buildDefinitions, NO_DEVICE_FIT, type DeviceFit, type VariableDefinition } from '../../state.js'

// The slice of ModuleInstance that ForaApi drives, recording what it was told.
export interface TestInstance {
	readonly api: ForaApi
	readonly values: Map<string, CompanionVariableValue | undefined>
	readonly logs: { level: string; message: string }[]
	readonly statuses: InstanceStatus[]
	definitions: readonly VariableDefinition[]
	fit: DeviceFit
	definition(id: string): VariableDefinition
	destroy(): Promise<void>
}

// Connects the real ForaApi to `host:port` as `model`; resolves once the walk and subscriptions are done.
// The model's port is overridden until `destroy()`.
export async function connectInstance(model: ModelId, host: string, port: number): Promise<TestInstance> {
	const spec = MODELS[model] as { port: number }
	const originalPort = spec.port
	spec.port = port

	const instance = {
		values: new Map<string, CompanionVariableValue | undefined>(),
		logs: [] as { level: string; message: string }[],
		statuses: [] as InstanceStatus[],
		definitions: buildDefinitions(model, NO_DEVICE_FIT),
		fit: NO_DEVICE_FIT,
	}
	const self = {
		config: { host, model },
		get definitions() {
			return instance.definitions
		},
		state: {
			set: (id: string, value: CompanionVariableValue | undefined) => instance.values.set(id, value),
			clear: () => instance.values.clear(),
		},
		log: (level: string, message: string) => instance.logs.push({ level, message }),
		updateStatus: (status: InstanceStatus) => instance.statuses.push(status),
		applyDeviceFit: (fit: DeviceFit) => {
			instance.fit = fit
			instance.definitions = buildDefinitions(model, fit)
		},
	}
	// Kept until destroy, so a reconnect dials the same server.
	const api = new ForaApi(self as unknown as ModuleInstance)
	await api.connect()

	return Object.assign(instance, {
		api,
		definition(id: string): VariableDefinition {
			const def = instance.definitions.find((d) => d.id === id)
			if (!def) throw new Error(`No definition ${id}`)
			return def
		},
		destroy: async () => {
			await api.destroy()
			spec.port = originalPort
		},
	})
}

export const waitFor = async (condition: () => boolean, timeoutMs = 2000): Promise<void> => {
	const start = Date.now()
	while (!condition()) {
		if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition')
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
}
