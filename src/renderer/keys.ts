/** Shortcuts use ⌘ on macOS and Ctrl elsewhere. */
export const isMac = /Mac/i.test(navigator.platform || navigator.userAgent);

/** Whether the platform's shortcut key (⌘ / Ctrl) is held. */
export const modKey = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => (isMac ? e.metaKey : e.ctrlKey);

/** How to show a shortcut: "⌘V" on macOS, "Ctrl+V" elsewhere. */
export const shortcut = (key: string): string => (isMac ? `⌘${key}` : `Ctrl+${key}`);
