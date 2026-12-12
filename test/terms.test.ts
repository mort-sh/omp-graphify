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

const text = (...terms: string[]) => ({ kind: "text" as const, terms, quiet: false });
const name = (...terms: string[]) => ({ kind: "name" as const, terms, quiet: false });

test("shellSearch reads the pattern of a leading text search", () => {
	expect(shellSearch("grep -rn 'openPane' src/")).toEqual(text("openPane"));
	expect(shellSearch('rg -t ts --glob "*.ts" "resizePane\\(" .')).toEqual(text("resizePane"));
	expect(shellSearch("cd pkg && FOO=1 /usr/bin/grep -e wtArgv -r .")).toEqual(text("wtArgv"));
	expect(shellSearch("rg --regexp=loadSettings")).toEqual(text("loadSettings"));
	expect(shellSearch("grep -A 3 saveSettings file.ts")).toEqual(text("saveSettings"));
});

test("shellSearch does not take a flag's value, a pattern file or a path for the pattern", () => {
	expect(shellSearch("rg --max-depth 2 openPane")).toEqual(text("openPane"));
	expect(shellSearch("rg -M 200 --context 3 openPane src")).toEqual(text("openPane"));
	expect(shellSearch("rg -- -openPane src")).toEqual(text("openPane"));
	expect(shellSearch("grep -f patterns.txt launch.ts")).toBeNull();
});

test("shellSearch keeps regex escapes inside double quotes as the shell does", () => {
	expect(shellSearch('rg "function\\s+openPane\\("')).toEqual(text("openPane"));
	expect(shellSearch('rg "\\bPaneHost\\b" src')).toEqual(text("PaneHost"));
	expect(shellSearch('grep -rn "say \\"openPane\\"" .')).toEqual(text("say", "openPane"));
	expect(patternTerms("C:\\\\Users\\\\name")).toEqual(["Users", "name"]);
});

test("shellSearch reads the names a file search asks for", () => {
	expect(shellSearch("find . -name '*launch*' -type f")).toEqual(name("launch"));
	expect(shellSearch("fd settings src")).toEqual(name("settings"));
	expect(shellSearch("find . -type f")).toBeNull();
	expect(shellSearch('find . -name "*launch*" -not -path "./node_modules/*" ! -path "./dist/*"')).toEqual(
		name("launch"),
	);
});

test("shellSearch marks a search whose empty output proves nothing", () => {
	const quiet = (command: string) => shellSearch(command)?.quiet;
	expect(quiet("grep -rq openPane src")).toBe(true);
	expect(quiet("grep -r openPane src --quiet")).toBe(true);
	expect(quiet("rg -l openPane | xargs sed -i s/a/b/")).toBe(true);
	expect(quiet("rg -n openPane src > /tmp/out.txt")).toBe(true);
	expect(quiet("rg -n openPane src &> /tmp/out.txt")).toBe(true);
	expect(quiet("find . -name '*.pyc' -delete")).toBe(true);
	expect(quiet("find . -name '*launch*' -exec rm {} +")).toBe(true);
	// Errors sent away, a pager or a cut-off list: nothing printed still means nothing found.
	expect(quiet("grep -rn openPane src 2>/dev/null")).toBe(false);
	expect(quiet("rg openPane 2>&1 | head -20")).toBe(false);
	expect(quiet("rg openPane src | sort | uniq")).toBe(false);
	expect(quiet("rg openPane src || true")).toBe(false);
	expect(shellSearch("grep -rn openPane src 2>/dev/null")).toEqual(text("openPane"));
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
