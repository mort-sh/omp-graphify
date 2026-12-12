import { loadSettings, type Settings } from "./settings";

/** Where the pane opens. */
export class PaneHost {
	constructor(readonly settings: Settings) {}

	/** Resize the pane to a width in columns. */
	resizePane(width: number): number {
		return Math.max(this.settings.minWidth, width);
	}

	closePane(): void {}
}

/** The Windows Terminal argv that opens a split pane. */
export function wtArgv(width: number): string[] {
	return ["wt", "split-pane", "--size", String(width)];
}

export function openPane(file: string): string[] {
	const host = new PaneHost(loadSettings(file));
	return wtArgv(host.resizePane(40));
}
