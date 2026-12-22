import { createRoot } from 'react-dom/client'
import type { SettingsTab } from '../../shared/types.ts'
import { api } from './api.ts'
import { App } from './App.tsx'
import { applySettings } from './fonts.ts'
import { SettingsWindow } from './Settings.tsx'
import './styles.css'

const loadSettings = async (): Promise<void> => applySettings(await api.settings())
window.bridge.on('settings', () => void loadSettings())
await loadSettings()
// Both windows load this page. The settings window has its first tab in the address.
const tab = location.hash.slice(1) as SettingsTab | ''
createRoot(document.getElementById('root')!).render(tab ? <SettingsWindow first={tab} /> : <App />)
