import * as cdk from "aws-cdk-lib";
import { AccountStack } from "../lib/account-stack.js";
import { LandlordStack } from "../lib/landlord-stack.js";

const app = new cdk.App();
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: "eu-west-2" }; // London
const githubOwner = app.node.tryGetContext("githubOwner") as string;
const alertEmail = (app.node.tryGetContext("alertEmail") as string) || undefined;

// Once per AWS account: GitHub OIDC provider and the $1 budget alert.
const account = new AccountStack(app, "LandlordAccount", { env, alertEmail });

for (const stage of ["dev", "prod"] as const) {
  const stack = new LandlordStack(app, stage === "dev" ? "LandlordDev" : "LandlordProd", {
    env,
    stage,
    githubOwner,
    githubOidcProviderArn: account.githubOidcProviderArn,
    alertEmail,
  });
  cdk.Tags.of(stack).add("project", "landlord-dashboard");
  cdk.Tags.of(stack).add("stage", stage);
}
