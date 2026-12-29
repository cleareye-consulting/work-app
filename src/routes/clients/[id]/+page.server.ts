import { getClientById, updateClient } from '$lib/server/repositories/clientRepository';
import type { Client } from '../../../types';
import { redirect } from '@sveltejs/kit';
import { getTimeEntriesOverlappingClientRange } from '$lib/server/repositories/timeRepository';
import { getWorkItemById } from '$lib/server/repositories/workItemRepository';
import { getBillingPeriodRange, REPORT_TIME_ZONE } from '$lib/server/reportingPeriods';
import { getDirectHours, roundHours } from '$lib/server/timeSummary';

export async function load({ params, url }) {
	const id = params.id;
	const client = await getClientById(+id);

	const period = url.searchParams.get('period') || 'this-month';
	const now = new Date();
	const { start, end } = getBillingPeriodRange(
		client.billingStartDayOfMonth || 1,
		period === 'last-month' ? -1 : 0,
		now
	);

	const timeEntries = await getTimeEntriesOverlappingClientRange(+id, start, end);
	const directHours = getDirectHours(timeEntries, start, end, now);
	const hasRunningEntry = timeEntries.some((entry) => !entry.endTime);

	interface TimeSummaryNode {
		workItemId: number;
		workItemName: string;
		directHours: number;
		totalHours: number;
		parentId?: number;
		children: TimeSummaryNode[];
	}

	const nodes: Map<number, TimeSummaryNode> = new Map();

	// Function to get or create a node and its ancestors
	async function ensureNode(workItemId: number): Promise<TimeSummaryNode | null> {
		if (nodes.has(workItemId)) return nodes.get(workItemId)!;

		try {
			const wi = await getWorkItemById(workItemId);
			const node: TimeSummaryNode = {
				workItemId,
				workItemName: wi.name,
				directHours: directHours.get(workItemId) ?? 0,
				totalHours: 0,
				parentId: wi.parentId && wi.parentId !== 0 ? wi.parentId : undefined,
				children: []
			};
			nodes.set(workItemId, node);

			if (node.parentId) {
				await ensureNode(node.parentId);
			}
			return node;
		} catch (e) {
			console.error(`Failed to fetch work item ${workItemId}:`, e);
			return null;
		}
	}

	// 1. Build all necessary nodes
	for (const workItemId of directHours.keys()) {
		await ensureNode(workItemId);
	}

	// 2. Link children to parents
	const rootNodes: TimeSummaryNode[] = [];
	for (const node of nodes.values()) {
		if (node.parentId && nodes.has(node.parentId)) {
			nodes.get(node.parentId)!.children.push(node);
		} else {
			rootNodes.push(node);
		}
	}

	// 3. Calculate total hours recursively (bottom-up)
	function calculateTotalHours(node: TimeSummaryNode): number {
		let total = node.directHours;
		for (const child of node.children) {
			total += calculateTotalHours(child);
		}
		node.totalHours = roundHours(total);
		return node.totalHours;
	}

	for (const root of rootNodes) {
		calculateTotalHours(root);
	}

	const timeSummary = rootNodes
		.filter(node => node.totalHours > 0)
		.sort((a, b) => a.workItemId - b.workItemId);
	const grandTotalHours = roundHours(timeSummary.reduce((sum, node) => sum + node.totalHours, 0));

	const dateFormat = new Intl.DateTimeFormat('en-US', {
		timeZone: REPORT_TIME_ZONE,
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});

	return {
		client,
		timeSummary,
		grandTotalHours,
		hasRunningEntry,
		period,
		periodLabel: `${dateFormat.format(start)} – ${dateFormat.format(new Date(end.getTime() - 1))}`
	};
}

export const actions = {
	updateClient: async ({ request }) => {
		const data = await request.formData();
		const client: Client = {
			id: +(data.get('id') as string),
			name: data.get('name') as string,
			isActive: data.has('isActive'),
			billingStartDayOfMonth: data.get('billingStartDayOfMonth') ? +(data.get('billingStartDayOfMonth') as string) : undefined
		};
		await updateClient(client);
		redirect(303, '/clients');
	}
};
