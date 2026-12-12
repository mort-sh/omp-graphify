import { expect, test } from "bun:test";
import { isGraphifyCommand, pathTerms, patternTerms, shellSearch, soleIdentifier, stem, subwords } from "../src/terms";

test("subwords splits camel, Pascal, snake and acronym boundaries", () => {
	expect(subwords("openPane_v2")).toEqual(["open", "pan", "v2"]);
	expect(subwords("HTMLParser")).toEqual(["html", "parser"]);
	expect(subwords("MAX_ROWS")).toEqual(["max", "row"]);
	expect(subwords("a b")).toEqual([]);
});

test("a word, its plural and its verb forms share one stem", () => {
	for (const family of [
		["resize", "resizes", "resized", "resizing"],
		["pane", "panes"],
		["class", "classes"],
		["setting", "settings"],
		["cache", "caches", "cached", "caching"],
		["status", "statuses"],
	]) {
		expect(new Set(family.map(stem)).size).toBe(1);
	}
	expect(stem("pass")).toBe("pass");
	expect(stem("use")).toBe("use");
});

test("patternTerms keeps identifiers and drops regex syntax and language keywords", () => {
	expect(patternTerms("function\\s+openPane\\b")).toEqual(["openPane"]);
	expect(patternTerms("export (const|class) (PaneHost|wtArgv)")).toEqual(["PaneHost", "wtArgv"]);
	expect(patternTerms("(?i)load_settings\\(")).toEqual(["load_settings"]);
	expect(patternTerms("a{2,3}|\\d+")).toEqual([]);
});

test("pathTerms reads the name words of a glob or path", () => {
	expect(pathTerms("src/**/*launch*.{ts,tsx}")).toEqual(["launch"]);
	expect(pathTerms("src/pane/node-host.ts")).toEqual(["pane", "node", "host"]);
	expect(pathTerms("**/*.ts")).toEqual([]);
});

test("soleIdentifier accepts one bare name, with or without an owner", () => {
	expect(soleIdentifier("openPane")).toBe("openPane");
	expect(soleIdentifier("\\bopenPane\\b")).toBe("openPane");
	expect(soleIdentifier("PaneHost.resizePane")).toBe("PaneHost.resizePane");
	expect(soleIdentifier("open.*Pane")).toBeNull();
	expect(soleIdentifier("open pane")).toBeNull();
	expect(soleIdentifier("ab")).toBeNull();
});

test("shellSearch reads the pattern of a leading text search", () => {
	expect(shellSearch("grep -rn 'openPane' src/")).toEqual({ kind: "text", terms: ["openPane"] });
	expect(shellSearch('rg -t ts --glob "*.ts" "resizePane\\(" .')).toEqual({ kind: "text", terms: ["resizePane"] });
	expect(shellSearch("cd pkg && FOO=1 /usr/bin/grep -e wtArgv -r .")).toEqual({ kind: "text", terms: ["wtArgv"] });
	expect(shellSearch("rg --regexp=loadSettings")).toEqual({ kind: "text", terms: ["loadSettings"] });
	expect(shellSearch("grep -A 3 saveSettings file.ts")).toEqual({ kind: "text", terms: ["saveSettings"] });
});

test("shellSearch reads the names a file search asks for", () => {
	expect(shellSearch("find . -name '*launch*' -type f")).toEqual({ kind: "name", terms: ["launch"] });
	expect(shellSearch("fd settings src")).toEqual({ kind: "name", terms: ["settings"] });
	expect(shellSearch("find . -type f")).toBeNull();
});

test("shellSearch ignores commands that are not a search of the tree", () => {
	expect(shellSearch("cat file.ts | grep openPane")).toBeNull();
	expect(shellSearch("git status")).toBeNull();
	expect(shellSearch("grep")).toBeNull();
	expect(shellSearch("")).toBeNull();
});

test("isGraphifyCommand recognises graph lookups run through the shell", () => {
	expect(isGraphifyCommand("graphify query 'how does the pane open'")).toBe(true);
	expect(isGraphifyCommand("cd repo && ~/.local/bin/graphify def openPane")).toBe(true);
	expect(isGraphifyCommand("graphify update .")).toBe(false);
	expect(isGraphifyCommand("echo graphify query")).toBe(false);
});
