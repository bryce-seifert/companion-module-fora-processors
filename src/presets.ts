import {
	combineRgb,
	type CompanionButtonStepActions,
	type CompanionOptionValues,
	type CompanionPresetDefinitions,
	type CompanionPresetFeedback,
} from '@companion-module/base'
import { isReadable, isWritable, type ControlSpec, type EnumChoice } from './definitions/controls.js'
import { CATEGORY } from './definitions/shared.js'
import {
	actionId,
	defaultOptions,
	expandChoices,
	feedbackId,
	optionsFromCombo,
	resolveId,
	specVariantFor,
	type LogicalControl,
	type SelectorCombo,
} from './logical-controls.js'
import type { ModuleInstance } from './main.js'
import { getModelSpec } from './models.js'

const BUTTON_TEXT = combineRgb(255, 255, 255)
const BUTTON_BG = combineRgb(0, 0, 0)
const STATUS_BG = combineRgb(40, 40, 40)

/** Preset feedbacks turn the background green when active; nothing else about the style changes. */
const ACTIVE_STYLE = { bgcolor: combineRgb(0, 170, 0) }

/**
 * Event Memory enums (event_load, event_save, startup_event, …) run to 100+ choices; a preset
 * per choice would swamp the category, so only the first 10 get buttons.
 */
const EVENT_PRESET_LIMIT = 10

/**
 * "Event 001" alone doesn't say what pressing the button does — prefix it with the action, keyed
 * by logical control key (these are all ungrouped, so key === definition id).
 */
const EVENT_ACTION_LABEL: Record<string, string> = {
	event_load: 'LOAD',
	event_save: 'SAVE',
	event_delete: 'DELETE',
	startup_event: 'STARTUP',
	startup_event_number: 'STARTUP',
	startup_event_type: 'STARTUP',
}

/**
 * Selector dims whose choice label alone doesn't say which dimension it's from ("A1", "A") get a
 * spelled-out prefix in Path & Routing context text ("PRU A1", "Lane A"); dims like `fs` whose
 * choice labels are already self-describing ("FS1") are left bare.
 */
const SELECTOR_CONTEXT_PREFIX: Record<string, string> = { pru: 'PRU', lane: 'Lane' }

/**
 * Selector dims that become a bare sub-header divider ("Lane A") within the Path & Routing
 * category, instead of folding into the category name itself.
 */
const PATH_ROUTING_HEADER_DIMS = new Set(['lane'])

/**
 * Device-instance dims that split presets into separate categories
 * ("Signal Processing - FS1", "Signal Processing - FS2").
 */
const PRESET_CATEGORY_DIMS = new Set(['fs'])

/**
 * Selector dimensions that are sibling *values* of the same parameter (Color, Component) rather
 * than device instances (PRU, Lane, Channel, ...). These are small and worth a preset trio each;
 * every other dimension collapses to its default choice.
 */
const PRESET_EXPAND_DIMS = new Set(['color', 'comp'])

// Presets are built from real choices, so an unresolved selection is a bug in the tables.
function presetTarget(logical: LogicalControl, options: CompanionOptionValues): string {
	const id = resolveId(logical, options)
	if (id === undefined) throw new Error(`No parameter for preset of "${logical.key}" (${JSON.stringify(options)})`)
	return id
}

const buttonStyle = (text: string, interactive: boolean) => ({
	text,
	size: 12 as const,
	color: BUTTON_TEXT,
	bgcolor: interactive ? BUTTON_BG : STATUS_BG,
	show_topbar: false as const,
})

const selectorContext = (combo: SelectorCombo): string =>
	combo
		.map((entry) =>
			SELECTOR_CONTEXT_PREFIX[entry.dim] ? `${SELECTOR_CONTEXT_PREFIX[entry.dim]} ${entry.label}` : entry.label,
		)
		.join(' - ')

/** One category slice of a logical control — either the bare category, or `${category} - FS1`. */
interface CategorySlice {
	readonly category: string
	readonly options: CompanionOptionValues
	readonly keySuffix: string
}

/**
 * Expand PRESET_CATEGORY_DIMS (FS) into separate preset categories. Controls without those dims
 * yield a single slice at the bare category with default selector options.
 */
function categorySlices(logical: LogicalControl): CategorySlice[] {
	const base = defaultOptions(logical)
	const categorySelectors = logical.selectors.filter((selector) => PRESET_CATEGORY_DIMS.has(selector.dim))
	if (categorySelectors.length === 0) {
		return [{ category: logical.category ?? '', options: base, keySuffix: '' }]
	}

	return expandChoices(categorySelectors).map((combo) => {
		const context = selectorContext(combo)
		return {
			category: `${logical.category} - ${context}`,
			options: { ...base, ...optionsFromCombo(combo) },
			keySuffix: `_${combo.map((entry) => entry.id).join('_')}`,
		}
	})
}

/** A text-only preset that titles the group of buttons following it in the category. */
function addDivider(presets: CompanionPresetDefinitions, key: string, category: string, name: string): void {
	presets[`${key}_label`] = {
		type: 'text',
		category,
		name,
		text: '',
	}
}

function pressSteps(
	logical: LogicalControl,
	options: CompanionOptionValues,
	interactive: boolean,
): CompanionButtonStepActions[] {
	if (!interactive) return []
	return [{ down: [{ actionId: actionId(logical), options }], up: [] }]
}

function activeFeedbacks(
	logical: LogicalControl,
	options: CompanionOptionValues,
	showsFeedback: boolean,
): CompanionPresetFeedback[] {
	if (!showsFeedback) return []
	return [{ feedbackId: feedbackId(logical), options, style: ACTIVE_STYLE }]
}

// Booleans that get a toggle per instance (every selector combo) rather than one for the default.
const PER_INSTANCE_BOOLEAN_KEYS = new Set(['aud_fade'])

function addPerInstanceBoolean(
	self: ModuleInstance,
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
): void {
	const category = logical.category ?? ''
	addDivider(presets, logical.key, category, logical.name)
	for (const combo of expandChoices(logical.selectors)) {
		const options = optionsFromCombo(combo)
		const context = selectorContext(combo)
		const key = `${logical.key}_${combo.map((entry) => entry.id).join('_')}`
		const valueRef = `$(${self.label}:${presetTarget(logical, options)})`
		presets[key] = {
			type: 'button',
			category,
			name: `${logical.name} ${context}`,
			style: buttonStyle(`${logical.name}\n${context}\n${valueRef}`, interactive),
			steps: pressSteps(logical, { ...options, mode: 'toggle' }, interactive),
			feedbacks: activeFeedbacks(logical, options, isReadable(logical.spec)),
		}
	}
}

function addBoolean(
	self: ModuleInstance,
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
): void {
	for (const slice of categorySlices(logical)) {
		const key = `${logical.key}${slice.keySuffix}`
		const valueRef = `$(${self.label}:${presetTarget(logical, slice.options)})`
		addDivider(presets, key, slice.category, logical.name)
		presets[key] = {
			type: 'button',
			category: slice.category,
			name: logical.name,
			style: buttonStyle(`${logical.name}\n${valueRef}`, interactive),
			steps: pressSteps(logical, { ...slice.options, mode: 'toggle' }, interactive),
			// Write-only controls never report a value back, so there's no feedback to light this with.
			feedbacks: activeFeedbacks(logical, slice.options, isReadable(logical.spec)),
		}
	}
}

function addEnumChoiceButton(
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
	showsFeedback: boolean,
	args: {
		presetKey: string
		category: string
		name: string
		buttonText: string
		options: CompanionOptionValues
	},
): void {
	presets[args.presetKey] = {
		type: 'button',
		category: args.category,
		name: args.name,
		style: buttonStyle(args.buttonText, interactive),
		steps: pressSteps(logical, args.options, interactive),
		feedbacks: activeFeedbacks(logical, args.options, showsFeedback),
	}
}

/**
 * Path & Routing enums (FS/PRU input-select) are grouped by an instance selector that would
 * otherwise silently default to a single fixed instance. Expand every instance into its own
 * preset set; dims in PATH_ROUTING_HEADER_DIMS (Lane) become in-category headers rather than
 * separate categories.
 */
function addPathRoutingEnum(
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
	showsFeedback: boolean,
	presetChoices: PresetChoices,
	choiceText: ChoiceText,
): void {
	const categorySelectors = logical.selectors.filter((selector) => !PATH_ROUTING_HEADER_DIMS.has(selector.dim))
	const headerSelectors = logical.selectors.filter((selector) => PATH_ROUTING_HEADER_DIMS.has(selector.dim))

	for (const categoryCombo of expandChoices(categorySelectors)) {
		const categoryContext = selectorContext(categoryCombo)
		const category = `${logical.category} - ${categoryContext}`
		const categoryOptions = optionsFromCombo(categoryCombo)

		for (const headerCombo of expandChoices(headerSelectors)) {
			const headerContext = selectorContext(headerCombo)
			const combo = [...categoryCombo, ...headerCombo]
			const comboKey = `${logical.key}_${combo.map((entry) => entry.id).join('_')}`
			const comboOptions = { ...categoryOptions, ...optionsFromCombo(headerCombo) }
			const buttonContext = headerContext || categoryContext

			addDivider(presets, comboKey, category, headerContext || `${logical.name} ${categoryContext}`)

			const target = presetTarget(logical, comboOptions)
			const variant = specVariantFor(logical, target)
			for (const choice of presetChoices(variant.spec)) {
				addEnumChoiceButton(presets, logical, interactive, showsFeedback, {
					presetKey: `${comboKey}_${choice.id}`,
					category,
					name: `${logical.name} ${categoryContext}${headerContext ? ` ${headerContext}` : ''}: ${choice.label}`,
					buttonText: `${buttonContext}\n${choiceText(target, choice)}`,
					options: { ...comboOptions, [variant.fieldId]: choice.id },
				})
			}
		}
	}
}

// The choices of one spec variant that get a preset button each.
type PresetChoices = (spec: ControlSpec) => readonly EnumChoice[]

// How a choice reads on the button of the preset targeting `variableId`.
type ChoiceText = (variableId: string, choice: EnumChoice) => string

// A slot the unit lets the user rename (FA-9600 LUT names) shows the variable carrying its name, so
// a button already placed follows a rename. Slots whose name isn't also a variable keep the label.
function choiceTextFor(self: ModuleInstance): ChoiceText {
	const variableByPath = new Map(self.definitions.map((def) => [def.path, def.id]))
	const refs = new Map<string, Map<number, string>>()
	for (const source of getModelSpec(self.config.model).choiceLabelSources) {
		for (const [choiceId, path] of source.labelPaths) {
			const labelVariable = variableByPath.get(path)
			if (labelVariable === undefined) continue
			for (const variableId of source.variableIds) {
				const byChoice = refs.get(variableId) ?? new Map<number, string>()
				byChoice.set(choiceId, `$(${self.label}:${labelVariable})`)
				refs.set(variableId, byChoice)
			}
		}
	}
	return (variableId, choice) => refs.get(variableId)?.get(choice.id) ?? choice.label
}

function addSimpleEnum(
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
	showsFeedback: boolean,
	presetChoices: PresetChoices,
	choiceText: ChoiceText,
): void {
	const actionLabel = EVENT_ACTION_LABEL[logical.key]

	for (const slice of categorySlices(logical)) {
		addDivider(presets, `${logical.key}${slice.keySuffix}`, slice.category, logical.name)

		// Each FS can offer its own choices (Video Input Loss Mode), in its own value field.
		const target = presetTarget(logical, slice.options)
		const variant = specVariantFor(logical, target)
		for (const choice of presetChoices(variant.spec)) {
			const options = { ...slice.options, [variant.fieldId]: choice.id }
			// Skip the prefix when the choice label already starts with it.
			const prefix = actionLabel && !choice.label.toUpperCase().startsWith(actionLabel) ? actionLabel : undefined
			addEnumChoiceButton(presets, logical, interactive, showsFeedback, {
				presetKey: `${logical.key}${slice.keySuffix}_${choice.id}`,
				category: slice.category,
				name: prefix ? `${prefix} ${choice.label}` : `${logical.name}: ${choice.label}`,
				// Event actions keep LOAD/SAVE as the label line; everything else uses the control name.
				buttonText: `${prefix ?? logical.name}\n${choiceText(target, choice)}`,
				options,
			})
		}
	}
}

function addEnum(
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
	choiceText: ChoiceText,
): void {
	if (logical.spec.kind !== 'enum') return

	const limit = logical.category === CATEGORY.EVENT_MEMORY ? EVENT_PRESET_LIMIT : undefined
	const presetChoices: PresetChoices = (spec) =>
		spec.kind === 'enum' ? spec.choices.filter((choice) => !choice.destructive).slice(0, limit) : []
	const showsFeedback = isReadable(logical.spec)
	const isPathRouting = logical.category === CATEGORY.PATH_ROUTING && logical.selectors.length > 0

	if (isPathRouting) {
		addPathRoutingEnum(presets, logical, interactive, showsFeedback, presetChoices, choiceText)
		return
	}

	addSimpleEnum(presets, logical, interactive, showsFeedback, presetChoices, choiceText)
}

/**
 * Writable numbers get +1/-1 nudge buttons flanking a status button showing the live value.
 * FS instances become separate categories; within each, PRESET_EXPAND_DIMS (color/comp) get a
 * trio each. Any other selector dimension stays at its default choice.
 */
function addNumber(
	self: ModuleInstance,
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
): void {
	const expandable = logical.selectors.filter((selector) => PRESET_EXPAND_DIMS.has(selector.dim))

	for (const slice of categorySlices(logical)) {
		addDivider(presets, `${logical.key}${slice.keySuffix}`, slice.category, logical.name)

		for (const combo of expandChoices(expandable)) {
			const options: CompanionOptionValues = { ...slice.options, ...optionsFromCombo(combo) }
			const variantKey = combo.length ? `_${combo.map((entry) => entry.id.replace(/-/g, '')).join('_')}` : ''
			const key = `${logical.key}${slice.keySuffix}${variantKey}`
			// logical.name carries a "(R/G/B)"-style listing of every sibling choice; drop it so the
			// per-choice preset names only the one value they actually target.
			const variantLabel = combo.map((entry) => entry.label).join('/')
			const name = combo.length ? `${logical.name.replace(/\s*\([^)]*\)\s*$/, '')} ${variantLabel}` : logical.name
			addNumberPreset(self, presets, logical, interactive, options, key, name, variantLabel, slice.category)
		}
	}
}

function addNumberPreset(
	self: ModuleInstance,
	presets: CompanionPresetDefinitions,
	logical: LogicalControl,
	interactive: boolean,
	options: CompanionOptionValues,
	key: string,
	name: string,
	variantLabel: string,
	category: string,
): void {
	const valueRef = `$(${self.label}:${presetTarget(logical, options)})`
	const unit = logical.spec.kind === 'number' && logical.spec.unit ? ` ${logical.spec.unit}` : ''

	const nudge = (suffix: string, mode: 'increase' | 'decrease', text: string): void => {
		const buttonText = `${text}\n${variantLabel || name}`
		presets[`${key}_${suffix}`] = {
			type: 'button',
			category,
			name: `${name} ${text}`,
			style: { ...buttonStyle(buttonText, true), size: '14' as const },
			steps: pressSteps(logical, { ...options, mode, value: 1 }, true),
			feedbacks: [],
		}
	}

	if (interactive) nudge('inc', 'increase', '+1')

	presets[`${key}_status`] = {
		type: 'button',
		category,
		name: `${name} Status`,
		style: buttonStyle(`${name}\n${valueRef}${unit}`, false),
		steps: [],
		feedbacks: [],
	}

	if (interactive) nudge('dec', 'decrease', '-1')
}

/**
 * Readable strings get a status-only button showing the live variable. Metadata labels are
 * filtered out before this runs; write-only strings have nothing to display.
 */
function addString(self: ModuleInstance, presets: CompanionPresetDefinitions, logical: LogicalControl): void {
	if (!isReadable(logical.spec)) return

	for (const slice of categorySlices(logical)) {
		const key = `${logical.key}${slice.keySuffix}`
		const valueRef = `$(${self.label}:${presetTarget(logical, slice.options)})`
		addDivider(presets, key, slice.category, logical.name)
		presets[`${key}_status`] = {
			type: 'button',
			category: slice.category,
			name: `${logical.name} Status`,
			style: buttonStyle(`${logical.name}\n${valueRef}`, false),
			steps: [],
			feedbacks: [],
		}
	}
}

/**
 * Writable controls get an interactive preset (action + feedback); read-only ones get a
 * status-only preset. Metadata free-text labels are skipped via CATEGORY.METADATA_LABELING.
 */
export function UpdatePresets(self: ModuleInstance): void {
	const presets: CompanionPresetDefinitions = {}
	const actionControls = new Map(self.actionControls.map((logical) => [logical.key, logical]))
	const choiceText = choiceTextFor(self)

	for (const listed of self.logicalControls) {
		if (listed.category === CATEGORY.METADATA_LABELING) continue
		const interactive = isWritable(listed.spec)
		// Writable controls take their action's instances, so no preset targets one the unit locks.
		const logical = interactive ? actionControls.get(listed.key) : listed
		if (!logical) continue

		switch (logical.spec.kind) {
			case 'boolean':
				if (PER_INSTANCE_BOOLEAN_KEYS.has(logical.key)) addPerInstanceBoolean(self, presets, logical, interactive)
				else addBoolean(self, presets, logical, interactive)
				break
			case 'enum':
				// addEnum manages its own divider(s) — Path & Routing / FS enums split into one per instance.
				addEnum(presets, logical, interactive, choiceText)
				break
			case 'number':
				addNumber(self, presets, logical, interactive)
				break
			case 'string':
				addString(self, presets, logical)
				break
		}
	}

	self.setPresetDefinitions(presets)
}
