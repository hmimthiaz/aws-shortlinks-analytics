import * as cdk from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import * as acm from 'aws-cdk-lib/aws-certificatemanager'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config/load.js'
import type { DeployConfig } from '../config/schema.js'
import { AppCognito } from '../lib/app-cognito.js'
import { testApp } from './helpers/app.js'

const CERT_ARN = 'arn:aws:acm:us-east-1:111111111111:certificate/test'

function synth(config: DeployConfig): Template {
  const stack = new cdk.Stack(testApp(), 'Test', {
    env: { account: '111111111111', region: 'eu-west-1' },
  })
  const certificate = acm.Certificate.fromCertificateArn(stack, 'Cert', CERT_ARN)
  new AppCognito(stack, 'Cognito', { config, certificate })
  return Template.fromStack(stack)
}

function onlyLogicalId(template: Template, type: string): string {
  const ids = Object.keys(template.findResources(type))
  expect(ids).toHaveLength(1)
  return ids[0]!
}

const config = loadConfig('test/fixtures/deploy.json')
const template = synth(config)

describe('AppCognito', () => {
  it('creates a retained Google-only user pool on the Lite plan', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1)
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'RetainExceptOnCreate',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        UserPoolName: 'shortlinks-example-com-users',
        UserPoolTier: 'LITE',
        AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
        Schema: Match.arrayWith([
          { Mutable: true, Name: 'email', Required: true },
          Match.objectLike({ Name: 'hd', AttributeDataType: 'String', Mutable: true }),
        ]),
        AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'admin_only', Priority: 1 }] },
      },
    })
  })

  it('references the Google OAuth secret without embedding values', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 1)
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'Google',
      ProviderType: 'Google',
      AttributeMapping: Match.objectEquals({
        email: 'email',
        email_verified: 'email_verified',
        name: 'name',
        picture: 'picture',
        'custom:hd': 'hd',
      }),
      ProviderDetails: Match.objectEquals({
        client_id:
          '{{resolve:secretsmanager:shortlinks-example-com/google-oauth:SecretString:clientId::}}',
        client_secret:
          '{{resolve:secretsmanager:shortlinks-example-com/google-oauth:SecretString:clientSecret::}}',
        authorize_scopes: 'openid email profile',
      }),
    })
  })

  it('creates a public PKCE client that depends on the provider', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1)
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      ClientName: 'shortlinks-example-com-admin-web',
      GenerateSecret: false,
      AllowedOAuthFlows: ['code'],
      AllowedOAuthFlowsUserPoolClient: true,
      AllowedOAuthScopes: ['openid', 'email', 'profile'],
      CallbackURLs: ['https://app.example.com/api/auth/callback'],
      LogoutURLs: ['https://app.example.com/'],
      SupportedIdentityProviders: ['Google'],
      ExplicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'],
      IdTokenValidity: 60,
      AccessTokenValidity: 60,
      RefreshTokenValidity: 10080,
      TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'minutes' },
      EnableTokenRevocation: true,
      PreventUserExistenceErrors: 'ENABLED',
    })
    const providerId = onlyLogicalId(template, 'AWS::Cognito::UserPoolIdentityProvider')
    const client = Object.values(template.findResources('AWS::Cognito::UserPoolClient'))[0]!
    expect(client.DependsOn).toContain(providerId)
  })

  it('creates the auth custom domain on the classic hosted UI', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolDomain', 1)
    template.hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      Domain: 'auth.example.com',
      ManagedLoginVersion: 1,
      CustomDomainConfig: { CertificateArn: CERT_ARN },
    })
  })

  it('aliases the auth host to the domain CloudFront distribution', () => {
    const domainId = onlyLogicalId(template, 'AWS::Cognito::UserPoolDomain')
    template.resourceCountIs('AWS::Route53::RecordSet', 1)
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: 'auth.example.com.',
      Type: 'A',
      HostedZoneId: 'ZEXAMPLE0000000000000',
      AliasTarget: { DNSName: { 'Fn::GetAtt': [domainId, 'CloudFrontDistribution'] } },
    })
  })

  it('creates no secret, parameter or custom resource', () => {
    template.resourceCountIs('AWS::SSM::Parameter', 0)
    template.resourceCountIs('AWS::SecretsManager::Secret', 0)
    const types = Object.values(template.toJSON().Resources as Record<string, { Type: string }>)
    expect(types.filter((r) => r.Type.startsWith('Custom::'))).toEqual([])
  })

  it('uses the configured subdomain labels', () => {
    const custom = synth({ ...config, subdomains: { app: 'manage', auth: 'login', mcp: 'mcp' } })
    custom.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'login.example.com' })
    custom.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      CallbackURLs: ['https://manage.example.com/api/auth/callback'],
      LogoutURLs: ['https://manage.example.com/'],
    })
    custom.hasResourceProperties('AWS::Route53::RecordSet', { Name: 'login.example.com.' })
  })
})
