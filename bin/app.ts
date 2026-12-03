import { Validations } from 'aws-cdk-lib'
import { AwsSolutionsChecks } from 'cdk-nag'
import { loadConfig } from '../config/load.js'
import { buildApp } from '../lib/app.js'

const { app } = buildApp(loadConfig())
Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }))
app.synth()
