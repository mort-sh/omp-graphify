import { openPane, wtArgv } from "./launch";
import { saveSettings } from "./settings";

export function startApp(file: string): string {
	const argv = openPane(file);
	return [...argv, ...wtArgv(10), saveSettings({ minWidth: 1, autoSize: false })].join(" ");
}
