/** Published packages deliberately carry this small contract locally; BFF validates again. */
import { z } from 'zod'

const app = z
	.object({
		appId: z
			.string()
			.uuid()
			.describe('Pay application UUID from list_pay_apps, including for apps linked to a project.'),
	})
	.strict()
const sku = z
	.string()
	.regex(/^[a-z0-9][a-z0-9_-]{1,39}$/)
	.describe('Stable ID within this application. An existing SKU updates that offer.')
// Free days per installation; null is no trial (PAY_TRIAL_MAX_DAYS in shared-types).
const trialDays = z
	.number()
	.int()
	.min(0)
	.max(365)
	.nullable()
	.describe(
		'Days of free access per installation, starting at its first license check. A null value disables the trial.',
	)
const publicUrl = z
	.string()
	.trim()
	.max(2048)
	.url()
	.refine((value) => {
		const url = new URL(value)
		return url.protocol === 'https:' && !url.username && !url.password
	}, 'Use an HTTPS URL without credentials')
export const paySchemas = {
	listPayApps: z
		.object({
			includeArchived: z
				.boolean()
				.optional()
				.describe('Whether the results include archived Pay applications.'),
			cursor: z
				.string()
				.uuid()
				.optional()
				.describe('nextCursor from the preceding response. Defaults to the first page.'),
			limit: z
				.number()
				.int()
				.min(1)
				.max(100)
				.optional()
				.describe('Maximum number of records to return on this page.'),
		})
		.strict(),
	createPayApp: z
		.object({
			name: z.string().trim().min(1).max(120).describe('Display name of the new Pay application.'),
			linkedProjectId: z
				.string()
				.uuid()
				.optional()
				.describe('UUID of the development project to link. By default the application is independent.'),
			trialDays: trialDays.optional(),
		})
		.strict(),
	getPayApp: app,
	getPayReadiness: app,
	getPayPaymentEvidence: app,
	linkPayApp: app.extend({
		projectId: z.string().uuid().describe('UUID of the development project to link.'),
	}),
	unlinkPayApp: app,
	archivePayApp: app,
	exportPayData: app.extend({
		resource: z
			.enum(['offers', 'payments', 'subscriptions', 'entitlements', 'customers'])
			.describe('Which set of Pay records to export for this application.'),
		cursor: z
			.string()
			.uuid()
			.optional()
			.describe('nextCursor from the preceding response. Defaults to the first page.'),
		limit: z
			.number()
			.int()
			.min(1)
			.max(500)
			.optional()
			.describe('Maximum number of records to return on this page.'),
	}),
	getPaySeller: app,
	connectPaySeller: app.extend({
		provider: z
			.literal('stripe')
			.default('stripe')
			.describe('Payment provider to connect. Currently only Stripe is supported.'),
		// Standard only: the BFF refuses new Express accounts (platform would be liable for them).
		accountKind: z
			.literal('standard')
			.default('standard')
			.describe('Stripe account type for this connection, currently standard.'),
	}),
	refreshPaySeller: app,
	setPaySellerProfile: app.extend({
		profile: z
			.object({
				displayName: z.string().trim().min(1).max(160),
				supportUrl: z.union([publicUrl, z.string().trim().email().max(254)]),
				termsUrl: publicUrl.nullable(),
			})
			.strict()
			.describe('Public seller details, including the display name, support contact and terms URL.'),
	}),
	// No defaults: an omitted field keeps the stored offer's value, so a default here would overwrite it.
	upsertPayOffer: app.extend({
		sku,
		kind: z
			.enum(['one_time', 'subscription', 'lifetime'])
			.optional()
			.describe('Type of offer. A subscription also needs a billing interval.'),
		interval: z
			.enum(['month', 'year'])
			.nullable()
			.optional()
			.describe(
				'Billing period for a subscription, month or year. Other offer types have no billing interval.',
			),
		amountMinor: z
			.number()
			.int()
			.min(199)
			.max(100_000_00)
			.optional()
			.describe('Price in minor currency units. For example, 499 means $4.99 when currency is usd.'),
		currency: z
			.enum(['usd', 'eur', 'gbp'])
			.optional()
			.describe('Lowercase currency code for amountMinor, such as usd or eur.'),
		title: z.string().trim().min(1).max(80).optional().describe('Offer title buyers see on the paywall.'),
		description: z
			.string()
			.trim()
			.max(500)
			.nullable()
			.optional()
			.describe('Text shown to buyers. A null value clears it. An absent field preserves the existing text.'),
		features: z
			.array(z.string().trim().min(1).max(60))
			.max(20)
			.optional()
			.describe('Entitlement keys the SDK checks for this offer, shared across all languages.'),
		sortOrder: z
			.number()
			.int()
			.min(0)
			.max(1000)
			.optional()
			.describe('Position on the paywall. Lower values appear first.'),
	}),
	archivePayOffer: app.extend({ sku }),
	getPayOfferTranslations: app,
	setPayOfferTranslations: app.extend({
		locale: z.string().max(35).describe('Target language code for the offer translations.'),
		translations: z
			.record(z.string().max(120), z.string().max(500))
			.describe(
				'Offer text keyed by <sku>/<field> from get_pay_offer_translations. An empty string removes a translation.',
			),
		sources: z
			.record(z.string().max(120), z.string().max(500))
			.optional()
			.describe('Original text keyed by offer field. Saving fails if the original has changed.'),
		view: z
			.enum(['saved_locale', 'all_locales'])
			.default('saved_locale')
			.describe('Return translations for the saved language only or for all languages.'),
	}),
	setPayEnabled: app.extend({
		enabled: z.boolean().describe('Whether new payments are enabled, subject to checkout readiness checks.'),
	}),
	setPayTrial: app.extend({ trialDays }),
	rotatePayKey: app,
} as const
export type PayMethod = keyof typeof paySchemas
export type PayBff = { [M in PayMethod]: (input: z.infer<(typeof paySchemas)[M]>) => Promise<unknown> }
export const PAY_OPERATIONS = [
	[
		'listPayApps',
		'list_pay_apps',
		'list',
		'payApp.list',
		false,
		'List your independent Pay applications. No development project required. Paginated: nextCursor is set while more results exist.',
	],
	[
		'createPayApp',
		'create_pay_app',
		'create',
		'payApp.create',
		true,
		'Create an independent Pay application; linking a development project is optional. `trialDays` (0–365, optional) sets a free trial at once, since a new application has no buyers yet; set_pay_trial changes it later. Not idempotent: each call creates a new application, including a call repeated after a timeout.',
	],
	[
		'getPayApp',
		'get_pay_app',
		'get',
		'payApp.get',
		false,
		'Read your Pay application, its optional project link and its free trial (`trialDays`, null when there is none).',
	],
	[
		'getPayReadiness',
		'get_pay_readiness',
		'readiness',
		'payApp.readiness',
		false,
		"Check current checkout and launch prerequisites. A passing checkout check does not prove a live external purchase or SDK publication. `warnings` are non-blocking (`ready` ignores them): offer_translations lists offer text not yet translated into the project's languages, with counts per language and fixWith (get_pay_offer_translations → set_pay_offer_translations).",
	],
	[
		'getPayPaymentEvidence',
		'get_pay_payment_evidence',
		'payment-evidence',
		'payApp.paymentEvidence',
		false,
		"Read what Extenshi's own payment ledger proves about this application's payment path, per mode: checkout completed, license issued, an installation received the signed license, restored on a second installation, refund revoked. Derived from provider-signed webhooks, not from any report; opaque IDs and timestamps only, no buyer data. Only a live-mode purchase can satisfy a release's payment requirement; test-mode purchases are listed without satisfying it.",
	],
	[
		'linkPayApp',
		'link_pay_app',
		'link',
		'payApp.link',
		true,
		'Link your Pay application to your development project. Existing purchases remain attached to the Pay application.',
	],
	[
		'unlinkPayApp',
		'unlink_pay_app',
		'unlink',
		'payApp.unlink',
		true,
		'Remove the optional development-project link without deleting Pay data.',
	],
	[
		'archivePayApp',
		'archive_pay_app',
		'archive',
		'payApp.archive',
		true,
		'Archive your application and stop new checkout. Payment records and existing entitlements are preserved.',
	],
	[
		'exportPayData',
		'export_pay_data',
		'export',
		'payApp.export',
		false,
		'Export one page of one resource (offers, payments, subscriptions, entitlements or customers). nextCursor is null on the last page. Offer rows include sortOrder, their position on the paywall (lower shows first). The output contains sensitive customer and payment data.',
	],
	[
		'getPaySeller',
		'get_pay_seller',
		'seller',
		'paySeller.get',
		false,
		'Read seller connection, public profile, offers (terms, sortOrder, active and sync state), the publishable SDK key and the public entitlement verification key. Those two keys are the ones meant to be embedded in extension code; secret keys are not part of the response. Agreement signing and KYC take place in the browser.',
	],
	[
		'connectPaySeller',
		'connect_pay_seller',
		'connect',
		'paySeller.connect',
		true,
		'Start Stripe Connect onboarding and return a browser action URL. KYC and legal acceptance are completed by the author at that URL; this tool does not perform them.',
	],
	[
		'refreshPaySeller',
		'refresh_pay_seller',
		'refresh',
		'paySeller.refreshStatus',
		true,
		'Refresh current payment-provider onboarding status. This does not complete KYC or accept agreements.',
	],
	[
		'setPaySellerProfile',
		'set_pay_seller_profile',
		'profile',
		'paySeller.setPublicProfile',
		true,
		'Save the public seller profile: display name, support URL or email, and terms URL. The values are stored as provided and are publicly visible.',
	],
	[
		'upsertPayOffer',
		'upsert_pay_offer',
		'offer-upsert',
		'paySeller.upsertOffer',
		true,
		'Create or update an offer keyed by a stable SKU. On an existing offer every omitted field keeps its stored value: to change only the title or description, send appId, sku and the new text, and the price, features and paywall order (sortOrder) stay as they are; `description: null` clears the description. A new SKU needs kind, amountMinor, currency and title (and interval for a subscription), with sortOrder 0 when omitted (lower shows first). An archived SKU needs the same, since saving it puts it back on sale. Price is in minor currency units. Subscriptions keep the given billing interval; one-time and lifetime offers store no interval. Price and features are stored as provided. `features` are entitlement keys (e.g. `full`): the SDK checks them with hasFeature and extensions match offers by them, so they stay untranslated; localized paywall bullets come from the extension, via showPaywall({ features }) with text from its _locales. `followUps` names the translations a changed title or description left missing or outdated (set_pay_offer_translations).',
	],
	[
		'archivePayOffer',
		'archive_pay_offer',
		'offer-archive',
		'paySeller.archiveOffer',
		true,
		'Stop offering a SKU for new checkout; historical purchases are preserved.',
	],
	[
		'getPayOfferTranslations',
		'get_pay_offer_translations',
		'offer-translations',
		'paySeller.getOfferTranslations',
		false,
		"Read the translatable text of the application's active offers (title, description) keyed `<sku>/<field>`, with the project's languages and each language's translated, missing and outdated fields. Feature keys are entitlement keys, listed under `notTranslated` and not counted as missing. The paywall shows an offer in the buyer's browser language when the project ships it; the SDK's own buttons and labels are already translated. get_project_state `localization` summarizes this with every other translated surface.",
	],
	[
		'setPayOfferTranslations',
		'set_pay_offer_translations',
		'offer-translate',
		'paySeller.setOfferTranslations',
		true,
		"Save one language of the offers' translations: `translations` maps `<sku>/<field>` keys from get_pay_offer_translations to text; `sources` (optional) carries the original each was translated from, and a save whose original has changed since is refused. An empty string removes a translation; a `<sku>/feature:<n>` key is refused (TRANSLATIONS_INVALID: features are entitlement keys). Prices, SKUs, plans and feature keys are not changed. Answers with the saved language's translations and every language's status (`view: 'saved_locale'`, the default); `view: 'all_locales'` returns every language's translations, as get_pay_offer_translations does.",
	],
	[
		'setPayEnabled',
		'set_pay_enabled',
		'enable',
		'paySeller.setEnabled',
		true,
		'Enable or disable new payments for the application; requires a connected payment provider. Enabling re-reads the seller status from the provider (charges and payouts). It does not verify the public profile, agreement or offer sync: buyers can check out only when every readiness check reported by get_pay_readiness passes. Enabling is a live commerce change.',
	],
	[
		'setPayTrial',
		'set_pay_trial',
		'trial',
		'payApp.setTrial',
		true,
		"Set the application's free trial: `trialDays` (0–365) free days for every installation, counted on Extenshi's server from the first time the SDK reads that installation's license; null turns the trial off. One clock per installation per application, so switching offers does not restart it, and an installation restored through purchase recovery keeps the earliest start. The end is derived from the stored start, so a new length also moves trials already running. The SDK reads it with getTrial() and the trial:ending / trial:ended events; the extension does not store a start date itself.",
	],
	[
		'rotatePayKey',
		'rotate_pay_key',
		'rotate-key',
		'paySeller.rotatePublishableKey',
		true,
		'Generate a new publishable SDK key. Not idempotent: each call issues another key. Prior keys remain accepted for installed extension builds; this does not revoke any secret.',
	],
] as const

/** The legacy seller API uses projectId as the payment namespace. Never substitute a linked project ID. */
export function payWireInput(method: PayMethod, input: Record<string, unknown>): Record<string, unknown> {
	if (!PAY_OPERATIONS.find(([key]) => key === method)?.[3].startsWith('paySeller.')) return input
	const { appId, ...rest } = input
	return { ...rest, projectId: appId }
}
