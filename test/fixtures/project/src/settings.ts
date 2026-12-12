export interface Settings {
	minWidth: number;
	autoSize: boolean;
}

export const DEFAULT_SETTINGS: Settings = { minWidth: 24, autoSize: true };

export function loadSettings(file: string): Settings {
	return file ? { ...DEFAULT_SETTINGS } : DEFAULT_SETTINGS;
}

export function saveSettings(settings: Settings): string {
	return JSON.stringify(settings);
}
