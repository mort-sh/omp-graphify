import { openPane } from "../src/launch";

export function checkOpenPane(): boolean {
	return openPane("settings.json").length === 4;
}
