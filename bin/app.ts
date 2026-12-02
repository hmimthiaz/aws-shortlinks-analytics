import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'

buildApp(loadConfig()).app.synth()
