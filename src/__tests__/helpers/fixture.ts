import { readFileSync } from 'node:fs'
import { EmberServer, Model } from 'emberplus-connection'
import type { ModelId } from '../../models.js'

// What `scripts/capture-fixture.mjs` recorded from a unit: the parameters the module reads, keyed by
// path, and the nodes whose number or state isn't implied by a parameter below them.
export interface FixtureParameter {
	readonly oid: string
	readonly value?: string | number | boolean
	readonly type?: keyof typeof Model.ParameterType
	readonly access?: keyof typeof Model.ParameterAccess
	readonly minimum?: number
	readonly maximum?: number
	readonly factor?: number
	readonly format?: string
	readonly isOnline?: boolean
	/** Index into `enumerations`. */
	readonly enumeration?: number
}

export interface FixtureNode {
	readonly oid: string
	readonly description?: string
	readonly isOnline?: boolean
}

export interface Fixture {
	readonly model: ModelId
	readonly deviceId: string
	readonly capturedAt: string
	readonly enumerations: readonly string[]
	readonly nodes: Readonly<Record<string, FixtureNode>>
	readonly parameters: Readonly<Record<string, FixtureParameter>>
}

export function loadFixture(model: ModelId): Fixture {
	return JSON.parse(readFileSync(new URL(`../fixtures/fa${model}.json`, import.meta.url), 'utf8')) as Fixture
}

export function enumerationOf(fixture: Fixture, path: string): string | undefined {
	const index = fixture.parameters[path]?.enumeration
	return index === undefined ? undefined : fixture.enumerations[index]
}

/** True when `path` sits under a block the unit reported offline (an option it doesn't have fitted). */
export function isUnfitted(fixture: Fixture, path: string): boolean {
	return Object.entries(fixture.nodes).some(([node, { isOnline }]) => isOnline === false && path.startsWith(`${node}/`))
}

type TreeNode = Model.NumberedTreeNodeImpl<Model.EmberElement>

// emberplus-connection 0.3.x EmberServer internals the helper hooks into.
interface ServerInternals {
	_server: { server: { address(): { port: number } }; on(event: 'connection', listener: () => void): void }
	_clients: Set<{ socket?: { destroy(): void } }>
	_handleIncoming(incoming: { value: Record<string, Model.TreeElement<Model.EmberElement>> }, client: unknown): void
}

export interface FixtureServer {
	port: number
	/** Every value a client wrote, in order. */
	readonly writes: { path: string; value: Model.Parameter['value'] }[]
	/** Whether the "unit" applies a write; refusing echoes the old value back, as the units do. */
	applies: (path: string, value: Model.Parameter['value']) => boolean
	/** Paths of requests that carried a parameter value along with a command. */
	readonly valuesWithCommands: string[]
	/** Client connections accepted so far. */
	connections: number
	/** Drops every connected client, as a network failure would; the server keeps listening. */
	dropClients(): void
	/** A change made on the unit itself (front panel, another controller, a mode switch). */
	change(path: string, update: Partial<Model.Parameter>): void
	close(): void
}

// Rebuilds the recorded tree in an Ember+ provider on a local port (0 picks a free one).
export async function serveFixture(fixture: Fixture, port: number): Promise<FixtureServer> {
	const roots: Record<number, TreeNode> = {}
	const byPath = new Map<string, TreeNode>()

	const node = (path: string, oid: string): TreeNode => {
		const existing = byPath.get(path)
		if (existing) return existing
		const segments = path.split('/')
		const numbers = oid.split('.').map(Number)
		const parent =
			segments.length > 1 ? node(segments.slice(0, -1).join('/'), numbers.slice(0, -1).join('.')) : undefined
		const recorded = fixture.nodes[path]
		const created = new Model.NumberedTreeNodeImpl<Model.EmberElement>(
			numbers[numbers.length - 1],
			new Model.EmberNodeImpl(
				segments[segments.length - 1],
				recorded?.description,
				parent === undefined,
				recorded?.isOnline,
			),
			undefined,
			parent,
		)
		if (parent) parent.children = { ...parent.children, [created.number]: created }
		else roots[created.number] = created
		byPath.set(path, created)
		return created
	}

	for (const [path, recorded] of Object.entries(fixture.nodes)) node(path, recorded.oid)
	for (const [path, p] of Object.entries(fixture.parameters)) {
		const segments = path.split('/')
		const numbers = p.oid.split('.')
		const parent = node(segments.slice(0, -1).join('/'), numbers.slice(0, -1).join('.'))
		const parameter = new Model.NumberedTreeNodeImpl<Model.EmberElement>(
			Number(numbers[numbers.length - 1]),
			new Model.ParameterImpl(
				Model.ParameterType[p.type ?? 'Integer'],
				segments[segments.length - 1],
				undefined,
				p.value,
				p.maximum,
				p.minimum,
				p.access === undefined ? undefined : Model.ParameterAccess[p.access],
				p.format,
				p.enumeration === undefined ? undefined : fixture.enumerations[p.enumeration],
				p.factor,
				p.isOnline,
			),
			undefined,
			parent,
		)
		parent.children = { ...parent.children, [parameter.number]: parameter }
		byPath.set(path, parameter)
	}

	const server = new EmberServer(port, '127.0.0.1')
	server.on('error', () => {})
	server.on('clientError', () => {})
	const internals = server as unknown as ServerInternals
	const parameterAt = (path: string): Model.NumberedTreeNode<Model.Parameter> => {
		const found = byPath.get(path)
		if (found?.contents.type !== Model.ElementType.Parameter) throw new Error(`No parameter at ${path}`)
		return found as Model.NumberedTreeNode<Model.Parameter>
	}
	const pathOf = new Map([...byPath].map(([path, element]) => [element, path]))

	const handle: FixtureServer = {
		port: 0,
		writes: [],
		valuesWithCommands: [],
		connections: 0,
		dropClients: () => {
			for (const client of internals._clients) client.socket?.destroy()
		},
		applies: () => true,
		change: (path, update) => server.update(parameterAt(path), update),
		close: () => server.discard(),
	}
	server.onSetValue = async (parameter, value) => {
		const path = pathOf.get(parameter) ?? '?'
		handle.writes.push({ path, value })
		if (!handle.applies(path, value)) return false
		server.update(parameter, { value })
		return true
	}

	// The units take a value riding along with a command as a write, so record any that arrive.
	const handleIncoming = internals._handleIncoming.bind(server)
	internals._handleIncoming = (incoming, client) => {
		const inspect = (element: Model.TreeElement<Model.EmberElement>, path: string): void => {
			const children = Object.values(element.children ?? {})
			const isCommand = children.some((child) => child.contents.type === Model.ElementType.Command)
			if (isCommand && element.contents.type === Model.ElementType.Parameter && element.contents.value !== undefined) {
				handle.valuesWithCommands.push(path)
			}
			for (const child of children) inspect(child, `${path}.${child.number}`)
		}
		for (const element of Object.values(incoming.value)) {
			inspect(element, 'path' in element ? String(element.path) : String((element as TreeNode).number))
		}
		handleIncoming(incoming, client)
	}

	await server.init(roots)
	internals._server.on('connection', () => handle.connections++)
	handle.port = internals._server.server.address().port
	return handle
}
