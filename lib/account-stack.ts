import * as cdk from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface AccountStackProps extends cdk.StackProps {
  alertEmail?: string;
}

/** Account-wide pieces, deployed once: GitHub Actions OIDC trust and a budget alert. */
export class AccountStack extends cdk.Stack {
  readonly githubOidcProviderArn: string;

  constructor(scope: Construct, id: string, props: AccountStackProps) {
    super(scope, id, props);

    // Lets GitHub Actions assume AWS roles with short-lived tokens; no AWS keys stored in GitHub.
    const provider = new iam.OpenIdConnectProvider(this, "GitHubOidc", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    this.githubOidcProviderArn = provider.openIdConnectProviderArn;

    if (props.alertEmail) {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetName: "landlord-dashboard-monthly",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: 1, unit: "USD" },
        },
        notificationsWithSubscribers: [
          {
            notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 1, thresholdType: "ABSOLUTE_VALUE" },
            subscribers: [{ subscriptionType: "EMAIL", address: props.alertEmail }],
          },
          {
            notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" },
            subscribers: [{ subscriptionType: "EMAIL", address: props.alertEmail }],
          },
        ],
      });
    }
  }
}
