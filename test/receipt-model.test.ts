import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { test } from "node:test";
import { MockInvoicePayer } from "../src/payer.ts";
import { makeStreamSimple } from "../src/provider.ts";

// freePort asks the OS for an unused TCP port.
async function freePort(): Promise<number> {
	return await new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address() as { port: number };
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

// startMockProxy runs dev/mock-l402-proxy.ts, which answers a 402 challenge
// and accepts the MockInvoicePayer's preimage, and resolves once it listens.
async function startMockProxy(port: number): Promise<ChildProcess> {
	const child = spawn(process.execPath, ["--experimental-strip-types", "dev/mock-l402-proxy.ts"], {
		env: { ...process.env, PORT: String(port) },
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("mock proxy did not start")), 10_000);
		child.stdout?.on("data", (chunk: Buffer) => {
			if (chunk.toString().includes("listening")) {
				clearTimeout(timer);
				resolve();
			}
		});
		child.on("exit", (code) => reject(new Error(`mock proxy exited with ${code}`)));
	});
	return child;
}

test("a payment's receipt is stamped with the wire id the seller resolves, not the Pi id", async () => {
	const port = await freePort();
	const proxy = await startMockProxy(port);
	try {
		const receipts: { model: string }[] = [];
		const streamSimple = makeStreamSimple({
			payer: new MockInvoicePayer(),
			// Allow any payment: this test is about the receipt, not the caps.
			policy: { assertAllowed: async () => {} },
			receiptLog: { store: (r) => void receipts.push(r as { model: string }) },
			// A menu-only model: the seller's slug differs from its Pi id.
			wireModelId: (id) => `acme/${id}`,
		});
		const model = {
			id: "new-model-1",
			api: "l402-openai",
			provider: "pi402",
			baseUrl: `http://127.0.0.1:${port}/v1`,
			maxTokens: 3_000,
		};
		for await (const _event of streamSimple(model as never, { messages: [] } as never, {})) {
			// Drain.
		}

		assert.equal(receipts.length, 1);
		assert.equal(receipts[0]?.model, "acme/new-model-1");
	} finally {
		proxy.kill();
	}
});
