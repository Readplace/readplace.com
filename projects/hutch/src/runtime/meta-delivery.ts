import { AsyncLocalStorage } from "node:async_hooks";

// A finished EPUB response can still be inside serverless-http. The Lambda
// must not freeze with a conversion in flight, or wait for another request.
const deliveries = new AsyncLocalStorage<Promise<void>[]>();

export function queueMetaDelivery(task: Promise<void>): void {
	deliveries.getStore()?.push(task);
}

export async function withMetaDelivery<T>(run: () => Promise<T>): Promise<T> {
	const tasks: Promise<void>[] = [];
	try {
		return await deliveries.run(tasks, run);
	} finally {
		await Promise.allSettled(tasks);
	}
}
