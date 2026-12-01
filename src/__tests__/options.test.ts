import type { CompanionActionDefinitions, CompanionActionEvent, CompanionOptionValues } from '@companion-module/base'
import { describe, expect, it, vi } from 'vitest'
import { UpdateActions } from '../actions.js'
import { parseEnumeration, type EnumChoice } from '../definitions/controls.js'
import { controlKey } from '../definitions/shared.js'
import {
	actionId,
	buildLogicalControls,
	expandChoices,
	optionsFromCombo,
	resolveId,
	specVariantFor,
	type LogicalControl,
} from '../logical-controls.js'
import type { ModuleInstance } from '../main.js'
import { MODELS, type ModelId } from '../models.js'
import { enumValueFields } from '../option-fields.js'
import { buildDefinitions, NO_DEVICE_FIT, type VariableDefinition } from '../state.js'
import { enumerationOf, loadFixture } from './helpers/fixture.js'

// An action's options are independent dropdowns plus one value field per spec, shown or hidden by
// expression. These check the selection a user can make is the parameter the action then sends to.

// Evaluates the isVisibleExpression subset the module generates: `$(options:dim) == 'value'`,
// `true`, `&&`, `||` and parentheses.
function isVisible(expression: string | undefined, options: CompanionOptionValues): boolean {
	if (expression === undefined) return true
	const tokens = expression.match(/\$\(options:\w+\) == '[^']*'|true|&&|\|\||\(|\)/g) ?? []
	let index = 0
	const primary = (): boolean => {
		const token = tokens[index++]
		if (token === '(') {
			const value = or()
			index++ // ')'
			return value
		}
		if (token === 'true') return true
		const [, dim, value] = /\$\(options:(\w+)\) == '([^']*)'/.exec(token) ?? []
		return String(options[dim]) === value
	}
	const and = (): boolean => {
		let value = primary()
		while (tokens[index] === '&&') {
			index++
			value = primary() && value
		}
		return value
	}
	const or = (): boolean => {
		let value = and()
		while (tokens[index] === '||') {
			index++
			value = and() || value
		}
		return value
	}
	return or()
}

const selectionOf = (def: VariableDefinition): CompanionOptionValues =>
	Object.fromEntries((def.group?.selectors ?? []).map((selector) => [selector.dim, selector.value]))

// Definitions as they stand once connected: controls whose choices follow the unit take the captured ones.
function connectedSetup(model: ModelId) {
	const fixture = loadFixture(model)
	const perInstanceKeys = new Set(MODELS[model].perInstanceValueControls)
	const perInstance = new Map<string, readonly EnumChoice[]>()
	for (const def of buildDefinitions(model, NO_DEVICE_FIT)) {
		const enumeration = enumerationOf(fixture, def.path)
		if (perInstanceKeys.has(controlKey(def)) && enumeration !== undefined) {
			perInstance.set(def.id, parseEnumeration(enumeration))
		}
	}
	const definitions = buildDefinitions(model, { ...NO_DEVICE_FIT, perInstance })
	const logicals = buildLogicalControls(definitions, perInstanceKeys)
	return { definitions, logicals, byKey: new Map(logicals.map((logical) => [logical.key, logical])) }
}

describe.each(['1616', '9600'] as const)('FA-%s action options', (model: ModelId) => {
	const { definitions, logicals, byKey } = connectedSetup(model)

	it('names a parameter for every combination of selector dropdowns', () => {
		const unresolved = logicals.flatMap((logical) =>
			expandChoices(logical.selectors)
				.map(optionsFromCombo)
				.filter((options) => resolveId(logical, options) === undefined)
				.map((options) => `${logical.key} ${JSON.stringify(options)}`),
		)
		expect(unresolved).toEqual([])
	})

	it('resolves each parameter’s own selection back to it', () => {
		for (const def of definitions) {
			expect(resolveId(byKey.get(controlKey(def)) as LogicalControl, selectionOf(def))).toBe(def.id)
		}
	})

	it('shows one value field per selection: the one the action sends, with that parameter’s choices', () => {
		for (const def of definitions) {
			const logical = byKey.get(controlKey(def)) as LogicalControl
			if (logical.spec.kind !== 'enum' || def.control.kind !== 'enum') continue
			const options = selectionOf(def)
			const visible = enumValueFields(logical).filter((field) => isVisible(field.isVisibleExpression, options))
			expect(
				visible.map((field) => field.id),
				def.id,
			).toEqual([specVariantFor(logical, def.id).fieldId])
			expect(
				visible[0].choices.map((choice) => choice.id),
				def.id,
			).toEqual(def.control.choices.map((choice) => choice.id))
		}
	})
})

describe('firing an enum action', () => {
	function fire(model: ModelId, key: string, selection: CompanionOptionValues) {
		const { logicals, byKey } = connectedSetup(model)
		const logical = byKey.get(key) as LogicalControl
		const api = { setEnum: vi.fn(async () => {}) }
		const log = vi.fn()
		let actions: CompanionActionDefinitions = {}
		const self = {
			actionControls: logicals,
			api,
			log,
			setActionDefinitions: (defined: CompanionActionDefinitions) => (actions = defined),
		}
		UpdateActions(self as unknown as ModuleInstance)

		// Companion keeps the values of hidden fields, so give every field a distinct last choice.
		const options: CompanionOptionValues = { ...selection }
		for (const field of enumValueFields(logical)) options[field.id] = field.choices.at(-1)?.id
		void actions[actionId(logical)]?.callback({ options } as unknown as CompanionActionEvent, {} as never)
		return { api, log, options, logical }
	}

	it('FA-1616 Video Input Select sends the field for the selected PRU block', () => {
		const { api, options, logical } = fire('1616', 'input_select', { pru: '201', lane: 'a' })
		const blockC = buildDefinitions('1616', NO_DEVICE_FIT).find((def) => def.id === 'input_select_pruc1_lanea')
		const field = logical.specVariants.find((variant) => variant.spec === blockC?.control)?.fieldId ?? ''
		expect(logical.specVariants.length).toBe(3)
		expect(api.setEnum).toHaveBeenCalledWith('input_select_pruc1_lanea', options[field])
	})

	it('FA-9600 Video Input Loss Mode sends FS2’s own choice', () => {
		const { api } = fire('9600', 'loss_mode', { fs: 'fs2' })
		expect(api.setEnum).toHaveBeenCalledWith('fs2_loss_mode', 9)
	})

	it('warns and sends nothing when the selection names no parameter', () => {
		const { api, log } = fire('9600', 'loss_mode', { fs: 'fs3' })
		expect(api.setEnum).not.toHaveBeenCalled()
		expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('no such parameter'))
	})
})
