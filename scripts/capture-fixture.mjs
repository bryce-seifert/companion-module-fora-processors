// Records what a unit serves into src/__tests__/fixtures/fa<model>.json, read-only: the module's own walk
// over every declared parameter and label path, then the part of the tree that walk loaded.
//
//   yarn build && node scripts/capture-fixture.mjs <1616|9600> <host>
//
// Re-run after changing the definitions or on new firmware, and review the diff: it is the record
// the offline tests check the tables against.
import { writeFileSync } from 'node:fs'
import { EmberClient, Model } from 'emberplus-connection'
import { getModelSpec, isTruncatedDirectory } from '../dist/models.js'
import { buildDefinitions, groupByParent, NO_DEVICE_FIT } from '../dist/state.js'
import { walkTree } from '../dist/walk.js'

const [model, host] = process.argv.slice(2)
if (!['1616', '9600'].includes(model) || !host) {
	throw new Error('usage: node scripts/capture-fixture.mjs <1616|9600> <host>')
}

// Paths not declared anywhere but read to document a quirk the tests pin down.
const PROBES = {
	// The colour-space preset labels mirror the user names, so the module labels presets from the manual.
	1616: [1, 2, 3].map((p) => `root/processor/video/color-processor/common/color-label/p-0${p}/name`),
	9600: [],
}

const spec = getModelSpec(model)
const definitions = buildDefinitions(model, NO_DEVICE_FIT)
const groups = new Map()
const add = (path) => {
	const segments = path.split('/')
	const leaf = segments.pop()
	const parent = segments.join('/')
	groups.set(parent, [...(groups.get(parent) ?? []), { leaf }])
}
for (const [parent, members] of groupByParent(definitions))
	groups.set(
		parent,
		members.map(({ leaf }) => ({ leaf })),
	)
for (const source of spec.choiceLabelSources) for (const path of source.labelPaths.values()) add(path)
for (const path of PROBES[model]) add(path)
if (spec.identity.kind === 'parameter') add(spec.identity.path)

const client = new EmberClient(host, spec.port, 2000)
client.on('error', () => {})
const connected = await client.connect()
if (connected instanceof Error) throw connected
await (
	await client.getDirectory(client.tree)
).response

let found = 0
let absent = 0
const stats = await walkTree(
	client,
	groups,
	{
		concurrency: 64,
		maxAttempts: 5,
		dirFieldMask: (path) => (isTruncatedDirectory(spec, path) ? 'CONNECTIONS' : undefined),
		requestDeadlineMs: 4000,
	},
	{
		onParameter: () => found++,
		onAbsent: () => absent++,
		isCancelled: () => false,
		log: () => {},
	},
)
if (stats.failed > 0) throw new Error(`${stats.failed} directories failed to load; re-run`)

// Enumerations are long and shared by every instance of a parameter, so they are stored once.
const enumerations = []
const enumIndex = new Map()
const ACCESS = Object.fromEntries(Object.entries(Model.ParameterAccess).map(([k, v]) => [v, k]))
const PARAMETER_TYPE = Object.fromEntries(Object.entries(Model.ParameterType).map(([k, v]) => [v, k]))

// Only what the module asks for is kept: the nodes on the way to each wanted path, and the wanted
// parameters themselves. `oid` is the numeric path, so a test server can rebuild the same tree.
const wanted = new Set([...groups].flatMap(([parent, members]) => members.map(({ leaf }) => `${parent}/${leaf}`)))
const onTheWay = new Set(
	[...groups.keys()].flatMap((parent) => parent.split('/').map((_s, i, all) => all.slice(0, i + 1).join('/'))),
)
const nodes = {}
const parameters = {}

function visit(element, path, oid) {
	const { contents } = element
	if (contents.type === Model.ElementType.Parameter) {
		if (!wanted.has(path)) return
		const out = { oid }
		if (contents.value !== undefined) out.value = contents.value
		if (contents.parameterType !== undefined) out.type = PARAMETER_TYPE[contents.parameterType]
		if (contents.access !== undefined) out.access = ACCESS[contents.access]
		for (const key of ['minimum', 'maximum', 'factor', 'format', 'isOnline']) {
			if (contents[key] !== undefined) out[key] = contents[key]
		}
		if (contents.enumeration !== undefined) {
			if (!enumIndex.has(contents.enumeration)) {
				enumIndex.set(contents.enumeration, enumerations.length)
				enumerations.push(contents.enumeration)
			}
			out.enumeration = enumIndex.get(contents.enumeration)
		}
		parameters[path] = out
		return
	}
	if (!onTheWay.has(path)) return
	const before = Object.keys(parameters).length
	for (const child of Object.values(element.children ?? {})) {
		visit(child, `${path}/${child.contents.identifier}`, `${oid}.${child.number}`)
	}
	// A node's number is already in the oid of every parameter below it. Keep only what isn't:
	// the roots (the FA-1616 names itself in a root description), unfitted blocks, and empty ones.
	const isRoot = !path.includes('/')
	const empty = Object.keys(parameters).length === before
	if (!isRoot && !empty && contents.isOnline !== false) return
	const out = { oid }
	if (isRoot && contents.description !== undefined) out.description = contents.description
	if (contents.isOnline !== undefined) out.isOnline = contents.isOnline
	nodes[path] = out
}
for (const top of Object.values(client.tree)) visit(top, top.contents.identifier, String(top.number))

const sorted = (record) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))
// One entry per line, so a re-capture diffs by path.
const lines = (record) =>
	Object.entries(record)
		.map(([key, value]) => `\t\t${JSON.stringify(key)}: ${JSON.stringify(value)}`)
		.join(',\n')
const json = [
	'{',
	`\t"model": ${JSON.stringify(model)},`,
	`\t"deviceId": ${JSON.stringify(spec.deviceId)},`,
	`\t"capturedAt": ${JSON.stringify(new Date().toISOString().slice(0, 10))},`,
	`\t"enumerations": [\n${enumerations.map((e) => `\t\t${JSON.stringify(e)}`).join(',\n')}\n\t],`,
	`\t"nodes": {\n${lines(sorted(nodes))}\n\t},`,
	`\t"parameters": {\n${lines(sorted(parameters))}\n\t}`,
	'}',
	'',
].join('\n')
const file = new URL(`../src/__tests__/fixtures/fa${model}.json`, import.meta.url)
writeFileSync(file, json)
console.log(
	`FA-${model}: ${found} found, ${absent} absent, ${Object.keys(nodes).length} nodes, ${enumerations.length} enumerations -> ${file.pathname}`,
)
console.log(JSON.stringify(stats))

await client.disconnect()
// The socket's own reconnect timer would otherwise keep the process alive.
// eslint-disable-next-line n/no-process-exit
process.exit(0)
