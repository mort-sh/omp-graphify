#!/usr/bin/env bun
/**
 * Real integration test against an installed omp: `bun scripts/omp-integration.ts [--docker] [--omp <version>]`.
 * Shared, byte for byte, by the four mort-sh omp extensions; what each one checks is in `.config/omp-integration.json`.
 *
 * Everything runs in a throwaway HOME (omp's agent dir included), so your omp config, credentials and plugins are
 * never read or written:
 *
 * 1. The extension is installed the way mort-market installs it: its tracked files go into a local marketplace, then
 *    `omp plugin marketplace add` and `omp plugin install <name>@<marketplace>` (omp copies the plugin into its cache
 *    and runs `bun install --production` there). `omp plugin doctor` must report no errors.
 * 2. omp starts in RPC mode on a stub OpenAI-compatible model served from 127.0.0.1. The extension's tools must be
 *    offered to the model and its slash commands listed.
 * 3. Each step sends one prompt. A `call` step makes the stub model call an extension tool; the tool's result, as the
 *    model receives it, must match `expect`. A `prompt` step sends text or a slash command; what omp emits for it must
 *    match `expect`, and with `cost` the reply must carry a non-zero cost.
 * 4. omp's log must hold no error from loading or running the extension.
 *
 * `--docker` runs the same checks in a container built from `.github/omp-integration.Dockerfile` with omp `--omp`
 * (default `latest`) and the config's `setup` command, which installs the tools the extension wraps. Without it, the
 * `omp` on PATH is tested. Exit codes: 0 passed, 1 failed, 2 usage or setup error.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

const ROOT = path.resolve(import.meta.dir, "..");
const CONFIG_FILE = path.join(ROOT, ".config", "omp-integration.json");
const RELEASE_FILE = path.join(ROOT, ".config", "release.json");
const DOCKERFILE = path.join(ROOT, ".github", "omp-integration.Dockerfile");
const MARKETPLACE = "omp-integration";
const STUB_PROVIDER = "stub";
const STUB_MODEL = "stub-model";
/** The user message that makes the stub model call a tool: the marker, the tool name, then its JSON arguments. */
const CALL_MARKER = "omp-integration call";

export interface Step {
	/** Make the model call this tool with `arguments`. */
	call?: string;
	arguments?: Record<string, unknown>;
	/** Send this text (a slash command or a message) as the user. */
	prompt?: string;
	/** Type this text into omp's interactive TUI, started in a pseudo-terminal for the step, and press Enter. */
	tui?: string;
	/**
	 * Regular expression that the tool result (`call`), omp's output for the prompt (`prompt`) or the terminal's text
	 * (`tui`, waited for) must match.
	 */
	expect?: string;
	/** The reply must carry a non-zero cost, or with a number exactly that cost in USD (`prompt` steps). */
	cost?: boolean | number;
}

export interface Config {
	/** Shell command run while the Docker image is built: installs the tools the extension wraps. */
	setup?: string;
	/** Shell commands run in the throwaway project (a git repository with one commit) before omp starts. */
	prepare?: string[];
	/** Fields merged into the stub provider in omp's models.yml (for example `headers`, or `models` to replace the stub). */
	provider?: Record<string, unknown>;
	/**
	 * Files written into omp's agent dir before omp starts: relative path → JSON content, in which the string `"$now"`
	 * becomes the current time in milliseconds and `{ "$file": "<path>" }` the JSON file at that path in this repo.
	 */
	agentFiles?: Record<string, unknown>;
	/** Tools the extension must offer the model. */
	tools?: string[];
	/** Slash commands (without `/`) the extension must register. */
	commands?: string[];
	steps?: Step[];
}

class UsageError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === "string");
}

/** Validate `.config/omp-integration.json`. */
export function parseConfig(raw: unknown): Config {
	if (!isRecord(raw)) throw new UsageError("omp-integration.json must be a JSON object");
	const known = new Set(["$comment", "setup", "prepare", "provider", "agentFiles", "tools", "commands", "steps"]);
	for (const key of Object.keys(raw)) if (!known.has(key)) throw new UsageError(`unknown key "${key}"`);
	if (raw.setup !== undefined && typeof raw.setup !== "string") throw new UsageError("setup must be a string");
	if (raw.provider !== undefined && !isRecord(raw.provider)) throw new UsageError("provider must be an object");
	if (raw.agentFiles !== undefined && !isRecord(raw.agentFiles)) throw new UsageError("agentFiles must be an object");
	for (const key of ["prepare", "tools", "commands"] as const) {
		if (raw[key] !== undefined && !isStringList(raw[key])) throw new UsageError(`${key} must be a list of names`);
	}
	if (raw.steps !== undefined && !Array.isArray(raw.steps)) throw new UsageError("steps must be a list");
	const steps = ((raw.steps ?? []) as unknown[]).map((step, index): Step => {
		const where = `steps[${index}]`;
		if (!isRecord(step)) throw new UsageError(`${where} must be an object`);
		const { call, prompt, tui, expect, cost } = step;
		if ([call, prompt, tui].filter(kind => typeof kind === "string").length !== 1) {
			throw new UsageError(`${where} needs exactly one of "call" (a tool name), "prompt" or "tui" (text)`);
		}
		if (tui !== undefined && expect === undefined) throw new UsageError(`${where} needs "expect" to wait for`);
		if (step.arguments !== undefined && !isRecord(step.arguments)) {
			throw new UsageError(`${where}.arguments must be an object`);
		}
		if (expect !== undefined) {
			if (typeof expect !== "string") throw new UsageError(`${where}.expect must be a regular expression`);
			new RegExp(expect);
		}
		if (cost !== undefined && typeof cost !== "boolean" && typeof cost !== "number") {
			throw new UsageError(`${where}.cost must be true, false or a cost in USD`);
		}
		return step as Step;
	});
	return { ...(raw as Config), steps };
}

/** Expand `"$now"` and `{ "$file": "<repo path>" }` in an `agentFiles` value. */
export function expandAgentFile(value: unknown, readFile: (file: string) => unknown, now: number): unknown {
	if (value === "$now") return now;
	if (Array.isArray(value)) return value.map(item => expandAgentFile(item, readFile, now));
	if (!isRecord(value)) return value;
	if (typeof value.$file === "string" && Object.keys(value).length === 1) return readFile(value.$file);
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandAgentFile(item, readFile, now)]));
}

/** Build the models.yml that routes the stub provider to the stub model server. */
export function modelsYaml(port: number, provider: Record<string, unknown> = {}): string {
	const entry = {
		baseUrl: `http://127.0.0.1:${port}/v1`,
		api: "openai-completions",
		apiKey: "sk-omp-integration",
		models: [{ id: STUB_MODEL, name: "Stub", contextWindow: 128_000, maxTokens: 4_096 }],
		...provider,
	};
	// JSON is valid YAML, so models.yml needs no YAML writer.
	return `${JSON.stringify({ providers: { [STUB_PROVIDER]: entry } }, null, 2)}\n`;
}

/** The text of an OpenAI chat message's content. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content.map(part => (isRecord(part) && typeof part.text === "string" ? part.text : "")).join("\n");
	}
	return "";
}

/**
 * What the stub model answers to a chat request: a tool call when a user message since its last turn asks for one
 * (omp and extensions add their own messages around the prompt), else text.
 */
export function stubReply(messages: unknown[]): { tool?: { name: string; arguments: string }; text?: string } {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (!isRecord(message) || message.role === "assistant" || message.role === "tool") break;
		if (message.role !== "user") continue;
		const call = new RegExp(`^${CALL_MARKER} (\\S+)(?: (.*))?$`, "m").exec(contentText(message.content));
		if (call?.[1]) return { tool: { name: call[1], arguments: call[2]?.trim() || "{}" } };
	}
	return { text: "omp-integration reply" };
}

/** A stand-in OpenAI-compatible model on 127.0.0.1; records every chat request it answers. */
function startStubModel(): { port: number; requests: Record<string, unknown>[]; stop(): void } {
	const requests: Record<string, unknown>[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			if (request.method === "GET" && url.pathname.endsWith("/models")) {
				return Response.json({ object: "list", data: [{ id: STUB_MODEL, object: "model" }] });
			}
			if (request.method !== "POST" || !url.pathname.endsWith("/chat/completions")) {
				return new Response("not found", { status: 404 });
			}
			const body: unknown = await request.json();
			if (!isRecord(body) || !Array.isArray(body.messages)) return new Response("bad request", { status: 400 });
			requests.push(body);
			const reply = stubReply(body.messages);
			const chunk = (fields: object) =>
				`data: ${JSON.stringify({ id: "chatcmpl-omp-integration", object: "chat.completion.chunk", created: 0, model: STUB_MODEL, ...fields })}\n\n`;
			const delta = reply.tool
				? {
						role: "assistant",
						tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: reply.tool }],
					}
				: { role: "assistant", content: reply.text };
			const body2 = [
				chunk({ choices: [{ index: 0, delta, finish_reason: null }] }),
				chunk({ choices: [{ index: 0, delta: {}, finish_reason: reply.tool ? "tool_calls" : "stop" }] }),
				chunk({ choices: [], usage: { prompt_tokens: 1_000, completion_tokens: 100 } }),
				"data: [DONE]\n\n",
			].join("");
			return new Response(body2, { headers: { "content-type": "text/event-stream" } });
		},
	});
	return { port: server.port ?? 0, requests, stop: () => server.stop(true) };
}

/** A line-delimited JSON RPC client over a running `omp --mode rpc`. */
class Rpc {
	readonly frames: Record<string, unknown>[] = [];
	private nextId = 0;
	private readonly child: ReturnType<typeof spawn>;
	stderr = "";

	constructor(args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
		this.child = spawn("omp", args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
		let buffer = "";
		this.child.stdout?.setEncoding("utf8");
		this.child.stdout?.on("data", (data: string) => {
			buffer += data;
			for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
				const line = buffer.slice(0, index);
				buffer = buffer.slice(index + 1);
				try {
					const frame: unknown = JSON.parse(line);
					if (isRecord(frame)) this.frames.push(frame);
				} catch {
					// Not a frame: omp writes nothing else to stdout in RPC mode, but never fail on it.
				}
			}
		});
		this.child.stderr?.setEncoding("utf8");
		this.child.stderr?.on("data", (data: string) => {
			this.stderr += data;
		});
	}

	async waitFor(predicate: (frame: Record<string, unknown>) => boolean, what: string, ms = 60_000) {
		const end = Date.now() + ms;
		for (;;) {
			const frame = this.frames.find(predicate);
			if (frame) return frame;
			if (this.child.exitCode !== null) throw new Error(`omp exited (${this.child.exitCode}) waiting for ${what}`);
			if (Date.now() > end) throw new Error(`timed out after ${ms / 1000}s waiting for ${what}`);
			await Bun.sleep(25);
		}
	}

	/** Send a command and return its `response` frame's data; throws on an error response. */
	async request(command: Record<string, unknown>, ms?: number): Promise<Record<string, unknown>> {
		const id = `omp-integration-${++this.nextId}`;
		this.child.stdin?.write(`${JSON.stringify({ ...command, id })}\n`);
		const response = await this.waitFor(f => f.type === "response" && f.id === id, `${command.type}`, ms);
		if (response.success !== true) throw new Error(`${command.type} failed: ${JSON.stringify(response.error)}`);
		return isRecord(response.data) ? response.data : {};
	}

	/** Send a prompt and wait for its `prompt_result`; returns the frames omp emitted for it. */
	async prompt(message: string, ms = 120_000): Promise<{ frames: Record<string, unknown>[]; status: unknown }> {
		const id = `omp-integration-${++this.nextId}`;
		const start = this.frames.length;
		this.child.stdin?.write(`${JSON.stringify({ type: "prompt", message, id })}\n`);
		const result = await this.waitFor(f => f.type === "prompt_result" && f.id === id, `the reply to ${message}`, ms);
		// Let frames that trail the result (notifications, settle) arrive.
		await Bun.sleep(300);
		return { frames: this.frames.slice(start), status: result.status };
	}

	async close(): Promise<void> {
		const exited = new Promise(resolve => this.child.once("exit", resolve));
		// omp exits when its input ends; signal it only if it does not.
		this.child.stdin?.end();
		if (this.child.exitCode === null) await Promise.race([exited, Bun.sleep(5_000)]);
		if (this.child.exitCode === null) {
			this.child.kill("SIGTERM");
			await Promise.race([exited, Bun.sleep(5_000)]);
			if (this.child.exitCode === null) this.child.kill("SIGKILL");
		}
	}
}

/** Collects pass/fail lines; status to stderr, as for every script here. */
class Report {
	failures = 0;
	ok(message: string) {
		console.error(`  ok    ${message}`);
	}
	fail(message: string, detail?: string) {
		this.failures++;
		console.error(`  FAIL  ${message}`);
		if (detail) console.error(detail.replace(/^/gm, "        "));
	}
	check(pass: boolean, message: string, detail?: string) {
		if (pass) this.ok(message);
		else this.fail(message, detail);
	}
}

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
	const result = spawnSync(command, args, { ...options, encoding: "utf8" });
	return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error };
}

function readJson(file: string): unknown {
	return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Copy the files git tracks (and untracked, unignored ones) of `dir` to `target`: what a clone of the repo holds. */
function copyTracked(dir: string, target: string) {
	const listed = run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: dir });
	if (listed.code !== 0) throw new UsageError(`git ls-files failed in ${dir}: ${listed.stderr.trim()}`);
	for (const file of listed.stdout.split("\0").filter(Boolean)) {
		const source = path.join(dir, file);
		if (!fs.existsSync(source) || fs.statSync(source).isDirectory()) continue;
		fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
		fs.copyFileSync(source, path.join(target, file));
	}
}

/** Error lines in omp's logs (`~/.omp/logs`) about loading or running extensions, or naming this plugin. */
function logErrors(home: string, name: string): string[] {
	const dir = path.join(home, ".omp", "logs");
	if (!fs.existsSync(dir)) return [];
	const errors: string[] = [];
	for (const file of fs.readdirSync(dir)) {
		for (const line of fs.readFileSync(path.join(dir, file), "utf8").split("\n")) {
			if (!line.includes('"level":"error"')) continue;
			if (/extension/i.test(line) || line.includes(name)) errors.push(line);
		}
	}
	return errors;
}

/** Run every check against the `omp` on PATH. */
async function integrate(config: Config, keep: boolean): Promise<number> {
	const release = readJson(RELEASE_FILE);
	if (!isRecord(release) || typeof release.name !== "string") {
		throw new UsageError(".config/release.json has no name");
	}
	const name = release.name;
	const packageDir = path.join(ROOT, typeof release.packageDir === "string" ? release.packageDir : ".");
	const manifest = readJson(path.join(packageDir, "package.json"));
	const version = isRecord(manifest) && typeof manifest.version === "string" ? manifest.version : "0.0.0";

	const ompVersion = run("omp", ["--version"]);
	if (ompVersion.error || ompVersion.code !== 0) {
		throw new UsageError("omp is not on PATH: install it (bun add -g @oh-my-pi/pi-coding-agent) or pass --docker");
	}
	console.error(`omp-integration: ${name} ${version} on ${ompVersion.stdout.trim()} (bun ${Bun.version})`);

	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "omp-integration-"));
	const home = path.join(scratch, "home");
	const agentDir = path.join(home, ".omp", "agent");
	const project = path.join(scratch, "project");
	const market = path.join(scratch, "market");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.mkdirSync(project);
	const env: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: home,
		USERPROFILE: home,
		PI_CODING_AGENT_DIR: agentDir,
		TMPDIR: process.env.TMPDIR,
		TERM: "dumb",
		NO_COLOR: "1",
		DO_NOT_TRACK: "1",
		CI: process.env.CI,
		GIT_AUTHOR_NAME: "omp-integration",
		GIT_AUTHOR_EMAIL: "omp-integration@localhost",
		GIT_COMMITTER_NAME: "omp-integration",
		GIT_COMMITTER_EMAIL: "omp-integration@localhost",
	};
	const stub = startStubModel();
	const report = new Report();
	let rpc: Rpc | undefined;
	try {
		// The project omp works in: a git repository with one commit on main.
		fs.writeFileSync(path.join(project, "README.md"), "# omp-integration\n");
		for (const args of [
			["init", "-q", "-b", "main"],
			["add", "README.md"],
			["commit", "-q", "-m", "chore: init"],
		]) {
			const git = run("git", args, { cwd: project, env });
			if (git.code !== 0) throw new UsageError(`git ${args[0]} failed: ${git.stderr.trim()}`);
		}

		for (const command of config.prepare ?? []) {
			const prepared = run("sh", ["-c", command], { cwd: project, env });
			if (prepared.code !== 0) {
				throw new UsageError(`prepare: ${command} failed:\n${`${prepared.stdout}${prepared.stderr}`.trim()}`);
			}
		}

		// A local marketplace holding this checkout's plugin, as mort-market lists it.
		copyTracked(packageDir, path.join(market, "plugins", name));
		fs.mkdirSync(path.join(market, ".omp-plugin"));
		fs.writeFileSync(
			path.join(market, ".omp-plugin", "marketplace.json"),
			`${JSON.stringify({ name: MARKETPLACE, owner: { name: "omp-integration" }, plugins: [{ name, source: `./plugins/${name}`, version }] }, null, 2)}\n`,
		);
		fs.writeFileSync(path.join(agentDir, "models.yml"), modelsYaml(stub.port, config.provider));
		// The TUI would open omp's first-run setup wizard instead of the session.
		fs.writeFileSync(path.join(agentDir, "config.yml"), `${JSON.stringify({ startup: { setupWizard: false } })}\n`);
		for (const [file, content] of Object.entries(config.agentFiles ?? {})) {
			fs.mkdirSync(path.dirname(path.join(agentDir, file)), { recursive: true });
			const expanded = expandAgentFile(content, source => readJson(path.join(ROOT, source)), Date.now());
			fs.writeFileSync(path.join(agentDir, file), `${JSON.stringify(expanded, null, 2)}\n`);
		}

		console.error("install");
		for (const args of [
			["plugin", "marketplace", "add", market],
			["plugin", "install", `${name}@${MARKETPLACE}`],
		]) {
			const step = run("omp", args, { cwd: project, env });
			report.check(step.code === 0, `omp ${args.join(" ")}`, `${step.stdout}${step.stderr}`.trim());
			if (step.code !== 0) return 1;
		}
		const doctor = run("omp", ["plugin", "doctor"], { cwd: project, env });
		const summary = /(\d+) errors?/.exec(doctor.stdout);
		report.check(
			doctor.code === 0 && summary?.[1] === "0",
			`omp plugin doctor: ${summary ? `${summary[1]} errors` : "no summary"}`,
			`${doctor.stdout}${doctor.stderr}`.trim(),
		);

		console.error("session");
		const sessionArgs = ["--model", `${STUB_PROVIDER}/${modelId(config)}`, "--no-session", "--no-title"];
		rpc = new Rpc(["--mode", "rpc", "--no-ui", ...sessionArgs, "--auto-approve"], { cwd: project, env });
		await rpc.waitFor(f => f.type === "ready", "omp to start");
		const state = await rpc.request({ type: "get_state" });
		const tools = Array.isArray(state.dumpTools)
			? state.dumpTools.map(tool => (isRecord(tool) ? String(tool.name) : ""))
			: [];
		for (const tool of config.tools ?? []) {
			report.check(tools.includes(tool), `tool ${tool} is offered to the model`, `tools: ${tools.join(", ")}`);
		}
		const listed = await rpc.request({ type: "get_available_commands" });
		const commands = Array.isArray(listed.commands)
			? listed.commands.filter(isRecord).map(command => ({ name: String(command.name), source: command.source }))
			: [];
		for (const command of config.commands ?? []) {
			const found = commands.find(entry => entry.name === command);
			report.check(
				found?.source === "extension",
				`command /${command} is registered`,
				found ? `source: ${String(found.source)}` : `commands: ${commands.map(c => c.name).join(", ")}`,
			);
		}

		for (const step of config.steps ?? []) {
			if (step.tui !== undefined) {
				const expect = new RegExp(String(step.expect));
				const screen = await typeInTui(sessionArgs, step.tui, expect, { cwd: project, env });
				report.check(expect.test(screen), `${step.tui} (TUI) → /${step.expect}/`, screen.slice(-3_000));
				continue;
			}
			const label = step.call ? `${step.call} ${JSON.stringify(step.arguments ?? {})}` : String(step.prompt);
			const sent = stub.requests.length;
			const message = step.call
				? `${CALL_MARKER} ${step.call} ${JSON.stringify(step.arguments ?? {})}`
				: String(step.prompt);
			const { frames, status } = await rpc.prompt(message);
			let output: string;
			if (step.call) {
				// The tool results the model received for this step: those after this step's prompt in its last request.
				const last = stub.requests.slice(sent).at(-1);
				const history = last && Array.isArray(last.messages) ? last.messages : [];
				const results: string[] = [];
				for (let index = history.length - 1; index >= 0; index--) {
					const item = history[index];
					if (!isRecord(item)) continue;
					if (item.role === "tool") results.unshift(contentText(item.content));
					if (item.role === "user" && contentText(item.content).includes(message)) break;
				}
				output = results.join("\n");
				if (results.length === 0) {
					report.fail(`${label}: the model received no tool result`, `prompt status: ${String(status)}`);
					continue;
				}
			} else {
				output = frames.map(frame => JSON.stringify(frame)).join("\n");
			}
			if (status !== "completed") report.fail(`${label}: prompt ${String(status)}`, output.slice(0, 2_000));
			if (step.expect !== undefined) {
				report.check(new RegExp(step.expect).test(output), `${label} → /${step.expect}/`, output.slice(0, 2_000));
			}
			if (step.cost !== undefined && step.cost !== false) {
				const costs = frames
					.filter(frame => frame.type === "message_end" && isRecord(frame.message))
					.map(frame => (frame.message as Record<string, unknown>).usage)
					.filter(isRecord)
					.map(usage => (isRecord(usage.cost) && typeof usage.cost.total === "number" ? usage.cost.total : 0));
				const total = costs.reduce((sum, cost) => sum + cost, 0);
				const pass = step.cost === true ? total > 0 : Math.abs(total - step.cost) < 1e-9;
				const want = step.cost === true ? "more than $0" : `$${step.cost}`;
				report.check(pass, `${label}: the reply costs ${want}`, `recorded: $${total} (${costs.join(", ")})`);
			}
		}
	} finally {
		await rpc?.close();
		stub.stop();
		const errors = logErrors(home, name);
		report.check(errors.length === 0, "omp logged no errors", errors.slice(0, 20).join("\n"));
		if (rpc && report.failures > 0 && rpc.stderr.trim()) console.error(`omp stderr:\n${rpc.stderr.trim()}`);
		if (keep) console.error(`kept ${scratch}`);
		else fs.rmSync(scratch, { recursive: true, force: true });
	}
	console.error(report.failures === 0 ? "omp-integration: passed" : `omp-integration: ${report.failures} failed`);
	return report.failures === 0 ? 0 : 1;
}

/**
 * Start omp's interactive TUI in a pseudo-terminal, type `text` and Enter once it has drawn, and wait until the
 * terminal's text (escape sequences stripped) matches `expect`. Returns that text.
 */
async function typeInTui(
	args: string[],
	text: string,
	expect: RegExp,
	options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<string> {
	let output = "";
	const decoder = new TextDecoder();
	const proc = Bun.spawn(["omp", ...args], {
		cwd: options.cwd,
		env: { ...options.env, TERM: "xterm-256color" },
		terminal: {
			cols: 200,
			rows: 50,
			data(_terminal: unknown, data: Uint8Array) {
				output += decoder.decode(data, { stream: true });
			},
		},
	} as Parameters<typeof Bun.spawn>[1]);
	const terminal = (proc as unknown as { terminal: { write(data: string): void; close?(): void } }).terminal;
	const screen = () => Bun.stripANSI(output);
	/** Wait until `done` holds, or the output has not changed for `quiet` ms; give up after `ms`. */
	const settle = async (done: () => boolean, quiet: number, ms: number) => {
		const end = Date.now() + ms;
		let last = "";
		let since = Date.now();
		while (Date.now() < end && proc.exitCode === null && !done()) {
			if (output !== last) {
				last = output;
				since = Date.now();
			} else if (output && Date.now() - since >= quiet) return;
			await Bun.sleep(100);
		}
	};
	try {
		await settle(() => false, 1_500, 20_000);
		for (const char of text) {
			terminal.write(char);
			await Bun.sleep(20);
		}
		await Bun.sleep(500);
		terminal.write("\r");
		await settle(() => expect.test(screen()), 60_000, 60_000);
		return screen();
	} finally {
		for (let i = 0; i < 2 && proc.exitCode === null; i++) {
			terminal.write("\x03");
			await Promise.race([proc.exited, Bun.sleep(500)]);
		}
		if (proc.exitCode === null) proc.kill();
		terminal.close?.();
	}
}

/** The model the session uses: the first model of the configured provider. */
function modelId(config: Config): string {
	const models = config.provider?.models;
	if (Array.isArray(models) && isRecord(models[0]) && typeof models[0].id === "string") return models[0].id;
	return STUB_MODEL;
}

/** The version an npm dist-tag (`latest`, `canary`) of omp points at; a version is returned as is. */
async function resolveOmpVersion(spec: string): Promise<string> {
	if (/^\d+\.\d+\.\d+/.test(spec)) return spec;
	const url = `https://registry.npmjs.org/@oh-my-pi/pi-coding-agent/${encodeURIComponent(spec)}`;
	const response = await fetch(url).catch(() => undefined);
	const body: unknown = response?.ok ? await response.json() : undefined;
	if (!isRecord(body) || typeof body.version !== "string") throw new UsageError(`no omp version "${spec}" on npm`);
	return body.version;
}

/**
 * Build the image (omp `ompVersion` and the config's setup) and run these checks in it, with this checkout mounted
 * read-only. A tag is resolved first, so a cached image never stands in for a newer omp.
 */
async function inDocker(config: Config, ompVersion: string): Promise<number> {
	const version = await resolveOmpVersion(ompVersion);
	const repo = path
		.basename(ROOT)
		.toLowerCase()
		.replace(/[^a-z0-9_.-]/g, "-");
	const tag = `omp-integration-${repo}:${version}`;
	console.error(`omp-integration: building ${tag}`);
	const build = spawnSync(
		"docker",
		[
			"build",
			"--file",
			DOCKERFILE,
			"--build-arg",
			`OMP_VERSION=${version}`,
			"--build-arg",
			`SETUP=${config.setup ?? ""}`,
			"--tag",
			tag,
			path.dirname(DOCKERFILE),
		],
		{ stdio: ["ignore", "inherit", "inherit"] },
	);
	if (build.error) throw new UsageError(`docker is not available: ${build.error.message}`);
	if (build.status !== 0) throw new UsageError("docker build failed");
	const result = spawnSync(
		"docker",
		["run", "--rm", "--volume", `${ROOT}:/repo:ro`, "--workdir", "/repo", "--env", "CI", tag].concat([
			"bun",
			"scripts/omp-integration.ts",
		]),
		{ stdio: ["ignore", "inherit", "inherit"] },
	);
	return result.status ?? 1;
}

async function main(): Promise<number> {
	const { values } = parseArgs({
		options: {
			docker: { type: "boolean", default: false },
			omp: { type: "string" },
			keep: { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
		strict: true,
	});
	if (values.help) {
		console.log(
			[
				"Usage: bun scripts/omp-integration.ts [--keep] | --docker [--omp <version>]",
				"",
				"Installs this extension into a throwaway omp home and checks it in a real omp session against a",
				"stub model (.config/omp-integration.json says what to check).",
				"",
				"  --docker         run in a container with omp <version> installed (.github/omp-integration.Dockerfile)",
				"  --omp <version>  omp version for --docker: an npm version or tag (default: latest)",
				"  --keep           keep the throwaway home, project and marketplace and print where they are (not with --docker)",
			].join("\n"),
		);
		return 0;
	}
	if (values.docker && values.keep) throw new UsageError("--keep does not work with --docker");
	if (!values.docker && values.omp !== undefined)
		throw new UsageError("--omp needs --docker; without it the omp on PATH is tested");
	const config = parseConfig(readJson(CONFIG_FILE));
	if (values.docker) return inDocker(config, values.omp ?? "latest");
	return integrate(config, values.keep);
}

if (import.meta.main) {
	try {
		process.exit(await main());
	} catch (error) {
		console.error(`omp-integration: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(
			error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1,
		);
	}
}
