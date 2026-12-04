import * as cdk from 'aws-cdk-lib'
import type * as acm from 'aws-cdk-lib/aws-certificatemanager'
import * as cognito from 'aws-cdk-lib/aws-cognito'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as targets from 'aws-cdk-lib/aws-route53-targets'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteHosts, siteNames } from './naming.js'
import { acknowledge } from './nag.js'

export interface AppCognitoProps {
  config: DeployConfig
  // Must be in us-east-1 and cover auth.<domain>.
  certificate: acm.ICertificate
}

export class AppCognito extends Construct {
  readonly userPool: cognito.UserPool
  readonly client: cognito.UserPoolClient
  readonly domain: cognito.UserPoolDomain

  constructor(scope: Construct, id: string, props: AppCognitoProps) {
    super(scope, id)
    const { config, certificate } = props
    const names = siteNames(config.stackSlug)
    const hosts = siteHosts(config.domain, config.subdomains)

    this.userPool = new cognito.UserPool(this, 'Users', {
      userPoolName: names.userPool,
      selfSignUpEnabled: false,
      // Mutable because Cognito rewrites mapped attributes at every federated sign-in.
      standardAttributes: { email: { required: true, mutable: true } },
      // Google's hosted domain for Workspace accounts. Custom attributes can never be removed.
      customAttributes: { hd: new cognito.StringAttribute({ mutable: true }) },
      accountRecovery: cognito.AccountRecovery.NONE,
      featurePlan: cognito.FeaturePlan.LITE,
      removalPolicy: cdk.RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    })
    acknowledge(
      this.userPool,
      { rule: 'COG1', reason: 'No passwords: sign-in is Google federation only.' },
      { rule: 'COG2', reason: "MFA is enforced by the user's Google account." },
      { rule: 'COG8', reason: 'Cognito Lite plan by choice.' },
    )

    const googleSecret = (jsonField: string) =>
      cdk.SecretValue.secretsManager(names.googleOAuthSecret, { jsonField })
    const google = new cognito.UserPoolIdentityProviderGoogle(this, 'Google', {
      userPool: this.userPool,
      clientId: googleSecret('clientId').unsafeUnwrap(),
      clientSecretValue: googleSecret('clientSecret'),
      scopes: ['openid', 'email', 'profile'],
      attributeMapping: {
        email: cognito.ProviderAttribute.GOOGLE_EMAIL,
        emailVerified: cognito.ProviderAttribute.GOOGLE_EMAIL_VERIFIED,
        fullname: cognito.ProviderAttribute.GOOGLE_NAME,
        profilePicture: cognito.ProviderAttribute.GOOGLE_PICTURE,
        // CDK passes custom keys through verbatim, so the key carries the custom: prefix.
        custom: { 'custom:hd': cognito.ProviderAttribute.other('hd') },
      },
    })

    this.client = this.userPool.addClient('AdminWeb', {
      userPoolClientName: names.userPoolClient,
      generateSecret: false,
      authFlows: { user: false },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`https://${hosts.app}/api/auth/callback`],
        logoutUrls: [`https://${hosts.app}/`],
      },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.GOOGLE],
      idTokenValidity: cdk.Duration.hours(1),
      accessTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(7),
      enableTokenRevocation: true,
      preventUserExistenceErrors: true,
    })
    this.client.node.addDependency(google)

    this.domain = this.userPool.addDomain('AuthDomain', {
      customDomain: { domainName: hosts.auth, certificate },
      managedLoginVersion: cognito.ManagedLoginVersion.CLASSIC_HOSTED_UI,
    })

    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: config.hostedZoneId,
      zoneName: config.domain,
    })
    new route53.ARecord(this, 'AuthRecord', {
      zone,
      recordName: hosts.auth,
      target: route53.RecordTarget.fromAlias(new targets.UserPoolDomainTarget(this.domain)),
    })
  }
}
