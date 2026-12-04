import * as cdk from 'aws-cdk-lib'
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch'
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions'
import * as events from 'aws-cdk-lib/aws-events'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as route53 from 'aws-cdk-lib/aws-route53'
import * as ses from 'aws-cdk-lib/aws-ses'
import type * as sns from 'aws-cdk-lib/aws-sns'
import { Construct } from 'constructs'
import type { DeployConfig } from '../config/schema.js'
import { siteNames } from './naming.js'

// SES reviews an account at a 5 % bounce rate and a 0.1 % complaint rate; alarm at 80 % of each.
const BOUNCE_RATE_ALARM = 0.04
const COMPLAINT_RATE_ALARM = 0.0008

export interface MailIdentityProps {
  config: DeployConfig
  alerts: sns.ITopic
}

function mailHost(config: DeployConfig): string {
  return `${config.mailSubdomain}.${config.domain}`
}

/** `raw` also allows the raw messages that carry an inline image (the invite and welcome). */
export function sendMailStatement(
  scope: Construct,
  config: DeployConfig,
  { raw = false }: { raw?: boolean } = {},
): iam.PolicyStatement {
  const stack = cdk.Stack.of(scope)
  return new iam.PolicyStatement({
    actions: raw ? ['ses:SendEmail', 'ses:SendRawEmail'] : ['ses:SendEmail'],
    resources: [
      stack.formatArn({ service: 'ses', resource: 'identity', resourceName: mailHost(config) }),
      stack.formatArn({
        service: 'ses',
        resource: 'configuration-set',
        resourceName: siteNames(config.stackSlug).mailConfigSet,
      }),
    ],
  })
}

export class MailIdentity extends Construct {
  readonly identity: ses.EmailIdentity
  readonly configSet: ses.ConfigurationSet

  constructor(scope: Construct, id: string, props: MailIdentityProps) {
    super(scope, id)
    const { config, alerts } = props
    const names = siteNames(config.stackSlug)

    this.configSet = new ses.ConfigurationSet(this, 'ConfigSet', {
      configurationSetName: names.mailConfigSet,
      suppressionReasons: ses.SuppressionReasons.BOUNCES_AND_COMPLAINTS,
    })
    const defaultBus = events.EventBus.fromEventBusArn(
      this,
      'DefaultBus',
      cdk.Stack.of(this).formatArn({
        service: 'events',
        resource: 'event-bus',
        resourceName: 'default',
      }),
    )
    this.configSet.addEventDestination('Events', {
      destination: ses.EventDestination.eventBus(defaultBus),
      events: [
        ses.EmailSendingEvent.BOUNCE,
        ses.EmailSendingEvent.COMPLAINT,
        ses.EmailSendingEvent.REJECT,
      ],
    })

    this.identity = new ses.EmailIdentity(this, 'Identity', {
      identity: ses.Identity.domain(mailHost(config)),
      configurationSet: this.configSet,
      dkimIdentity: ses.DkimIdentity.easyDkim(ses.EasyDkimSigningKeyLength.RSA_2048_BIT),
    })

    // The DKIM token names are already full names; the L2 CNAME construct would append the zone again.
    const dkimRecords: [string, string][] = [
      [this.identity.dkimDnsTokenName1, this.identity.dkimDnsTokenValue1],
      [this.identity.dkimDnsTokenName2, this.identity.dkimDnsTokenValue2],
      [this.identity.dkimDnsTokenName3, this.identity.dkimDnsTokenValue3],
    ]
    dkimRecords.forEach(([name, value], i) => {
      new route53.CfnRecordSet(this, `DkimRecord${i + 1}`, {
        hostedZoneId: config.hostedZoneId,
        name,
        type: 'CNAME',
        resourceRecords: [value],
        ttl: '1800',
      })
    })

    const reputationAlarms = [
      {
        id: 'BounceRateAlarm',
        alarmName: names.mailBounceAlarm,
        metricName: 'Reputation.BounceRate',
        threshold: BOUNCE_RATE_ALARM,
      },
      {
        id: 'ComplaintRateAlarm',
        alarmName: names.mailComplaintAlarm,
        metricName: 'Reputation.ComplaintRate',
        threshold: COMPLAINT_RATE_ALARM,
      },
    ]
    for (const { id: alarmId, alarmName, metricName, threshold } of reputationAlarms) {
      new cloudwatch.Alarm(this, alarmId, {
        alarmName,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/SES',
          metricName,
          statistic: 'Maximum',
          period: cdk.Duration.hours(1),
        }),
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new actions.SnsAction(alerts))
    }
  }
}
