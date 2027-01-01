import { env } from '$env/dynamic/private';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
	createMcpHandler,
	hostHeaderValidationResponse,
	localhostAllowedHostnames,
	localhostAllowedOrigins,
	McpServer,
	originValidationResponse
} from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { getWorkItemContext } from '$lib/server/repositories/workItemContextRepository';
import {
	addWorkItem,
	addWorkItemDocument,
	getChildWorkItems,
	getWorkItemById,
	getWorkItemDocumentById,
	updateWorkItem,
	updateWorkItemDocument,
	workItemExists
} from '$lib/server/repositories/workItemRepository';
import { generateDocumentSummary } from '$lib/server/ai';
import { getClientName } from '$lib/server/repositories/clientRepository';
import { workItemStatuses, workItemTypes } from '$lib/server/utils';
import type { RequestHandler } from './$types';

const typeNames = Object.keys(workItemTypes);

const typeRules = Object.entries(workItemTypes)
	.map(([type, { parentTypes, customFields }]) => {
		const parents = parentTypes.map((p) => (p === '_CLIENT_' ? 'top level' : p)).join('/');
		const fields = customFields
			.map((f) => {
				const values = f.values ? `: ${f.values.join('|')}` : '';
				return `${f.name} (${f.type}${values}${f.required ? ', required' : ''})`;
			})
			.join(', ');
		return `${type} under ${parents}${fields ? `, custom fields ${fields}` : ''}`;
	})
	.join('; ');

const customFieldsSchema = z
	.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
	.optional();

/** Applies custom field changes to `current`; a null value clears a field. */
function applyCustomFields(
	type: string,
	current: Record<string, unknown>,
	changes: Record<string, string | number | boolean | null>
): { fields: Record<string, unknown> } | { error: string } {
	const definitions = workItemTypes[type].customFields;
	const fields = { ...current };
	for (const [key, value] of Object.entries(changes)) {
		const definition = definitions.find((field) => field.name === key);
		if (!definition) return { error: `${key} is not a custom field on ${type}.` };
		if (value === null) {
			if (definition.required) return { error: `${key} is required on ${type}.` };
			delete fields[key];
			continue;
		}
		if (definition.type === 'number' ? typeof value !== 'number' : typeof value !== 'string') {
			return { error: `${key} must be a ${definition.type}.` };
		}
		if (definition.values && !definition.values.includes(value as never)) {
			return { error: `${key} must be one of: ${definition.values.join(', ')}.` };
		}
		fields[key] = value;
	}
	for (const field of definitions) {
		if (field.required && (fields[field.name] === undefined || fields[field.name] === '')) {
			return { error: `${field.name} is required on ${type}.` };
		}
	}
	return { fields };
}

const handler = createMcpHandler(() => {
	const server = new McpServer({ name: 'cleareye-work-app', version: '1.0.0' });
	server.registerTool(
		'get_work_item_context',
		{
			description:
				'Read a work item by ID, including its ancestors, descendants, documents, change history, and time entries.',
			inputSchema: z.object({ workItemId: z.number().int().positive() }),
			annotations: { readOnlyHint: true }
		},
		async ({ workItemId }) => {
			const context = await getWorkItemContext(workItemId);
			if (!context) {
				return {
					isError: true,
					content: [{ type: 'text', text: `Work item ${workItemId} not found.` }]
				};
			}
			return { content: [{ type: 'text', text: JSON.stringify(context) }] };
		}
	);
	server.registerTool(
		'add_work_item',
		{
			description: `Create a work item in NEW status. Give parentId for a child item (the client is taken from the parent), or clientId for a top-level item. Allowed parents and custom fields by type: ${typeRules}.`,
			inputSchema: z.strictObject({
				type: z.enum(typeNames),
				parentId: z.number().int().positive().optional(),
				clientId: z.number().int().positive().optional(),
				name: z.string().trim().min(1).max(200),
				description: z.string().max(200_000).optional(),
				customFields: customFieldsSchema
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
		},
		async ({ type, parentId, clientId, name, description, customFields }) => {
			const error = (message: string) => ({
				isError: true,
				content: [{ type: 'text' as const, text: message }]
			});
			const { parentTypes } = workItemTypes[type];
			let client: { clientId: number; clientName: string };
			if (parentId !== undefined) {
				if (!(await workItemExists(parentId))) {
					return error(`Parent work item ${parentId} not found.`);
				}
				const parent = await getWorkItemById(parentId);
				if (!parentTypes.includes(parent.type)) {
					return error(`${type} cannot be created under a ${parent.type}.`);
				}
				if (clientId !== undefined && clientId !== parent.clientId) {
					return error('Parent and child must belong to the same client.');
				}
				client = { clientId: parent.clientId, clientName: parent.clientName };
			} else {
				if (!parentTypes.includes('_CLIENT_')) {
					return error(`${type} requires a parent work item.`);
				}
				if (clientId === undefined) return error('Provide parentId or clientId.');
				try {
					client = { clientId, clientName: await getClientName(clientId) };
				} catch {
					return error(`Client ${clientId} not found.`);
				}
			}
			const applied = applyCustomFields(type, {}, customFields ?? {});
			if ('error' in applied) return error(applied.error);

			const workItemId = await addWorkItem({
				name,
				description,
				type,
				status: 'NEW',
				...client,
				parentId,
				customFields: applied.fields
			});
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							workItemId,
							type,
							status: 'NEW',
							clientId: client.clientId,
							parentId: parentId ?? null,
							customFields: applied.fields,
							url: `/work-items/${workItemId}`
						})
					}
				]
			};
		}
	);
	server.registerTool(
		'update_work_item',
		{
			description:
				'Update a work item’s status, type, client, parent, or custom fields (including a FEATURE’s roadmap). Name and description cannot be changed. Omitted fields are preserved; set a custom field to null to clear it.',
			inputSchema: z.strictObject({
				workItemId: z.number().int().positive(),
				status: z.string().optional(),
				type: z.string().optional(),
				clientId: z.number().int().positive().optional(),
				parentId: z.number().int().positive().nullable().optional(),
				customFields: customFieldsSchema
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
		},
		async ({ workItemId, status, type, clientId, parentId, customFields }) => {
			const error = (message: string) => ({
				isError: true,
				content: [{ type: 'text' as const, text: message }]
			});
			if (
				status === undefined &&
				type === undefined &&
				clientId === undefined &&
				parentId === undefined &&
				customFields === undefined
			) {
				return error('Provide at least one field to update.');
			}
			if (!(await workItemExists(workItemId))) return error(`Work item ${workItemId} not found.`);

			const item = await getWorkItemById(workItemId);
			const nextType = type ?? item.type;
			const nextClientId = clientId ?? item.clientId;
			let nextClientName = item.clientName;
			if (clientId !== undefined && clientId !== item.clientId) {
				try {
					nextClientName = await getClientName(clientId);
				} catch {
					return error(`Client ${clientId} not found.`);
				}
			}
			const typeInfo = workItemTypes[nextType];
			if (!typeInfo) return error(`Unknown work item type: ${nextType}.`);
			if (status !== undefined && !workItemStatuses.includes(status)) {
				return error(`Unknown work item status: ${status}.`);
			}

			const nextParentId = parentId === undefined ? item.parentId : (parentId ?? undefined);
			if (nextParentId === workItemId) return error('A work item cannot be its own parent.');
			if (
				(parentId !== undefined || type !== undefined || clientId !== undefined) &&
				nextParentId !== undefined
			) {
				const parentContext = await getWorkItemContext(nextParentId);
				if (!parentContext) return error(`Parent work item ${nextParentId} not found.`);
				if (parentContext.workItem.clientId !== nextClientId) {
					return error('Parent and child must belong to the same client.');
				}
				if (!typeInfo.parentTypes.includes(parentContext.workItem.type)) {
					return error(`${nextType} cannot have a ${parentContext.workItem.type} parent.`);
				}
				if (parentContext.ancestors.some((ancestor) => ancestor.id === workItemId)) {
					return error('A work item cannot be moved beneath its descendant.');
				}
			} else if (
				(parentId !== undefined || type !== undefined || clientId !== undefined) &&
				!typeInfo.parentTypes.includes('_CLIENT_')
			) {
				return error(`${nextType} requires a parent work item.`);
			}

			if (type !== undefined && type !== item.type) {
				const children = await getChildWorkItems(item, null);
				const incompatible = children.find(
					(child) => !workItemTypes[child.type]?.parentTypes.includes(nextType)
				);
				if (incompatible)
					return error(
						`${incompatible.type} child ${incompatible.id} cannot have a ${nextType} parent.`
					);
			}

			const allowedFields = new Set(typeInfo.customFields.map((field) => field.name));
			const keptFields =
				type !== undefined && type !== item.type
					? Object.fromEntries(
							Object.entries(item.customFields).filter(([key]) => allowedFields.has(key))
						)
					: item.customFields;
			const applied = applyCustomFields(nextType, keptFields, customFields ?? {});
			if ('error' in applied) return error(applied.error);
			const nextFields = applied.fields;

			await updateWorkItem({
				...item,
				type: nextType,
				status: status ?? item.status,
				clientId: nextClientId,
				clientName: nextClientName,
				parentId: nextParentId,
				customFields: nextFields
			});
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							workItemId,
							type: nextType,
							status: status ?? item.status,
							clientId: nextClientId,
							parentId: nextParentId ?? null,
							customFields: nextFields
						})
					}
				]
			};
		}
	);
	server.registerTool(
		'add_work_item_note',
		{
			description:
				'Add a Markdown document to a work item. Its name is the creation timestamp and its summary is generated automatically.',
			inputSchema: z.strictObject({
				workItemId: z.number().int().positive(),
				content: z.string().trim().min(1).max(200_000)
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
		},
		async ({ workItemId, content }) => {
			if (!(await workItemExists(workItemId))) {
				return {
					isError: true,
					content: [{ type: 'text', text: `Work item ${workItemId} not found.` }]
				};
			}

			const name = new Date().toISOString();
			const summary = await generateDocumentSummary(content);
			const documentId = await addWorkItemDocument({
				workItemId,
				name,
				type: 'text/markdown',
				content,
				summary
			});
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							workItemId,
							documentId,
							name,
							summary,
							url: `/work-items/${workItemId}/documents/${documentId}`
						})
					}
				]
			};
		}
	);
	server.registerTool(
		'update_work_item_note',
		{
			description:
				'Update a work item Markdown document. Its name is preserved and its summary is regenerated automatically.',
			inputSchema: z.strictObject({
				workItemId: z.number().int().positive(),
				documentId: z.number().int().positive(),
				content: z.string().trim().min(1).max(200_000)
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
		},
		async ({ workItemId, documentId, content }) => {
			let document;
			try {
				document = await getWorkItemDocumentById(workItemId, documentId);
			} catch (error) {
				if (!(error instanceof Error) || error.message !== 'Work item document not found')
					throw error;
				return {
					isError: true,
					content: [
						{ type: 'text', text: `Document ${documentId} not found on work item ${workItemId}.` }
					]
				};
			}
			const summary = await generateDocumentSummary(content);
			await updateWorkItemDocument({ ...document, content, summary });
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							workItemId,
							documentId,
							name: document.name,
							summary,
							url: `/work-items/${workItemId}/documents/${documentId}`
						})
					}
				]
			};
		}
	);
	return server;
});

function authorized(request: Request): boolean {
	const expected = env.WORK_APP_MCP_TOKEN;
	if (!expected || expected.length < 32) return false;
	const match = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '');
	if (!match) return false;
	const expectedHash = createHash('sha256').update(expected).digest();
	const suppliedHash = createHash('sha256').update(match[1]).digest();
	return timingSafeEqual(expectedHash, suppliedHash);
}

const serve: RequestHandler = async ({ request }) => {
	const rejected =
		hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
		originValidationResponse(request, localhostAllowedOrigins());
	if (rejected) return rejected;
	if (!env.WORK_APP_MCP_TOKEN || env.WORK_APP_MCP_TOKEN.length < 32) {
		return new Response('MCP token is not configured.', { status: 503 });
	}
	if (!authorized(request)) {
		return new Response('Unauthorized', {
			status: 401,
			headers: { 'WWW-Authenticate': 'Bearer' }
		});
	}
	return handler.fetch(request);
};

export const GET = serve;
export const POST = serve;
export const DELETE = serve;
