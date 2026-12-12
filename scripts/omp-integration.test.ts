import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { expandAgentFile, modelsYaml, parseConfig, stubReply } from "./omp-integration";

describe("parseConfig", () => {
	test("this repository's .config/omp-integration.json is valid", () => {
		const file = path.join(import.meta.dir, "..", ".config", "omp-integration.json");
		const config = parseConfig(JSON.parse(fs.readFileSync(file, "utf8")));
		expect(config.steps?.length).toBeGreaterThan(0);
	});

	test("accepts every step kind", () => {
		const config = parseConfig({
			tools: ["t"],
			commands: ["c"],
			prepare: ["true"],
			steps: [
				{ call: "t", arguments: { a: 1 }, expect: "ok" },
				{ prompt: "hi", cost: 0.5 },
				{ tui: "/c", expect: "done" },
			],
		});
		expect(config.steps).toHaveLength(3);
	});

	test("rejects unknown keys, bad steps and bad patterns", () => {
		expect(() => parseConfig([])).toThrow("JSON object");
		expect(() => parseConfig({ tool: ["t"] })).toThrow('unknown key "tool"');
		expect(() => parseConfig({ tools: "t" })).toThrow("tools must be a list");
		expect(() => parseConfig({ steps: [{}] })).toThrow("exactly one of");
		expect(() => parseConfig({ steps: [{ call: "t", prompt: "p" }] })).toThrow("exactly one of");
		expect(() => parseConfig({ steps: [{ tui: "/c" }] })).toThrow('needs "expect"');
		expect(() => parseConfig({ steps: [{ prompt: "p", expect: "(" }] })).toThrow();
		expect(() => parseConfig({ steps: [{ prompt: "p", cost: "1" }] })).toThrow("cost must be");
		expect(() => parseConfig({ steps: [{ call: "t", arguments: [] }] })).toThrow("arguments must be an object");
	});
});

describe("stubReply", () => {
	const call = 'omp-integration call worktrunk {"action":"list"}';

	test("calls the tool a user message asks for, after omp's own reminders", () => {
		const messages = [
			{ role: "system", content: "prompt" },
			{
				role: "user",
				content: [
					{ type: "text", text: "<system-reminder>\nToday\n</system-reminder>" },
					{ type: "text", text: call },
				],
			},
			{ role: "user", content: "an extension's note" },
		];
		expect(stubReply(messages)).toEqual({ tool: { name: "worktrunk", arguments: '{"action":"list"}' } });
	});

	test("calls a tool with no arguments", () => {
		expect(stubReply([{ role: "user", content: "omp-integration call factory_status" }])).toEqual({
			tool: { name: "factory_status", arguments: "{}" },
		});
	});

	test("answers in text once the tool result is in, and to anything else", () => {
		const done = [
			{ role: "user", content: call },
			{ role: "assistant", content: null },
			{ role: "tool", content: "result" },
		];
		expect(stubReply(done).text).toBeString();
		expect(stubReply([{ role: "user", content: "hello" }]).text).toBeString();
	});
});

describe("modelsYaml", () => {
	test("routes the stub provider to the given port, with overrides", () => {
		const parsed = Bun.YAML.parse(modelsYaml(4321, { headers: { "x-key": "k" } })) as {
			providers: { stub: { baseUrl: string; headers: object; models: { id: string }[] } };
		};
		expect(parsed.providers.stub.baseUrl).toBe("http://127.0.0.1:4321/v1");
		expect(parsed.providers.stub.headers).toEqual({ "x-key": "k" });
		expect(parsed.providers.stub.models[0]?.id).toBe("stub-model");
	});
});

describe("expandAgentFile", () => {
	test("replaces $now and $file, leaving everything else", () => {
		const read = (file: string) => ({ from: file });
		const value = {
			fetchedAt: "$now",
			data: { $file: "a.json" },
			list: [{ $file: "b.json" }, "x"],
			keep: { $file: 1 },
		};
		expect(expandAgentFile(value, read, 42)).toEqual({
			fetchedAt: 42,
			data: { from: "a.json" },
			list: [{ from: "b.json" }, "x"],
			keep: { $file: 1 },
		});
	});
});
