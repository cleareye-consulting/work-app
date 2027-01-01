import { beforeEach, expect, it, vi } from 'vitest';

const token = 'a'.repeat(64);
vi.mock('$env/dynamic/private', () => ({ env: { WORK_APP_MCP_TOKEN: 'a'.repeat(64) } }));
vi.mock('$lib/server/repositories/workItemContextRepository', () => ({
	getWorkItemContext: vi.fn()
}));
vi.mock('$lib/server/repositories/workItemRepository', () => ({
	workItemExists: vi.fn(),
	addWorkItem: vi.fn(),
	addWorkItemDocument: vi.fn(),
	getWorkItemDocumentById: vi.fn(),
	getWorkItemById: vi.fn(),
	getChildWorkItems: vi.fn(),
	updateWorkItem: vi.fn(),
	updateWorkItemDocument: vi.fn()
}));
vi.mock('$lib/server/ai', () => ({ generateDocumentSummary: vi.fn() }));
vi.mock('$lib/server/repositories/clientRepository', () => ({ getClientName: vi.fn() }));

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
import { POST } from './+server';

const mockedGetContext = vi.mocked(getWorkItemContext);
const mockedWorkItemExists = vi.mocked(workItemExists);
const mockedAddItem = vi.mocked(addWorkItem);
const mockedAddDocument = vi.mocked(addWorkItemDocument);
const mockedGetDocument = vi.mocked(getWorkItemDocumentById);
const mockedGetItem = vi.mocked(getWorkItemById);
const mockedGetChildren = vi.mocked(getChildWorkItems);
const mockedUpdateItem = vi.mocked(updateWorkItem);
const mockedUpdateDocument = vi.mocked(updateWorkItemDocument);
const mockedGenerateSummary = vi.mocked(generateDocumentSummary);
const mockedGetClientName = vi.mocked(getClientName);

function request(
	authorization?: string,
	name = 'get_work_item_context',
	args: Record<string, unknown> = { workItemId: 42 }
) {
	return new Request('http://127.0.0.1:5173/mcp', {
		method: 'POST',
		headers: {
			Host: '127.0.0.1:5173',
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			...(authorization ? { Authorization: authorization } : {})
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name, arguments: args }
		})
	});
}

async function result(response: Response) {
	const body = await response.text();
	return JSON.parse(body.startsWith('event:') ? body.match(/^data: (.*)$/m)![1] : body);
}

beforeEach(() => {
	mockedGetContext.mockReset();
	mockedWorkItemExists.mockReset();
	mockedAddItem.mockReset();
	mockedAddDocument.mockReset();
	mockedGetDocument.mockReset();
	mockedGetItem.mockReset();
	mockedGetChildren.mockReset();
	mockedUpdateItem.mockReset();
	mockedUpdateDocument.mockReset();
	mockedGenerateSummary.mockReset();
	mockedGetClientName.mockReset();
});

it.each([
	['STORY', 'FEATURE'],
	['NFR', 'PROJECT'],
	['BUG', 'STORY']
])('creates a %s under an allowed %s parent', async (type, parentType) => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 7,
		name: 'Parent',
		type: parentType,
		status: 'NEW',
		clientId: 3,
		clientName: 'Client',
		customFields: {}
	});
	mockedAddItem.mockResolvedValue(42);
	const response = await result(
		await POST({
			request: request(`Bearer ${token}`, 'add_work_item', {
				type,
				parentId: 7,
				name: 'New item',
				description: 'Details'
			})
		} as never)
	);
	expect(response.result.isError).toBeFalsy();
	expect(mockedAddItem).toHaveBeenCalledWith({
		name: 'New item',
		description: 'Details',
		type,
		status: 'NEW',
		clientId: 3,
		clientName: 'Client',
		parentId: 7,
		customFields: {}
	});
	expect(JSON.parse(response.result.content[0].text)).toMatchObject({
		workItemId: 42,
		type,
		clientId: 3,
		parentId: 7,
		url: '/work-items/42'
	});
});

const parentOfType = (type: string) => ({
	id: 7,
	name: 'Parent',
	type,
	status: 'NEW',
	clientId: 3,
	clientName: 'Client',
	customFields: {}
});

async function addItem(args: Record<string, unknown>) {
	return result(
		await POST({ request: request(`Bearer ${token}`, 'add_work_item', args) } as never)
	);
}

it.each([
	['FEATURE', 'PROJECT', undefined],
	['EPIC', 'FEATURE', { rank: 1 }],
	['STORY', 'EPIC', { points: 3, acceptanceCriteria: 'Done' }],
	['STORY', 'PROJECT', undefined],
	['TASK', 'STORY', undefined],
	['ISSUE', 'NFR', undefined]
])('creates a %s under a %s', async (type, parentType, customFields) => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue(parentOfType(parentType));
	mockedAddItem.mockResolvedValue(42);
	const response = await addItem({ type, parentId: 7, name: 'New', customFields });
	expect(response.result.isError).toBeFalsy();
	expect(mockedAddItem).toHaveBeenCalledWith(
		expect.objectContaining({
			type,
			parentId: 7,
			clientId: 3,
			customFields: customFields ?? {}
		})
	);
});

it.each(['PROJECT', 'TASK', 'ISSUE'])('creates a top-level %s for a client', async (type) => {
	mockedGetClientName.mockResolvedValue('Client');
	mockedAddItem.mockResolvedValue(42);
	const response = await addItem({ type, clientId: 3, name: 'New' });
	expect(response.result.isError).toBeFalsy();
	expect(mockedAddItem).toHaveBeenCalledWith(
		expect.objectContaining({ type, clientId: 3, clientName: 'Client', parentId: undefined })
	);
});

it.each([{ type: 'FEATURE', clientId: 3 }, { type: 'PROJECT' }, { type: 'UNKNOWN', clientId: 3 }])(
	'rejects an invalid top-level request %o',
	async (args) => {
		const response = await addItem({ ...args, name: 'No' });
		expect(response.error ?? response.result?.isError).toBeTruthy();
		expect(mockedAddItem).not.toHaveBeenCalled();
	}
);

it('rejects an unknown client', async () => {
	mockedGetClientName.mockRejectedValue(new Error('Client not found'));
	const response = await addItem({ type: 'PROJECT', clientId: 999, name: 'No' });
	expect(response.result.isError).toBe(true);
	expect(mockedAddItem).not.toHaveBeenCalled();
});

it.each([
	{ type: 'EPIC' },
	{ type: 'EPIC', customFields: { rank: 'first' } },
	{ type: 'STORY', customFields: { points: 4 } },
	{ type: 'STORY', customFields: { secret: 'x' } },
	{ type: 'STORY', clientId: 4 }
])('rejects invalid child data %o', async (args) => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue(parentOfType('FEATURE'));
	const response = await addItem({ ...args, parentId: 7, name: 'No' });
	expect(response.result.isError).toBe(true);
	expect(mockedAddItem).not.toHaveBeenCalled();
});

it('rejects a missing parent and a disallowed parent type', async () => {
	mockedWorkItemExists.mockResolvedValue(false);
	const missing = await result(
		await POST({
			request: request(`Bearer ${token}`, 'add_work_item', {
				type: 'BUG',
				parentId: 999,
				name: 'Bug'
			})
		} as never)
	);
	expect(missing.result.isError).toBe(true);
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 7,
		name: 'NFR',
		type: 'NFR',
		status: 'NEW',
		clientId: 3,
		clientName: 'Client',
		customFields: {}
	});
	const invalid = await result(
		await POST({
			request: request(`Bearer ${token}`, 'add_work_item', {
				type: 'NFR',
				parentId: 7,
				name: 'NFR'
			})
		} as never)
	);
	expect(invalid.result.isError).toBe(true);
	expect(mockedAddItem).not.toHaveBeenCalled();
});

it('updates a FEATURE roadmap and status while preserving its name and description', async () => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 42,
		name: 'Feature name',
		description: 'Human description',
		type: 'FEATURE',
		status: 'NEW',
		clientId: 1,
		clientName: 'Client',
		parentId: 7,
		customFields: { roadmap: 'Old plan' }
	});
	mockedGetContext.mockResolvedValue({
		workItem: { id: 7, type: 'PROJECT', clientId: 1 },
		ancestors: []
	} as never);
	const response = await POST({
		request: request(`Bearer ${token}`, 'update_work_item', {
			workItemId: 42,
			status: 'PLANNING',
			customFields: { roadmap: '## Next quarter\nShip reporting' }
		})
	} as never);
	expect((await result(response)).result.isError).toBeFalsy();
	expect(mockedUpdateItem).toHaveBeenCalledWith({
		id: 42,
		name: 'Feature name',
		description: 'Human description',
		type: 'FEATURE',
		status: 'PLANNING',
		clientId: 1,
		clientName: 'Client',
		parentId: 7,
		customFields: { roadmap: '## Next quarter\nShip reporting' }
	});
});

it('rejects changes to name and description and unknown custom fields', async () => {
	const renamed = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item', { workItemId: 42, name: 'Changed' })
		} as never)
	);
	expect(renamed.error ?? renamed.result?.isError).toBeTruthy();
	const rewritten = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item', {
				workItemId: 42,
				description: 'Changed'
			})
		} as never)
	);
	expect(rewritten.error ?? rewritten.result?.isError).toBeTruthy();
	expect(mockedUpdateItem).not.toHaveBeenCalled();

	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 42,
		name: 'Feature',
		type: 'FEATURE',
		status: 'NEW',
		clientId: 1,
		clientName: 'Client',
		parentId: 7,
		customFields: {}
	});
	mockedGetContext.mockResolvedValue({
		workItem: { id: 7, type: 'PROJECT', clientId: 1 },
		ancestors: []
	} as never);
	const unknown = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item', {
				workItemId: 42,
				customFields: { secret: 'value' }
			})
		} as never)
	);
	expect(unknown.result.isError).toBe(true);
	expect(mockedUpdateItem).not.toHaveBeenCalled();
});

it('rejects a parent change that would create a cycle', async () => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 42,
		name: 'Project',
		type: 'PROJECT',
		status: 'NEW',
		clientId: 1,
		clientName: 'Client',
		customFields: {}
	});
	mockedGetContext.mockResolvedValue({
		workItem: { id: 99, type: 'PROJECT', clientId: 1 },
		ancestors: [{ id: 42 }]
	} as never);
	const response = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item', { workItemId: 42, parentId: 99 })
		} as never)
	);
	expect(response.result.isError).toBe(true);
	expect(mockedUpdateItem).not.toHaveBeenCalled();
});

it('moves a top-level work item to another client', async () => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGetItem.mockResolvedValue({
		id: 42,
		name: 'Project',
		type: 'PROJECT',
		status: 'NEW',
		clientId: 1,
		clientName: 'Old client',
		customFields: {}
	});
	mockedGetClientName.mockResolvedValue('New client');
	const response = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item', { workItemId: 42, clientId: 2 })
		} as never)
	);
	expect(response.result.isError).toBeFalsy();
	expect(mockedUpdateItem).toHaveBeenCalledWith(
		expect.objectContaining({
			name: 'Project',
			clientId: 2,
			clientName: 'New client'
		})
	);
});

it('rejects missing and invalid tokens before reading work data', async () => {
	expect((await POST({ request: request() } as never)).status).toBe(401);
	expect((await POST({ request: request('Bearer wrong') } as never)).status).toBe(401);
	expect(mockedGetContext).not.toHaveBeenCalled();
});

it('serves a work item context through MCP with a valid token', async () => {
	mockedGetContext.mockResolvedValue({
		workItem: { id: 42, name: 'Task' },
		ancestors: []
	} as never);
	const response = await POST({ request: request(`Bearer ${token}`) } as never);
	expect(response.status).toBe(200);
	expect((await result(response)).result.content[0].text).toContain('"name":"Task"');
	expect(mockedGetContext).toHaveBeenCalledWith(42);
});

it('adds a timestamped Markdown note through MCP and returns its document ID', async () => {
	mockedWorkItemExists.mockResolvedValue(true);
	mockedGenerateSummary.mockResolvedValue('Short summary');
	mockedAddDocument.mockResolvedValue(123);

	const response = await POST({
		request: request(`Bearer ${token}`, 'add_work_item_note', {
			workItemId: 42,
			content: '## Detail\nCompleted the first step.'
		})
	} as never);
	expect(response.status).toBe(200);
	expect(mockedWorkItemExists).toHaveBeenCalledWith(42);
	expect(mockedGenerateSummary).toHaveBeenCalledWith('## Detail\nCompleted the first step.');
	expect(mockedAddDocument).toHaveBeenCalledWith({
		workItemId: 42,
		name: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
		type: 'text/markdown',
		content: '## Detail\nCompleted the first step.',
		summary: 'Short summary'
	});
	expect(JSON.parse((await result(response)).result.content[0].text)).toMatchObject({
		workItemId: 42,
		documentId: 123,
		name: mockedAddDocument.mock.calls[0][0].name,
		summary: 'Short summary'
	});
});

it('updates a note while retaining its name and regenerating its summary', async () => {
	mockedGetDocument.mockResolvedValue({
		id: 123,
		workItemId: 42,
		name: '2026-12-30T12:00:00.000Z',
		type: 'text/markdown',
		content: 'Old content',
		summary: 'Old summary'
	});
	mockedGenerateSummary.mockResolvedValue('Updated summary');

	const response = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item_note', {
				workItemId: 42,
				documentId: 123,
				content: 'Updated content'
			})
		} as never)
	);
	expect(mockedGetDocument).toHaveBeenCalledWith(42, 123);
	expect(mockedGenerateSummary).toHaveBeenCalledWith('Updated content');
	expect(mockedUpdateDocument).toHaveBeenCalledWith({
		id: 123,
		workItemId: 42,
		name: '2026-12-30T12:00:00.000Z',
		type: 'text/markdown',
		content: 'Updated content',
		summary: 'Updated summary'
	});
	expect(JSON.parse(response.result.content[0].text)).toMatchObject({
		workItemId: 42,
		documentId: 123,
		name: '2026-12-30T12:00:00.000Z',
		summary: 'Updated summary'
	});
});

it('does not update a missing note', async () => {
	mockedGetDocument.mockRejectedValue(new Error('Work item document not found'));
	const response = await result(
		await POST({
			request: request(`Bearer ${token}`, 'update_work_item_note', {
				workItemId: 42,
				documentId: 999,
				content: 'Updated content'
			})
		} as never)
	);
	expect(response.result.isError).toBe(true);
	expect(mockedGenerateSummary).not.toHaveBeenCalled();
	expect(mockedUpdateDocument).not.toHaveBeenCalled();
});

it('does not create a note when the work item is missing or content is blank', async () => {
	mockedWorkItemExists.mockResolvedValue(false);
	const missing = await result(
		await POST({
			request: request(`Bearer ${token}`, 'add_work_item_note', {
				workItemId: 999,
				content: 'Text'
			})
		} as never)
	);
	expect(missing.result.isError).toBe(true);

	const blank = await result(
		await POST({
			request: request(`Bearer ${token}`, 'add_work_item_note', {
				workItemId: 42,
				content: '  '
			})
		} as never)
	);
	expect(blank.error ?? blank.result?.isError).toBeTruthy();
	expect(mockedGenerateSummary).not.toHaveBeenCalled();
	expect(mockedAddDocument).not.toHaveBeenCalled();
});

it('does not create a note without the bearer token', async () => {
	const response = await POST({
		request: request(undefined, 'add_work_item_note', {
			workItemId: 42,
			content: 'Text'
		})
	} as never);
	expect(response.status).toBe(401);
	expect(mockedAddDocument).not.toHaveBeenCalled();
});
