// The conformance suite every ChatAdapter must pass (CHAT-7). An adapter's test
// file calls it with a factory that also returns a driver playing the user.
import { afterEach, describe, expect, it } from "vitest";
import type { ChatAdapter, ChatEvent } from "../../../src/chat/adapter.js";

export interface Driver {
	/** The user sends a message on the route. */
	say(text: string): Promise<void>;
	/** The user picks `choice` on the prompt with id `prompt`. */
	choose(prompt: string, choice: string): Promise<void>;
	/** Everything the user can see on the route, as text. */
	seen(): string;
}

export interface Subject {
	readonly adapter: ChatAdapter;
	readonly route: string;
	readonly driver: Driver;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

export function adapterConformance(name: string, make: () => Subject): void {
	describe(`${name} conforms to ChatAdapter`, () => {
		let subject: Subject;
		const events: ChatEvent[] = [];
		const start = async () => {
			subject = make();
			await subject.adapter.start(async (event) => {
				events.push(event);
			});
			return subject;
		};
		afterEach(async () => {
			await subject?.adapter.stop();
			events.length = 0;
		});

		it("delivers a user's message with its route and sender", async () => {
			const { driver, route } = await start();
			await driver.say("hello there");
			await settle();
			expect(events).toEqual([
				{
					kind: "message",
					route,
					sender: expect.objectContaining({ id: expect.any(String) }),
					text: "hello there",
				},
			]);
		});

		it("sends messages with distinct ids that the user sees", async () => {
			const { adapter, driver, route } = await start();
			const a = await adapter.send(route, "first answer");
			const b = await adapter.send(route, "second answer");
			expect(a).not.toBe(b);
			expect(driver.seen()).toContain("first answer");
			expect(driver.seen()).toContain("second answer");
		});

		it("edits a message so the user sees its latest text, as streaming does", async () => {
			const { adapter, driver, route } = await start();
			const id = await adapter.send(route, "Hel");
			await adapter.edit(route, id, "Hello");
			await adapter.edit(route, id, "Hello, world.");
			expect(driver.seen()).toContain("Hello, world.");
			await adapter.edit(route, id, "Replaced.");
			expect(driver.seen()).toContain("Replaced.");
		});

		it("rejects an edit of a message it never sent", async () => {
			const { adapter, route } = await start();
			await expect(adapter.edit(route, "no-such-id", "x")).rejects.toThrow();
		});

		it("attaches a file the user is shown", async () => {
			const { adapter, driver, route } = await start();
			const id = await adapter.attach(
				route,
				"report.md",
				new TextEncoder().encode("# Report\n"),
			);
			expect(typeof id).toBe("string");
			expect(driver.seen()).toContain("report.md");
		});

		it("asks a question and delivers the user's choice for that prompt", async () => {
			const { adapter, driver, route } = await start();
			const prompt = await adapter.ask(route, "Run the tests?", ["yes", "no"]);
			expect(driver.seen()).toContain("Run the tests?");
			await driver.choose(prompt, "no");
			await settle();
			expect(events).toEqual([
				{
					kind: "choice",
					route,
					sender: expect.objectContaining({ id: expect.any(String) }),
					prompt,
					choice: "no",
				},
			]);
		});

		it("delivers no events after stop", async () => {
			const { adapter, driver } = await start();
			await adapter.stop();
			await driver.say("too late").catch(() => {});
			await settle();
			expect(events).toEqual([]);
		});
	});
}
