export const onMac = navigator.userAgent.includes('Mac')
export const onWindows = navigator.userAgent.includes('Windows')

/** The name of a menu shortcut, as the system writes it. */
export const shortcut = (key: string): string => (onMac ? `⌘${key}` : `Ctrl+${key}`)
