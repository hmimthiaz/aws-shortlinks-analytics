import { applyAppearance, browserStorage, readAppearance } from './ui/theme.js'

applyAppearance(document.documentElement, readAppearance(browserStorage()))
