import { z } from 'zod'

export const projectIdParam = z.string().uuid().describe('Project UUID from list_my_projects.')
export const dryRunParam = z
	.boolean()
	.optional()
	.describe('When true, returns a preview without saving changes.')
export const confirmPrivacyChangeParam = z
	.boolean()
	.optional()
	.describe('Acknowledges the privacy policy needs to cover email collection when enabling askContact.')
export const responsesSince = z
	.string()
	.datetime()
	.optional()
	.describe('Include responses from this ISO 8601 timestamp.')
export const responsesUntil = z
	.string()
	.datetime()
	.optional()
	.describe('Upper bound for response timestamps, in ISO 8601.')
export const previewLocale = z.string().max(35).optional().describe('Language code for the form preview.')
