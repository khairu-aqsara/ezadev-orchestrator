import { createRoot } from 'react-dom/client'
import type { SettingsTab } from '../../shared/types.ts'
import { api } from './api.ts'
import { App } from './App.tsx'
import { applySettings } from './fonts.ts'
import { onMac } from './platform.ts'
import { SettingsWindow } from './Settings.tsx'
import './styles.css'

document.documentElement.classList.toggle('mac', onMac)
const loadSettings = async (): Promise<void> => applySettings(await api.settings())
window.bridge.on('settings', () => void loadSettings())
await loadSettings()
// Both windows load this page. The address has the first tab of the settings window, or the conversation to show.
const target = location.hash.slice(1)
if (/^\d+$/.test(target)) localStorage.setItem('conversation', target)
const tab = /^[a-z]+$/.test(target) ? (target as SettingsTab) : null
createRoot(document.getElementById('root')!).render(tab ? <SettingsWindow first={tab} /> : <App />)
