import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  aws_backup as backup,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions,
  aws_events as events,
  aws_logs as logs,
  type StackProps,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import {
  OwnUatStack,
  type ConnectorDbUsers,
  type OwnUatInputs,
} from "./own-uat-stack.js";

/**
 * Production hosting for the ccmainask deployment (US-0.12). Pilot users sign in here until the
 * one merge into ccmain.
 *
 * It is the same runtime as the UAT copy (OwnUatStack in connector mode) with:
 * - its own names (suffix "askprod"), so it never shares a table, parameter or function with UAT;
 * - its own Redshift users, reached through IAM (redshift:GetClusterCredentials): no password
 *   is in the template, the app config or the repo;
 * - AWS Backup of the users (auth) and settings (config, governance) tables, on top of
 *   point-in-time recovery;
 * - alarms on errors and response time, sent to the connector's SNS topic;
 * - termination protection, retained tables and longer log retention.
 *
 * Like UAT it is bootstrapless: `cdk synth` then `aws cloudformation deploy` (no CDK bootstrap
 * roles are needed). See docs/action-mcp/RELEASE.md.
 */
export const ASK_PROD_SUFFIX = "askprod";
export const ASK_PROD_STACK_NAME = "aster-ask-prod";
export const ASK_PROD_DB_USERS: ConnectorDbUsers = {
  reader: "cc_ai_reader_prod",
  readerMasked: "cc_ai_reader_prod_m",
  refresher: "cc_ai_refresher_prod",
};

export type AskProdInputs = Omit<OwnUatInputs, "suffix" | "connector"> & {
  redshiftClusterId: string;
  redshiftDatabase: string;
  /** Who gets every production alarm (SNS email; the recipient confirms it once). */
  alertEmail?: string;
};

/** Alarm thresholds: the proposed defaults, written here so a change shows up in review. */
export const ASK_PROD_ALARMS = {
  apiErrorsPer5Min: 5,
  api5xxPer5Min: 5,
  apiLatencyP95Ms: 8000,
  apiLatencyPeriods: 3,
  warmErrorsPerHour: 1,
  throttlesPer5Min: 1,
} as const;

export class AskProdStack extends OwnUatStack {
  constructor(
    scope: Construct,
    id: string,
    i: AskProdInputs,
    props: StackProps,
  ) {
    super(
      scope,
      id,
      {
        suffix: ASK_PROD_SUFFIX,
        artifactBucket: i.artifactBucket,
        artifactKey: i.artifactKey,
        artifactSha256: i.artifactSha256,
        admissionVersion: i.admissionVersion,
        connector: {
          redshiftClusterId: i.redshiftClusterId,
          redshiftDatabase: i.redshiftDatabase,
          dbUsers: ASK_PROD_DB_USERS,
          ...(i.alertEmail ? { alertEmail: i.alertEmail } : {}),
        },
      },
      { ...props, terminationProtection: true },
    );
    const alerts = this.alerts;
    if (!alerts) throw Error("Production needs the connector alarm topic");
    const notify = new cwActions.SnsAction(alerts);

    // ---- Logs: keep three months in production, and keep them if the stack goes.
    for (const group of [this.apiLogs, this.warmLogs]) {
      const cfn = group.node.defaultChild as logs.CfnLogGroup;
      cfn.retentionInDays = 90;
      group.applyRemovalPolicy(RemovalPolicy.RETAIN);
    }

    // ---- Backups of the users and settings stores (PITR is already on for these tables).
    const vault = new backup.BackupVault(this, "BackupVault", {
      backupVaultName: `aster-${ASK_PROD_SUFFIX}-tables`,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const plan = new backup.BackupPlan(this, "BackupPlan", {
      backupPlanName: `aster-${ASK_PROD_SUFFIX}-tables`,
      backupVault: vault,
      backupPlanRules: [
        new backup.BackupPlanRule({
          ruleName: "Daily35Days",
          // 20:30 UTC = 02:00 IST, outside working hours.
          scheduleExpression: events.Schedule.cron({
            minute: "30",
            hour: "20",
          }),
          deleteAfter: Duration.days(35),
        }),
        new backup.BackupPlanRule({
          ruleName: "Monthly1Year",
          scheduleExpression: events.Schedule.cron({
            minute: "30",
            hour: "21",
            day: "1",
          }),
          deleteAfter: Duration.days(365),
        }),
      ],
    });
    plan.addSelection("UserAndSettingsTables", {
      backupSelectionName: "users-settings-audit",
      resources: [
        backup.BackupResource.fromDynamoDbTable(this.tables.auth),
        backup.BackupResource.fromDynamoDbTable(this.tables.config),
        backup.BackupResource.fromDynamoDbTable(this.tables.governance),
      ],
    });

    // ---- Alarms on errors and response time.
    const alarm = (
      logical: string,
      description: string,
      metric: cloudwatch.IMetric,
      threshold: number,
      evaluationPeriods = 1,
    ) =>
      new cloudwatch.Alarm(this, logical, {
        alarmName: `${ASK_PROD_STACK_NAME}-${logical}`,
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(notify);
    const fiveMin = Duration.minutes(5);
    const apiDims = { ApiName: this.restApiName, Stage: "uat" };

    alarm(
      "ApiErrors",
      "The production API Lambda is throwing errors.",
      this.apiFunction.metricErrors({ period: fiveMin, statistic: "Sum" }),
      ASK_PROD_ALARMS.apiErrorsPer5Min,
    );
    alarm(
      "ApiThrottles",
      "The production API Lambda is being throttled (too many requests at once).",
      this.apiFunction.metricThrottles({ period: fiveMin, statistic: "Sum" }),
      ASK_PROD_ALARMS.throttlesPer5Min,
    );
    alarm(
      "Api5xx",
      "The production site is answering with server errors (5xx).",
      new cloudwatch.Metric({
        namespace: "AWS/ApiGateway",
        metricName: "5XXError",
        dimensionsMap: apiDims,
        period: fiveMin,
        statistic: "Sum",
      }),
      ASK_PROD_ALARMS.api5xxPer5Min,
    );
    alarm(
      "ApiLatencyP95",
      "The production site is slow: 95% of answers take longer than the limit for 15 minutes.",
      new cloudwatch.Metric({
        namespace: "AWS/ApiGateway",
        metricName: "Latency",
        dimensionsMap: apiDims,
        period: fiveMin,
        statistic: "p95",
      }),
      ASK_PROD_ALARMS.apiLatencyP95Ms,
      ASK_PROD_ALARMS.apiLatencyPeriods,
    );
    alarm(
      "WarmJobErrors",
      "A production scheduled job (D-1 refresh or parity) failed.",
      this.warmFunction.metricErrors({
        period: Duration.hours(1),
        statistic: "Sum",
      }),
      ASK_PROD_ALARMS.warmErrorsPerHour,
    );

    new CfnOutput(this, "BackupVaultName", { value: vault.backupVaultName });
  }
}
