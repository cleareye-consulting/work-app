<script lang="ts">
import ContentHeader from '../../../components/ContentHeader.svelte';
import Checkbox from '../../../components/Checkbox.svelte';
import Button from '../../../components/Button.svelte';
import A from '../../../components/A.svelte';
import Input from '../../../components/Input.svelte';
import { onMount } from 'svelte';
let {data} = $props()

interface TimeSummaryNode {
	workItemId: number;
	workItemName: string;
	directHours: number;
	totalHours: number;
	parentId?: number;
	children: TimeSummaryNode[];
}

let form: HTMLFormElement;

onMount(() => {
	// Auto-submit form when radio buttons change
})

function handlePeriodChange() {
	form.submit();
}
</script>

<ContentHeader>Client: {data.client.name}</ContentHeader>

<form method="POST" action="?/updateClient">
	<input type="hidden" id="id" name="id" value={data.client.id} />
	<div>
		<Input name="name" value={data.client.name}>Name</Input>
	</div>
	<div>
		<Input name="billingStartDayOfMonth" type="number" min="1" max="28" value={data.client.billingStartDayOfMonth}>Billing Start Day (1-28)</Input>
	</div>
	<div>
		<Checkbox id="isActive" name="isActive" checked={data.client.isActive}>Active</Checkbox>
	</div>
	<div>
		<Button>Update</Button>
	</div>
</form>

<hr class="my-4" />
<h3 class="text-2xl mb-4">Documents</h3>
{#each data.client.documents ?? [] as document (document.id)}
	<div class="mb-2">
		<A href="/clients/{data.client.id}/documents/{document.id}">{document.name}</A>
	</div>
{/each}
<div class="mt-4">
	<A href="/clients/{data.client.id}/documents/new">New Document</A>
</div>

<hr class="my-4" />
<h3 class="text-2xl mb-4">Client Update</h3>
<div class="mt-4">
	<A href="/clients/{data.client.id}/summaries/new">Generate client update</A>
</div>

<hr class="my-4" />
<div class="max-w-4xl">
	<div class="flex items-baseline justify-between mb-4">
		<div class="flex items-baseline gap-4">
			<h3 class="text-2xl">
				Time Tracking
			</h3>
			<span class="text-gray-500 text-sm">
				{data.periodLabel}
			</span>
		</div>
		<form bind:this={form} method="GET" class="flex gap-4 items-center">
			<label class="flex items-center gap-2 cursor-pointer">
				<input 
					type="radio" 
					name="period" 
					value="this-month" 
					checked={data.period !== 'last-month'} 
					onchange={handlePeriodChange}
				/>
				Current period
			</label>
			<label class="flex items-center gap-2 cursor-pointer">
				<input 
					type="radio" 
					name="period" 
					value="last-month" 
					checked={data.period === 'last-month'} 
					onchange={handlePeriodChange}
				/>
				Previous period
			</label>
		</form>
	</div>

	{#if data.timeSummary.length > 0}
		<div class="bg-white border border-gray-300 rounded-lg overflow-hidden">
			<div class="grid grid-cols-5 bg-gray-50 border-b border-gray-300 font-bold py-2 px-4">
				<div class="col-span-3">Work Item</div>
				<div class="text-right">Direct</div>
				<div class="text-right">With sub-items</div>
			</div>
			<div class="divide-y divide-gray-200">
				{#each data.timeSummary as node (node.workItemId)}
					{@render timeRow(node, 0)}
				{/each}
			</div>
			<div class="grid grid-cols-5 bg-gray-50 border-t-2 border-gray-300 font-bold py-2 px-4">
				<div class="col-span-4">Total for period</div>
				<div class="text-right font-mono">{data.grandTotalHours.toFixed(2)}</div>
			</div>
		</div>
		{#if data.hasRunningEntry}
			<p class="text-gray-500 text-sm mt-2">Includes a running timer, counted up to when this page loaded.</p>
		{/if}
	{:else}
		<p class="text-gray-500 italic">No time entries for the {data.period === 'last-month' ? 'previous' : 'current'} period.</p>
	{/if}
</div>

{#snippet timeRow(node: TimeSummaryNode, depth: number)}
	<div class="grid grid-cols-5 py-2 px-4 hover:bg-gray-50 items-center">
		<div class="col-span-3 truncate" style="padding-left: {depth * 1.5}rem">
			<A href="/work-items/{node.workItemId}">{node.workItemName}</A>
		</div>
		<div class="text-right font-mono text-gray-500">{node.directHours.toFixed(2)}</div>
		<div class="text-right font-mono">{node.totalHours.toFixed(2)}</div>
	</div>
	{#each node.children.sort((a, b) => a.workItemId - b.workItemId) as child (child.workItemId)}
		{@render timeRow(child, depth + 1)}
	{/each}
{/snippet}

<div class="pb-12"></div>
